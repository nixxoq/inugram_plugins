import { closeZipFile, openZipFile, readZipEntryBase64 } from '../archive/zip/helper.js'

let mediaSeq = 1

export function getMimeForPath(entryPath: string): string {
  const lower = entryPath.toLowerCase()
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  return 'image/png'
}

function getExtForPath(entryPath: string): string {
  const dot = entryPath.lastIndexOf('.')
  if (dot === -1) return 'png'
  const ext = entryPath.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '')
  return ext || 'png'
}

export function createMediaCacheDir(): string | null {
  if (typeof inu === 'undefined' || !inu?.jvm) return null
  try {
    const appCtx = inu.jvm.cls('org.telegram.messenger.ApplicationLoader').getStaticField('applicationContext') as JavaObject
    const cacheDir = appCtx.call('getCacheDir') as JavaObject
    const root = `${String(cacheDir.call('getAbsolutePath'))}/doc_view_media`
    const dirPath = `${root}/${Date.now()}_${mediaSeq++}`
    const dirFile = new (inu.jvm.cls('java.io.File'))(dirPath)
    dirFile.call('mkdirs')
    return Boolean(dirFile.call('exists')) ? String(dirFile.call('getAbsolutePath')) : null
  } catch {
    return null
  }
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

export function cleanupMediaCacheDir(mediaDir: string | null): void {
  if (!mediaDir || typeof inu === 'undefined' || !inu?.jvm) return
  try {
    deleteRecursively(new (inu.jvm.cls('java.io.File'))(mediaDir))
  } catch { }
}

function findEntry(zip: JavaObject, entryName: string): JavaObject | null {
  const norm = entryName.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '')
  let entry = zip.call('getEntry', norm) as JavaObject | null
  if (entry) return entry

  const lowerNorm = norm.toLowerCase()
  const entries = zip.call('entries') as JavaObject
  while (Boolean(entries.call('hasMoreElements'))) {
    const cand = entries.call('nextElement') as JavaObject
    const candName = String(cand.call('getName')).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '').toLowerCase()
    if (candName === lowerNorm) return cand
  }
  return null
}

function downscaleImageIfNeeded(rawPath: string, mediaDir: string, idx: number, ext: string, rawSize: number, maxDim: number): string {
  const FileCls = inu.jvm.cls('java.io.File')
  const isRaster = ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'webp'

  if (!isRaster || rawSize <= 250 * 1024) {
    const finalName = `m_${idx}.${ext}`
    const finalFile = new FileCls(mediaDir, finalName)
    const rawFile = new FileCls(rawPath)
    if (Boolean(rawFile.call('renameTo', finalFile))) return finalName
    return new FileCls(rawPath).call('getName')
  }

  try {
    const BitmapFactoryCls = inu.jvm.cls('android.graphics.BitmapFactory')
    const OptionsCls = inu.jvm.cls('android.graphics.BitmapFactory$Options')
    const BitmapCls = inu.jvm.cls('android.graphics.Bitmap')
    const CompressFormatCls = inu.jvm.cls('android.graphics.Bitmap$CompressFormat')
    const FileOutputStreamCls = inu.jvm.cls('java.io.FileOutputStream')

    const probe = new OptionsCls()
    probe.setField('inJustDecodeBounds', true)
    BitmapFactoryCls.callStatic('decodeFile', rawPath, probe)
    const outW = Number(probe.getField('outWidth'))
    const outH = Number(probe.getField('outHeight'))

    if (outW <= 0 || outH <= 0 || (outW <= maxDim && outH <= maxDim && rawSize <= 350 * 1024)) {
      const finalName = `m_${idx}.${ext}`
      const finalFile = new FileCls(mediaDir, finalName)
      if (Boolean(new FileCls(rawPath).call('renameTo', finalFile))) return finalName
      return new FileCls(rawPath).call('getName')
    }

    let sampleSize = 1
    while (outW / sampleSize > maxDim || outH / sampleSize > maxDim) sampleSize *= 2

    const opts = new OptionsCls()
    opts.setField('inSampleSize', sampleSize)
    let bmp = BitmapFactoryCls.callStatic('decodeFile', rawPath, opts) as JavaObject | null
    if (!bmp) {
      const finalName = `m_${idx}.${ext}`
      new FileCls(rawPath).call('renameTo', new FileCls(mediaDir, finalName))
      return finalName
    }

    try {
      const bw = Number(bmp.call('getWidth'))
      const bh = Number(bmp.call('getHeight'))
      if (bw > maxDim || bh > maxDim) {
        const scale = Math.min(maxDim / bw, maxDim / bh)
        const scaled = BitmapCls.callStatic(
          'createScaledBitmap',
          bmp,
          Math.max(1, Math.round(bw * scale)),
          Math.max(1, Math.round(bh * scale)),
          true
        ) as JavaObject | null
        if (scaled && !Boolean(scaled.call('equals', bmp))) {
          try { bmp.call('recycle') } catch { }
          bmp = scaled
        }
      }

      const keepPng = ext === 'png' && Boolean(bmp.call('hasAlpha'))
      const outExt = keepPng ? 'png' : 'jpg'
      const finalName = `m_${idx}.${outExt}`
      const outFile = new FileCls(mediaDir, finalName)
      const fos = new FileOutputStreamCls(outFile)
      try {
        const fmt = CompressFormatCls.getStaticField(keepPng ? 'PNG' : 'JPEG')
        bmp.call('compress', fmt, 85, fos)
      } finally {
        try { fos.call('close') } catch { }
      }

      try { new FileCls(rawPath).call('delete') } catch { }
      return finalName
    } finally {
      try { bmp.call('recycle') } catch { }
    }
  } catch {
    const finalName = `m_${idx}.${ext}`
    try { new FileCls(rawPath).call('renameTo', new FileCls(mediaDir, finalName)) } catch { }
    return finalName
  }
}

