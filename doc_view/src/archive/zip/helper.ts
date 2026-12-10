import {
  CorruptedArchiveError,
  SecurityError,
  SizeLimitError,
  UnsupportedArchiveError,
} from '../errors.js'
import { t } from '../../i18n/index.js'

export interface ZipEntryInfo {
  index: number
  rawPath: string
  name: string
  size: number
  compressedSize: number
  method: number
  crc32: number
  mtime: number
  mtimeStr: string
  isDir: boolean
  isEncrypted: boolean
  isWinZipAes: boolean
  flag: number
  dosTime: number
  localHeaderOffset: number
  dataOffset: number
}

export interface ZipArchiveCatalog {
  entries: ZipEntryInfo[]
  totalEntries: number
  cdOffset: number
  cdSize: number
  fileLength: number
  detectedEncoding: string
  hasBadChars: boolean
}

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50

function readChannelFull(channel: JavaObject, bb: JavaObject, targetLen: number): void {
  let total = 0
  while (total < targetLen) {
    const r = Number(channel.call('read', bb))
    if (r === -1) break
    total += r
  }
}

export function isZipFile(filePath: string): boolean {
  let raf: JavaObject | null = null
  try {
    const file = new (inu.jvm.cls('java.io.File'))(filePath)
    if (!Boolean(file.call('exists')) || Number(file.call('length')) < 22) return false

    raf = new (inu.jvm.cls('java.io.RandomAccessFile'))(file, 'r')
    const fileLength = Number(raf.call('length'))
    if (fileLength < 22) return false

    const scanSize = Math.min(fileLength, 65557)
    const channel = raf.call('getChannel') as JavaObject
    channel.call('position', fileLength - scanSize)

    const bb = inu.jvm.cls('java.nio.ByteBuffer').callStatic('allocate', scanSize) as JavaObject
    bb.call('order', inu.jvm.cls('java.nio.ByteOrder').getStaticField('LITTLE_ENDIAN'))
    readChannelFull(channel, bb, scanSize)

    for (let i = scanSize - 22; i >= 0; i--) {
      if ((Number(bb.call('getInt', i)) >>> 0) === EOCD_SIG) return true
    }
    return false
  } catch {
    return false
  } finally {
    try { raf?.call('close') } catch { }
  }
}

function validatePathTraversal(entryPath: string): void {
  const norm = entryPath.replace(/\\/g, '/')
  if (/[\x00-\x1F*?"<>|:]/.test(norm) || /^[a-zA-Z]:/.test(norm)) {
    throw new SecurityError(t('archive.errors.invalidPathChars', { path: norm }))
  }
  const segments = norm.split('/')
  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s]
    if (s === segments.length - 1 && seg === '') continue
    if (seg === '.' || seg === '..' || seg === '') {
      throw new SecurityError(t('archive.errors.invalidPathTraversal', { path: norm }))
    }
  }
}

function decodeByteRange(
  cdBytes: JavaObject,
  cdBb: JavaObject,
  stringCtor: JavaConstructor | null,
  offset: number,
  len: number,
  charset: string
): string {
  if (len <= 0) return ''
  if (stringCtor) {
    try {
      const val: any = stringCtor.newInstance(cdBytes, offset, len, charset)
      if (typeof val === 'string') return val
      if (val && typeof val.call === 'function') return String(val.call('toString') || '')
    } catch { }
  }
  try {
    const u8 = new Uint8Array(len)
    for (let i = 0; i < len; i++) u8[i] = Number(cdBb.call('get', offset + i)) & 0xff
    const cs = charset.toLowerCase()
    const label = cs.includes('1251') ? 'windows-1251' : cs.includes('866') ? 'ibm866' : 'utf-8'
    return new (TextDecoder as any)(label).decode(u8)
  } catch {
    return ''
  }
}

