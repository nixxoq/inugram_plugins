import {
  CorruptedArchiveError,
  SizeLimitError,
  UnsupportedArchiveError,
  ZipBombError,
  CancelledError,
  SessionQuotaExceededError,
  TimeoutError,
  TruncatedEntryError,
  UnsupportedCompressionMethodError,
  PasswordRequiredError,
  InvalidPasswordError,
} from './errors.js'
import type { ZipEntryInfo } from './zip/helper.js'
import { ZipCryptoEngine } from './zip/crypto.js'
import { t } from '../i18n/index.js'

const MAX_SINGLE_FILE_SIZE = 50 * 1024 * 1024
const MAX_SESSION_CACHE_SIZE = 150 * 1024 * 1024
const EXTRACTION_TIMEOUT_MS = 10000
const MAX_EXPANSION_RATIO = 100
const CHUNK_SIZE = 32768

export interface CancellationToken {
  isCancelled: boolean
  onCancelled?: (cb: () => void) => () => void
}

export interface ViewerOwnershipLease {
  readonly targetPath: string
  readonly generation: number
  release(): Promise<void>
}

interface CacheEntry {
  targetPath: string
  size: number
  refCount: number
  lastAccessed: number
  generation: number
}

const activeSessions = new Map<string, ArchiveSession>()

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function hashString(str: string): string {
  let hash = 2166136261
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16)
}

function deleteRecursively(file: JavaObject): void {
  try {
    if (!Boolean(file.call('exists'))) return
    if (Boolean(file.call('isDirectory'))) {
      const children = file.call('listFiles') as JavaObject | null
      if (children) {
        const ArrayCls = inu.jvm.cls('java.lang.reflect.Array')
        const len = Number(ArrayCls.callStatic('getLength', children))
        for (let i = 0; i < len; i++) {
          const child = ArrayCls.callStatic('get', children, i) as JavaObject | null
          if (child) deleteRecursively(child)
        }
      }
    }
    file.call('delete')
  } catch { }
}

function getCacheRootDir(): string {
  try {
    const appCtx = inu.jvm.cls('org.telegram.messenger.ApplicationLoader').getStaticField('applicationContext') as JavaObject
    const cacheDir = appCtx.call('getCacheDir') as JavaObject
    return `${String(cacheDir.call('getAbsolutePath'))}/doc_view_archive`
  } catch {
    return '/data/local/tmp/doc_view_archive'
  }
}

class ArchiveSession {
  readonly sessionDirPath: string
  readonly sessionDir: JavaObject
  readonly entries = new Map<string, CacheEntry>()
  readonly inFlight = new Map<string, Promise<string>>()
  totalBytes = 0
  nextGeneration = 1
  closed = false

  constructor(readonly archivePath: string) {
    const FileCls = inu.jvm.cls('java.io.File')
    this.sessionDirPath = `${getCacheRootDir()}/${hashString(archivePath)}_${Date.now()}`
    this.sessionDir = new FileCls(this.sessionDirPath)
    this.sessionDir.call('mkdirs')
  }

  createLease(key: string, entry: CacheEntry): ViewerOwnershipLease {
    entry.refCount++
    entry.lastAccessed = Date.now()
    const generation = entry.generation
    let released = false
    return {
      targetPath: entry.targetPath,
      generation,
      release: async () => {
        if (released) return
        released = true
        const current = this.entries.get(key)
        if (current && current.generation === generation) {
          current.refCount = Math.max(0, current.refCount - 1)
          current.lastAccessed = Date.now()
        }
        this.cleanupIfClosedAndIdle()
      },
    }
  }

  evictLRU(neededBytes: number): void {
    const candidates = Array.from(this.entries.entries())
      .filter(([, e]) => e.refCount === 0)
      .sort((a, b) => a[1].lastAccessed - b[1].lastAccessed)

    const FileCls = inu.jvm.cls('java.io.File')
    for (const [key, entry] of candidates) {
      if (this.totalBytes + neededBytes <= MAX_SESSION_CACHE_SIZE) break
      try { new FileCls(entry.targetPath).call('delete') } catch { }
      this.totalBytes = Math.max(0, this.totalBytes - entry.size)
      this.entries.delete(key)
    }

    if (this.totalBytes + neededBytes > MAX_SESSION_CACHE_SIZE) {
      throw new SessionQuotaExceededError(
        t('archive.errors.quotaExceeded', { size: Math.round(neededBytes / 1024 / 1024) })
      )
    }
  }

  cleanupIfClosedAndIdle(): void {
    if (!this.closed) return
    if (this.inFlight.size > 0) return
    for (const entry of this.entries.values()) {
      if (entry.refCount > 0) return
    }
    this.entries.clear()
    this.totalBytes = 0
    deleteRecursively(this.sessionDir)
  }
}