export function extractZipMediaToUrl(
  zipOrPath: string | JavaObject,
  entryPath: string,
  mediaDir: string | null,
  maxDim = 1600
): string | null {
  if (!mediaDir) {
    const b64 = readZipEntryBase64(zipOrPath as any, entryPath)
    if (!b64) return null
    return `data:${getMimeForPath(entryPath)};base64,${b64}`
  }

  if (typeof inu === 'undefined' || !inu?.jvm) return null

  const shouldClose = typeof zipOrPath === 'string'
  let zip: JavaObject | null = null
  let is: JavaObject | null = null
  let fos: JavaObject | null = null

  try {
    zip = shouldClose ? openZipFile(zipOrPath) : zipOrPath
    if (!zip) return null

    const entry = findEntry(zip, entryPath)
    if (!entry) return null

    const size = Number(entry.call('getSize'))
    if (size > 25 * 1024 * 1024) return null

    const idx = mediaSeq++
    const ext = getExtForPath(entryPath)
    const FileCls = inu.jvm.cls('java.io.File')
    const rawFile = new FileCls(mediaDir, `raw_${idx}.${ext}`)
    const rawPath = String(rawFile.call('getAbsolutePath'))

    is = zip.call('getInputStream', entry) as JavaObject
    if (!is) return null

    fos = new (inu.jvm.cls('java.io.FileOutputStream'))(rawFile)
    const inCh = inu.jvm.cls('java.nio.channels.Channels').callStatic('newChannel', is) as JavaObject
    const outCh = fos.call('getChannel') as JavaObject
    const bb = inu.jvm.cls('java.nio.ByteBuffer').callStatic('allocate', 32768) as JavaObject

    let total = 0
    while (true) {
      bb.call('clear')
      const n = Number(inCh.call('read', bb))
      if (n <= 0) break
      total += n
      if (total > 25 * 1024 * 1024) return null
      bb.call('flip')
      while (Boolean(bb.call('hasRemaining'))) {
        outCh.call('write', bb)
      }
    }
    fos.call('close')
    fos = null

    const finalName = downscaleImageIfNeeded(rawPath, mediaDir, idx, ext, total, maxDim)
    return `https://docview.local/m/${finalName}`
  } catch {
    return null
  } finally {
    try { fos?.call('close') } catch { }
    try { is?.call('close') } catch { }
    if (shouldClose) closeZipFile(zip)
  }
}