export function readZipCatalog(filePath: string, desiredCharset?: string): ZipArchiveCatalog {
  const FileCls = inu.jvm.cls('java.io.File')
  const RandomAccessFileCls = inu.jvm.cls('java.io.RandomAccessFile')
  const StringCls = inu.jvm.cls('java.lang.String')
  const CRC32Cls = inu.jvm.cls('java.util.zip.CRC32')
  const ByteBufferCls = inu.jvm.cls('java.nio.ByteBuffer')
  const littleEndian = inu.jvm.cls('java.nio.ByteOrder').getStaticField('LITTLE_ENDIAN')

  const file = new FileCls(filePath)
  if (!Boolean(file.call('exists'))) {
    throw new CorruptedArchiveError(t('archive.errors.archiveNotFound', { path: filePath }))
  }

  const raf = new RandomAccessFileCls(file, 'r')
  try {
    const fileLength = Number(raf.call('length'))
    if (fileLength < 22) {
      throw new CorruptedArchiveError(t('archive.errors.fileTooSmallForZip', { size: fileLength }))
    }

    const channel = raf.call('getChannel') as JavaObject
    const scanSize = Math.min(fileLength, 65557)
    const scanStart = fileLength - scanSize

    channel.call('position', scanStart)
    const scanBb = ByteBufferCls.callStatic('allocate', scanSize) as JavaObject
    scanBb.call('order', littleEndian)
    readChannelFull(channel, scanBb, scanSize)

    let eocdPos = -1
    let eocdOffset = -1
    for (let i = scanSize - 22; i >= 0; i--) {
      if ((Number(scanBb.call('getInt', i)) >>> 0) === EOCD_SIG) {
        const commentLen = Number(scanBb.call('getShort', i + 20)) & 0xffff
        if (i + 22 + commentLen <= scanSize) {
          eocdPos = i
          eocdOffset = scanStart + i
          break
        }
      }
    }
    if (eocdPos === -1) throw new CorruptedArchiveError(t('archive.errors.eocdNotFound'))

    const totalEntries = Number(scanBb.call('getShort', eocdPos + 10)) & 0xffff
    const cdSize = Number(scanBb.call('getInt', eocdPos + 12)) >>> 0
    const cdOffset = Number(scanBb.call('getInt', eocdPos + 16)) >>> 0

    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new UnsupportedArchiveError(t('archive.errors.zip64Unsupported'))
    }
    if (cdSize > 10 * 1024 * 1024) {
      throw new SizeLimitError(t('archive.errors.entryExceedsLimit', { name: 'Central Directory', size: Math.round(cdSize / 1024 / 1024), limit: 10 }))
    }
    if (cdOffset + cdSize > eocdOffset || eocdOffset > fileLength) {
      throw new CorruptedArchiveError(`${t('archive.errors.corruptedStructure')}: cdOffset (${cdOffset}) + cdSize (${cdSize}) > eocdOffset (${eocdOffset})`)
    }
    if (totalEntries > 5000) {
      throw new SizeLimitError(t('archive.errors.fileCountExceeded', { count: totalEntries, limit: 5000 }))
    }

    const cdBb = ByteBufferCls.callStatic('allocate', cdSize) as JavaObject
    cdBb.call('order', littleEndian)
    channel.call('position', cdOffset)
    readChannelFull(channel, cdBb, cdSize)

    const cdBytes = cdBb.call('array') as JavaObject
    const lfhBb = ByteBufferCls.callStatic('allocate', 30) as JavaObject
    lfhBb.call('order', littleEndian)

    let stringCtor: JavaConstructor | null = null
    try { stringCtor = StringCls.getDeclaredConstructor('([BIILjava/lang/String;)V') } catch { }
    const decode = (off: number, len: number, cs: string) => decodeByteRange(cdBytes, cdBb, stringCtor, off, len, cs)

    let ptr = 0
    const rawEntries: Array<{
      index: number
      flag: number
      method: number
      dosTime: number
      dosDate: number
      crc32: number
      compSize: number
      uncompSize: number
      nameOffset: number
      nameLen: number
      externalAttr: number
      localHeaderOffset: number
      unicodeName: string | null
      isWinZipAes: boolean
    }> = []

    for (let i = 0; i < totalEntries; i++) {
      if (ptr + 46 > cdSize) throw new CorruptedArchiveError(t('archive.errors.unexpectedCdEnd', { index: i }))

      const sig = Number(cdBb.call('getInt', ptr)) >>> 0
      if (sig !== CD_SIG) throw new CorruptedArchiveError(t('archive.errors.invalidCdSig', { sig: sig.toString(16), index: i }))

      const flag = Number(cdBb.call('getShort', ptr + 8)) & 0xffff
      const method = Number(cdBb.call('getShort', ptr + 10)) & 0xffff
      const dosTime = Number(cdBb.call('getShort', ptr + 12)) & 0xffff
      const dosDate = Number(cdBb.call('getShort', ptr + 14)) & 0xffff
      const crc32 = Number(cdBb.call('getInt', ptr + 16)) >>> 0
      const compSize = Number(cdBb.call('getInt', ptr + 20)) >>> 0
      const uncompSize = Number(cdBb.call('getInt', ptr + 24)) >>> 0
      const nameLen = Number(cdBb.call('getShort', ptr + 28)) & 0xffff
      const extraLen = Number(cdBb.call('getShort', ptr + 30)) & 0xffff
      const commentLen = Number(cdBb.call('getShort', ptr + 32)) & 0xffff
      const externalAttr = Number(cdBb.call('getInt', ptr + 38)) >>> 0
      const localHeaderOffset = Number(cdBb.call('getInt', ptr + 42)) >>> 0

      if (nameLen > 1024) throw new CorruptedArchiveError(t('archive.errors.nameLenExceeded', { len: nameLen, limit: 1024 }))
      if (extraLen > 4096) throw new CorruptedArchiveError(t('archive.errors.extraLenExceeded', { len: extraLen, limit: 4096 }))
      if (commentLen > 4096) throw new CorruptedArchiveError(t('archive.errors.commentLenExceeded', { len: commentLen, limit: 4096 }))
      if (nameLen + extraLen + commentLen > 65535) throw new CorruptedArchiveError(t('archive.errors.fieldsTotalExceeded'))
      if (ptr + 46 + nameLen + extraLen + commentLen > cdSize) throw new CorruptedArchiveError(t('archive.errors.cdRecordOutOfBounds'))
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
        throw new UnsupportedArchiveError(t('archive.errors.zip64Unsupported'))
      }

      const nameOffset = ptr + 46
      const extraOffset = nameOffset + nameLen
      let unicodeName: string | null = null
      let isWinZipAes = method === 99
      let ePtr = extraOffset
      const extraEnd = extraOffset + extraLen

      while (ePtr + 4 <= extraEnd) {
        const tag = Number(cdBb.call('getShort', ePtr)) & 0xffff
        const tagLen = Number(cdBb.call('getShort', ePtr + 2)) & 0xffff
        if (tag === 0x7075 && tagLen >= 5 && ePtr + 4 + tagLen <= extraEnd) {
          if ((Number(cdBb.call('get', ePtr + 4)) & 0xff) === 1) {
            const expectedNameCrc = Number(cdBb.call('getInt', ePtr + 5)) >>> 0
            const crcCalc = new CRC32Cls()
            crcCalc.call('update', cdBytes, nameOffset, nameLen)
            if ((Number(crcCalc.call('getValue')) >>> 0) === expectedNameCrc) {
              unicodeName = decode(ePtr + 9, tagLen - 5, 'UTF-8') || null
            }
          }
        } else if (tag === 0x9901) {
          isWinZipAes = true
        }
        ePtr += 4 + tagLen
      }

      rawEntries.push({
        index: i, flag, method, dosTime, dosDate, crc32, compSize, uncompSize,
        nameOffset, nameLen, externalAttr, localHeaderOffset, unicodeName, isWinZipAes,
      })
      ptr += 46 + nameLen + extraLen + commentLen
    }

    let detectedEncoding = desiredCharset || 'UTF-8'
    let hasBadChars = false

    if (!desiredCharset) {
      const needsFallback = rawEntries.some((re) => {
        if ((re.flag & 0x0800) !== 0) return false
        const s = decode(re.nameOffset, re.nameLen, 'UTF-8')
        return !s || s.includes('\uFFFD')
      })

      if (needsFallback) {
        hasBadChars = true
        const score = (cs: string) => {
          let cyr = 0
          let bad = false
          for (const re of rawEntries) {
            if ((re.flag & 0x0800) !== 0) continue
            const s = decode(re.nameOffset, re.nameLen, cs)
            if (!s || s.includes('\uFFFD')) bad = true
            if (/[\u0400-\u04FF]/.test(s)) cyr++
          }
          return { cyr, bad }
        }
        const cp866 = score('IBM866')
        if (!cp866.bad && cp866.cyr > 0) {
          detectedEncoding = 'IBM866'
        } else {
          const w1251 = score('windows-1251')
          detectedEncoding = !w1251.bad && w1251.cyr > 0 ? 'windows-1251' : 'IBM866'
        }
      }
    }

    const entries: ZipEntryInfo[] = []
    for (const re of rawEntries) {
      const entryPath = re.unicodeName
        ? re.unicodeName
        : (re.flag & 0x0800) !== 0
          ? decode(re.nameOffset, re.nameLen, 'UTF-8')
          : decode(re.nameOffset, re.nameLen, detectedEncoding) || decode(re.nameOffset, re.nameLen, 'UTF-8')

      validatePathTraversal(entryPath)
      const normalizedPath = entryPath.replace(/\\/g, '/')

      if (re.localHeaderOffset + 30 > fileLength) {
        throw new CorruptedArchiveError(t('archive.errors.lfhOutOfBounds', { offset: re.localHeaderOffset, size: fileLength }))
      }

      lfhBb.call('clear')
      channel.call('position', re.localHeaderOffset)
      readChannelFull(channel, lfhBb, 30)

      const lfhSig = Number(lfhBb.call('getInt', 0)) >>> 0
      if (lfhSig !== LFH_SIG) {
        throw new CorruptedArchiveError(t('archive.errors.corruptedLfhSig', { sig: lfhSig.toString(16), index: re.index }))
      }

      const localNameLen = Number(lfhBb.call('getShort', 26)) & 0xffff
      const localExtraLen = Number(lfhBb.call('getShort', 28)) & 0xffff
      if (localNameLen > 1024 || localExtraLen > 4096) {
        throw new CorruptedArchiveError(t('archive.errors.lfhLimitsExceeded', { nameLen: localNameLen, extraLen: localExtraLen }))
      }

      const dataOffset = re.localHeaderOffset + 30 + localNameLen + localExtraLen
      if (dataOffset > fileLength || dataOffset + re.compSize > fileLength || dataOffset + re.compSize > cdOffset) {
        throw new CorruptedArchiveError(t('archive.errors.inconsistentDataOffset', { dataOffset, compSize: re.compSize, cdOffset }))
      }

      const unixMode = (re.externalAttr >>> 16) & 0xffff
      const isDir = normalizedPath.endsWith('/')
        || (unixMode !== 0 && (unixMode & 0o170000) === 0o040000)
        || (unixMode === 0 && Boolean(re.externalAttr & 0x10))

      const year = ((re.dosDate >> 9) & 0x7f) + 1980
      const month = Math.max(0, Math.min(11, ((re.dosDate >> 5) & 0x0f) - 1))
      const day = Math.max(1, Math.min(31, re.dosDate & 0x1f))
      const hour = Math.min(23, (re.dosTime >> 11) & 0x1f)
      const min = Math.min(59, (re.dosTime >> 5) & 0x3f)
      const sec = Math.min(59, (re.dosTime & 0x1f) * 2)

      entries.push({
        index: re.index,
        rawPath: normalizedPath,
        name: normalizedPath.split('/').filter(Boolean).pop() || normalizedPath,
        size: re.uncompSize,
        compressedSize: re.compSize,
        method: re.method,
        crc32: re.crc32,
        mtime: new Date(year, month, day, hour, min, sec).getTime(),
        mtimeStr: `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`,
        isDir,
        isEncrypted: Boolean(re.flag & 1),
        isWinZipAes: re.isWinZipAes,
        flag: re.flag,
        dosTime: re.dosTime,
        localHeaderOffset: re.localHeaderOffset,
        dataOffset,
      })
    }

    return { entries, totalEntries: entries.length, cdOffset, cdSize, fileLength, detectedEncoding, hasBadChars }
  } finally {
    try { raf.call('close') } catch { }
  }
}