function getOrCreateSession(archivePath: string): ArchiveSession {
  const existing = activeSessions.get(archivePath)
  if (existing && !existing.closed) return existing
  const session = new ArchiveSession(archivePath)
  activeSessions.set(archivePath, session)
  return session
}

export async function closeArchiveSession(archivePath: string): Promise<void> {
  const session = activeSessions.get(archivePath)
  if (!session) return
  activeSessions.delete(archivePath)
  session.closed = true
  session.cleanupIfClosedAndIdle()
}

function checkCancelled(token?: CancellationToken): void {
  if (token?.isCancelled) throw new CancelledError(t('archive.errors.cancelled'))
}

async function extractEntryToFile(
  archivePath: string,
  entry: ZipEntryInfo,
  targetPath: string,
  token?: CancellationToken,
  password?: string
): Promise<number> {
  if (entry.isDir) throw new UnsupportedArchiveError(t('archive.errors.corruptedStructure'))
  if (entry.isWinZipAes) throw new UnsupportedArchiveError(t('archive.errors.winzipAesUnsupported'))
  if (entry.method !== 0 && entry.method !== 8) {
    throw new UnsupportedCompressionMethodError(t('archive.errors.unsupportedCompression', { method: entry.method }))
  }
  if (entry.size > MAX_SINGLE_FILE_SIZE) {
    throw new SizeLimitError(t('archive.errors.singleFileSizeExceeded', { limit: MAX_SINGLE_FILE_SIZE }))
  }
  if (entry.isEncrypted && !password) {
    throw new PasswordRequiredError(t('archive.errors.passwordRequired'))
  }

  const FileCls = inu.jvm.cls('java.io.File')
  const RandomAccessFileCls = inu.jvm.cls('java.io.RandomAccessFile')
  const FileOutputStreamCls = inu.jvm.cls('java.io.FileOutputStream')
  const ArrayCls = inu.jvm.cls('java.lang.reflect.Array')
  const byteType = inu.jvm.cls('java.lang.Byte').getStaticField('TYPE')
  const CRC32Cls = inu.jvm.cls('java.util.zip.CRC32')

  const tmpPath = `${targetPath}.${Date.now()}.tmp`
  const tmpFile = new FileCls(tmpPath)
  const targetFile = new FileCls(targetPath)
  const parent = targetFile.call('getParentFile') as JavaObject | null
  if (parent && !Boolean(parent.call('exists'))) parent.call('mkdirs')

  let raf: JavaObject | null = null
  let fos: JavaObject | null = null
  let inflater: JavaObject | null = null

  const deadline = Date.now() + EXTRACTION_TIMEOUT_MS

  try {
    raf = new RandomAccessFileCls(new FileCls(archivePath), 'r')
    raf.call('seek', entry.dataOffset)

    let remaining = entry.compressedSize
    let crypto: ZipCryptoEngine | null = null

    if (entry.isEncrypted && password) {
      if (remaining < 12) throw new CorruptedArchiveError(t('archive.errors.corruptedCompressedSize'))
      const hdrJava = ArrayCls.callStatic('newInstance', byteType, 12) as JavaObject
      let hdrRead = 0
      while (hdrRead < 12) {
        const r = Number(raf.call('read', hdrJava, hdrRead, 12 - hdrRead))
        if (r === -1) throw new TruncatedEntryError(t('archive.errors.truncatedZipCryptoHeader'))
        hdrRead += r
      }
      remaining -= 12

      const hdrBytes = new Uint8Array(12)
      for (let i = 0; i < 12; i++) hdrBytes[i] = Number(ArrayCls.callStatic('getByte', hdrJava, i)) & 0xff

      const checkByte = (entry.flag & 0x08) !== 0 ? (entry.dosTime >> 8) & 0xff : (entry.crc32 >>> 24) & 0xff
      const verified = ZipCryptoEngine.verifyHeader(hdrBytes, password, checkByte)
      if (!verified.isValid || !verified.engine) {
        throw new InvalidPasswordError(t('archive.errors.invalidPassword'))
      }
      crypto = verified.engine
    }

    fos = new FileOutputStreamCls(tmpFile)
    const crc = new CRC32Cls()
    const inBuf = ArrayCls.callStatic('newInstance', byteType, CHUNK_SIZE) as JavaObject
    const outBuf = entry.method === 8 ? (ArrayCls.callStatic('newInstance', byteType, CHUNK_SIZE) as JavaObject) : null
    if (entry.method === 8) inflater = new (inu.jvm.cls('java.util.zip.Inflater'))(true)

    let totalOut = 0
    let sinceYield = 0

    while (remaining > 0) {
      checkCancelled(token)
      if (Date.now() > deadline) throw new TimeoutError(t('archive.errors.timeout'))

      const toRead = Math.min(CHUNK_SIZE, remaining)
      const n = Number(raf.call('read', inBuf, 0, toRead))
      if (n <= 0) {
        throw new TruncatedEntryError(t(entry.method === 0 ? 'archive.errors.truncatedStored' : 'archive.errors.truncatedDeflate'))
      }
      remaining -= n

      if (crypto) {
        for (let i = 0; i < n; i++) {
          const cipher = Number(ArrayCls.callStatic('getByte', inBuf, i)) & 0xff
          const plain = crypto.decryptByte(cipher)
          ArrayCls.callStatic('setByte', inBuf, i, plain > 127 ? plain - 256 : plain)
        }
      }

      if (entry.method === 0) {
        totalOut += n
        if (totalOut > MAX_SINGLE_FILE_SIZE) {
          throw new SizeLimitError(t('archive.errors.singleFileSizeExceeded', { limit: MAX_SINGLE_FILE_SIZE }))
        }
        crc.call('update', inBuf, 0, n)
        fos.call('write', inBuf, 0, n)
        sinceYield += n
      } else if (inflater && outBuf) {
        inflater.call('setInput', inBuf, 0, n)
        while (!Boolean(inflater.call('needsInput')) && !Boolean(inflater.call('finished'))) {
          checkCancelled(token)
          const count = Number(inflater.call('inflate', outBuf, 0, CHUNK_SIZE))
          if (count <= 0) break
          totalOut += count
          if (totalOut > MAX_SINGLE_FILE_SIZE) {
            throw new SizeLimitError(t('archive.errors.singleFileSizeExceeded', { limit: MAX_SINGLE_FILE_SIZE }))
          }
          if (entry.compressedSize > 0 && totalOut > 1024 * 1024 && totalOut / entry.compressedSize > MAX_EXPANSION_RATIO) {
            throw new ZipBombError(t('archive.errors.zipBombRatio', { ratio: Math.round(totalOut / entry.compressedSize) }))
          }
          crc.call('update', outBuf, 0, count)
          fos.call('write', outBuf, 0, count)
          sinceYield += count
        }
      }

      if (sinceYield >= 512 * 1024) {
        sinceYield = 0
        await yieldEventLoop()
      }
    }

    fos.call('close')
    fos = null

    const actualCrc = Number(crc.call('getValue')) >>> 0
    if (entry.crc32 !== 0 && actualCrc !== entry.crc32) {
      if (entry.isEncrypted) throw new InvalidPasswordError(t('archive.errors.invalidPassword'))
      throw new CorruptedArchiveError(t('archive.errors.crcMismatch', { expected: entry.crc32.toString(16), computed: actualCrc.toString(16) }))
    }

    if (Boolean(targetFile.call('exists'))) targetFile.call('delete')
    if (!Boolean(tmpFile.call('renameTo', targetFile))) {
      throw new CorruptedArchiveError(t('archive.errors.publishFailed', { path: targetPath }))
    }

    return totalOut
  } catch (err) {
    try { fos?.call('close') } catch { }
    try { tmpFile.call('delete') } catch { }
    throw err
  } finally {
    try { inflater?.call('end') } catch { }
    try { fos?.call('close') } catch { }
    try { raf?.call('close') } catch { }
  }
}

