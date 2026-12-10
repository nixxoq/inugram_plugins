import { createXmlParser, asArray } from '../utils/xml.js'
import type { PaginatedDoc } from '../types.js'
import { paginate } from '../viewer/text/textReader.js'
import { listZipEntries, openZipFile, closeZipFile, readZipEntryText } from '../archive/zip/helper.js'
import { stripHtml } from '../utils/html.js'
import { t } from '../i18n/index.js'

const xmlParser = createXmlParser({ processEntities: false, trimValues: true })

export async function parseEpubDocument(filePath: string): Promise<PaginatedDoc> {
  const zip = openZipFile(filePath)
  const src = zip || filePath
  try {
    const containerXml = readZipEntryText(src, 'META-INF/container.xml')
    if (!containerXml) throw new Error(t('books.containerNotFound'))

    const container = xmlParser.parse(containerXml)
    const rf = asArray(container?.container?.rootfiles?.rootfile)[0]
    const opfPath = String(rf?.['@_full-path'] || '')
    if (!opfPath) throw new Error(t('books.fullPathNotFound'))

    const opfXml = readZipEntryText(src, opfPath)
    if (!opfXml) throw new Error(t('books.packageFileNotFound', { path: opfPath }))

    const opf = xmlParser.parse(opfXml)
    const baseDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''

    const manifestMap: Record<string, string> = {}
    for (const it of asArray(opf?.package?.manifest?.item)) {
      const id = String(it?.['@_id'] || '')
      const href = String(it?.['@_href'] || '')
      if (id && href) manifestMap[id] = href
    }

    const spineList = asArray(opf?.package?.spine?.itemref)
    const { entries } = listZipEntries(filePath, 500)
    const entryNames = new Set(entries.map((e) => e.name))
    const pages: string[] = []

    for (const ref of spineList) {
      const href = manifestMap[String(ref?.['@_idref'] || '')]
      if (!href) continue

      const cleanHref = decodeURIComponent(href.split('#')[0])
      let fullHref = baseDir + cleanHref
      if (!entryNames.has(fullHref) && fullHref.startsWith('/')) {
        fullHref = fullHref.slice(1)
      }

      if (!entryNames.has(fullHref)) {
        const resolved: string[] = []
        for (const p of (baseDir + cleanHref).split('/')) {
          if (p === '..') resolved.pop()
          else if (p !== '.' && p) resolved.push(p)
        }
        fullHref = resolved.join('/')
      }

      const chapterHtml = readZipEntryText(src, fullHref)
      if (!chapterHtml) continue

      const text = stripHtml(chapterHtml)
      if (text) pages.push(...paginate(text))
    }

    return {
      pages: pages.length > 0 ? pages : [t('books.noTextInBook')],
      font: 1,
      wrap: true,
    }
  } finally {
    closeZipFile(zip)
  }
}