export function listZipEntries(
  filePath: string,
  maxEntries = 1000,
  charsetCandidate?: string
): { entries: Array<{ name: string; size: number; mtime: string; isDir: boolean; isEncrypted: boolean }>; totalCount: number; hasBadChars: boolean } {
  if (typeof inu === 'undefined' || !inu?.jvm) {
    return { entries: [], totalCount: 0, hasBadChars: false }
  }
  try {
    const catalog = readZipCatalog(filePath, charsetCandidate)
    return {
      entries: catalog.entries.slice(0, maxEntries).map((e) => ({
        name: e.rawPath,
        size: e.size,
        mtime: e.mtimeStr,
        isDir: e.isDir,
        isEncrypted: e.isEncrypted,
      })),
      totalCount: catalog.totalEntries,
      hasBadChars: catalog.hasBadChars,
    }
  } catch {
    return { entries: [], totalCount: 0, hasBadChars: false }
  }
}

export function openZipFile(filePath: string): JavaObject | null {
  if (typeof inu === 'undefined' || !inu?.jvm) return null
  try {
    return new (inu.jvm.cls('java.util.zip.ZipFile'))(new (inu.jvm.cls('java.io.File'))(filePath))
  } catch {
    return null
  }
}

export function closeZipFile(zip: JavaObject | null): void {
  try { zip?.call('close') } catch { }
}