export async function openArchiveEntryInViewer(
  archivePath: string,
  entry: ZipEntryInfo,
  options?: { cancellationToken?: CancellationToken; password?: string }
): Promise<{ targetPath: string; lease: ViewerOwnershipLease }> {
  const token = options?.cancellationToken
  checkCancelled(token)

  const session = getOrCreateSession(archivePath)
  const key = `${entry.index}:${entry.rawPath}`

  const cached = session.entries.get(key)
  if (cached) {
    const exists = Boolean(new (inu.jvm.cls('java.io.File'))(cached.targetPath).call('exists'))
    if (exists) {
      return { targetPath: cached.targetPath, lease: session.createLease(key, cached) }
    }
    session.totalBytes = Math.max(0, session.totalBytes - cached.size)
    session.entries.delete(key)
  }

  let promise = session.inFlight.get(key)
  if (!promise) {
    const safeName = entry.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-64) || 'entry'
    const targetPath = `${session.sessionDirPath}/${entry.index}_${safeName}`

    session.evictLRU(Math.max(entry.size, 0))

    promise = extractEntryToFile(archivePath, entry, targetPath, token, options?.password)
      .then((actualSize) => {
        const record: CacheEntry = {
          targetPath,
          size: actualSize,
          refCount: 0,
          lastAccessed: Date.now(),
          generation: session.nextGeneration++,
        }
        session.entries.set(key, record)
        session.totalBytes += actualSize
        return targetPath
      })
      .finally(() => {
        session.inFlight.delete(key)
        session.cleanupIfClosedAndIdle()
      })

    session.inFlight.set(key, promise)
  }

  const targetPath = await promise
  checkCancelled(token)

  const record = session.entries.get(key)
  if (!record) {
    throw new CancelledError(t('archive.errors.cancelled'))
  }
  return { targetPath, lease: session.createLease(key, record) }
}