function findZipEntry(zip: JavaObject, entryName: string): JavaObject | null {
  let entry = zip.call('getEntry', entryName) as JavaObject | null
  if (!entry && entryName.startsWith('/')) entry = zip.call('getEntry', entryName.slice(1)) as JavaObject | null
  if (!entry && !entryName.startsWith('/') && !entryName.startsWith('xl/')) {
    entry = zip.call('getEntry', 'xl/' + entryName) as JavaObject | null
  }
  if (entry) return entry

  const norm = entryName.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '').toLowerCase()
  const entries = zip.call('entries') as JavaObject
  while (Boolean(entries.call('hasMoreElements'))) {
    const cand = entries.call('nextElement') as JavaObject
    const candName = String(cand.call('getName')).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '').toLowerCase()
    if (candName === norm) return cand
  }
  return null
}

export function readZipEntryText(
  filePathOrZip: string | JavaObject,
  entryName: string,
  maxBytes = 2 * 1024 * 1024,
  charset = 'UTF-8'
): string | null {
  if (typeof inu === 'undefined' || !inu?.jvm) return null

  let zip: JavaObject | null = null
  const shouldClose = typeof filePathOrZip === 'string'
  let isr: JavaObject | null = null

  try {
    zip = shouldClose ? openZipFile(filePathOrZip) : filePathOrZip
    if (!zip) return null

    const entry = findZipEntry(zip, entryName)
    if (!entry) return null

    const size = Number(entry.call('getSize'))
    if (size > maxBytes) return null

    const InputStreamReaderCls = inu.jvm.cls('java.io.InputStreamReader')
    const ArrayCls = inu.jvm.cls('java.lang.reflect.Array')
    const CharacterCls = inu.jvm.cls('java.lang.Character')
    const StringCls = inu.jvm.cls('java.lang.String')

    isr = new InputStreamReaderCls(zip.call('getInputStream', entry), charset)
    const charBuf = ArrayCls.callStatic('newInstance', CharacterCls.getStaticField('TYPE'), 16384) as JavaObject
    const chunks: string[] = []
    let totalChars = 0

    while (true) {
      const count = Number(isr.call('read', charBuf, 0, 16384))
      if (count <= 0) break
      chunks.push(String(StringCls.callStatic('valueOf', charBuf, 0, count)))
      totalChars += count
      if (totalChars * 2 > maxBytes) break
    }
    return chunks.join('')
  } catch {
    return null
  } finally {
    try { isr?.call('close') } catch { }
    if (shouldClose) closeZipFile(zip)
  }
}

export function readZipEntryBase64(
  filePathOrZip: string | JavaObject,
  entryName: string,
  maxBytes = 10 * 1024 * 1024
): string | null {
  if (typeof inu === 'undefined' || !inu?.jvm) return null

  let zip: JavaObject | null = null
  const shouldClose = typeof filePathOrZip === 'string'
  let is: JavaObject | null = null

  try {
    zip = shouldClose ? openZipFile(filePathOrZip) : filePathOrZip
    if (!zip) return null

    const entry = findZipEntry(zip, entryName)
    if (!entry) return null

    const size = Number(entry.call('getSize'))
    if (size > maxBytes) return null

    is = zip.call('getInputStream', entry) as JavaObject
    if (!is) return null

    const baos = new (inu.jvm.cls('java.io.ByteArrayOutputStream'))()
    const inCh = inu.jvm.cls('java.nio.channels.Channels').callStatic('newChannel', is) as JavaObject
    const outCh = inu.jvm.cls('java.nio.channels.Channels').callStatic('newChannel', baos) as JavaObject
    const bb = inu.jvm.cls('java.nio.ByteBuffer').callStatic('allocate', 32768) as JavaObject

    let total = 0
    while (true) {
      bb.call('clear')
      const count = Number(inCh.call('read', bb))
      if (count <= 0) break
      total += count
      if (total > maxBytes) return null
      bb.call('flip')
      while (Boolean(bb.call('hasRemaining'))) {
        outCh.call('write', bb)
      }
    }

    const Base64Cls = inu.jvm.cls('android.util.Base64')
    return String(Base64Cls.callStatic('encodeToString', baos.call('toByteArray'), Number(Base64Cls.getStaticField('NO_WRAP'))))
  } catch {
    return null
  } finally {
    try { is?.call('close') } catch { }
    if (shouldClose) closeZipFile(zip)
  }
}
