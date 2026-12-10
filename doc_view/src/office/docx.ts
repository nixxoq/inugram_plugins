import { createXmlParser, asArray } from '../utils/xml.js'
import type { PaginatedDoc } from '../types.js'
import { openZipFile, closeZipFile, readZipEntryText } from '../archive/zip/helper.js'
import { escapeHtml, linkifyText, sanitizeSafeUrl } from '../utils/html.js'
import { adaptColorForTheme, applyColorTransforms, parseThemeColorScheme } from './colorUtils.js'
import { extractZipMediaToUrl } from './mediaCache.js'
import { renderOfficeHtmlShell } from './render.js'
import { t } from '../i18n/index.js'

const xmlParser = createXmlParser()
const orderedParser = createXmlParser({ preserveOrder: true })

type OrderedNode = Record<string, any>

interface RunStyle {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  subscript?: boolean
  superscript?: boolean
  fontSizePt?: number
  fontFamily?: string
  color?: string
  highlight?: string
}

interface ParaStyle {
  align?: 'left' | 'center' | 'right' | 'justify'
  firstLineIndentPt?: number
  leftIndentPt?: number
  rightIndentPt?: number
  spaceBeforePt?: number
  spaceAfterPt?: number
  lineHeightRatio?: number
  tag?: string
  runStyle?: RunStyle
}

interface DocxStyles {
  defaults: { run: RunStyle; para: ParaStyle }
  stylesById: Map<string, { para: ParaStyle; run: RunStyle; basedOn?: string }>
}

interface NumberingLevel {
  format: string
  lvlText?: string
}

function parseTwipsToPt(twips: unknown): number | undefined {
  if (twips === undefined || twips === null) return undefined
  const val = parseFloat(String(twips))
  return isNaN(val) ? undefined : Math.round((val / 20.0) * 10) / 10
}

function parseHalfPtToPt(halfPt: unknown): number | undefined {
  if (halfPt === undefined || halfPt === null) return undefined
  const val = parseFloat(String(halfPt))
  return isNaN(val) ? undefined : Math.round((val / 2.0) * 10) / 10
}

function parseEmuToPt(emus: unknown): number | undefined {
  if (emus === undefined || emus === null) return undefined
  const val = parseFloat(String(emus))
  return isNaN(val) ? undefined : Math.round(val / 12700.0)
}

function normalizeColor(color: unknown): string | undefined {
  if (!color || typeof color !== 'string') return undefined
  const clean = color.trim()
  if (clean === 'auto') return undefined
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean}` : undefined
}

function resolveDocxColor(colorNode: any, themeColors: Map<string, string>): string | undefined {
  if (!colorNode || typeof colorNode !== 'object') return undefined
  const direct = normalizeColor(colorNode['@_val'])
  if (direct) return direct

  const themeKey = colorNode['@_themeColor']
  if (!themeKey) return undefined
  const base = themeColors.get(String(themeKey))
  if (!base) return undefined

  const tintHex = colorNode['@_themeTint']
  const shadeHex = colorNode['@_themeShade']
  if (tintHex || shadeHex) {
    const tint = tintHex ? (parseInt(String(tintHex), 16) / 255) * 100000 : undefined
    const shade = shadeHex ? (parseInt(String(shadeHex), 16) / 255) * 100000 : undefined
    return applyColorTransforms(base, { tint, shade })
  }
  return base
}

function parseRunProperties(rPr: any, themeColors: Map<string, string>): RunStyle {
  if (!rPr || typeof rPr !== 'object') return {}
  const style: RunStyle = {}

  if (rPr.b !== undefined && rPr.b?.['@_val'] !== '0' && rPr.b?.['@_val'] !== 'false') style.bold = true
  if (rPr.i !== undefined && rPr.i?.['@_val'] !== '0' && rPr.i?.['@_val'] !== 'false') style.italic = true
  if (rPr.u !== undefined && rPr.u?.['@_val'] !== 'none') style.underline = true
  if (rPr.strike !== undefined && rPr.strike?.['@_val'] !== '0' && rPr.strike?.['@_val'] !== 'false') style.strike = true

  const vertAlign = rPr.vertAlign?.['@_val']
  if (vertAlign === 'superscript') style.superscript = true
  if (vertAlign === 'subscript') style.subscript = true

  if (rPr.sz?.['@_val'] !== undefined) style.fontSizePt = parseHalfPtToPt(rPr.sz['@_val'])

  const rFonts = rPr.rFonts
  if (rFonts) {
    const font = rFonts['@_ascii'] || rFonts['@_hAnsi'] || rFonts['@_cs']
    if (font) style.fontFamily = String(font)
  }

  const color = resolveDocxColor(rPr.color, themeColors)
  if (color) style.color = color
  if (rPr.highlight?.['@_val'] && rPr.highlight['@_val'] !== 'none') style.highlight = String(rPr.highlight['@_val'])

  return style
}

function parseParaProperties(pPr: any, themeColors: Map<string, string>): ParaStyle {
  if (!pPr || typeof pPr !== 'object') return {}
  const style: ParaStyle = {}

  const jc = pPr.jc?.['@_val']
  if (jc === 'center') style.align = 'center'
  else if (jc === 'both' || jc === 'distribute') style.align = 'justify'
  else if (jc === 'right') style.align = 'right'
  else if (jc === 'left') style.align = 'left'

  if (pPr.ind) {
    if (pPr.ind['@_firstLine'] !== undefined) style.firstLineIndentPt = parseTwipsToPt(pPr.ind['@_firstLine'])
    if (pPr.ind['@_left'] !== undefined) style.leftIndentPt = parseTwipsToPt(pPr.ind['@_left'])
    if (pPr.ind['@_right'] !== undefined) style.rightIndentPt = parseTwipsToPt(pPr.ind['@_right'])
  }

  if (pPr.spacing) {
    if (pPr.spacing['@_before'] !== undefined) style.spaceBeforePt = parseTwipsToPt(pPr.spacing['@_before'])
    if (pPr.spacing['@_after'] !== undefined) style.spaceAfterPt = parseTwipsToPt(pPr.spacing['@_after'])
    if (pPr.spacing['@_line'] !== undefined && (pPr.spacing['@_lineRule'] === 'auto' || !pPr.spacing['@_lineRule'])) {
      const ratio = parseFloat(String(pPr.spacing['@_line'])) / 240.0
      if (!isNaN(ratio) && ratio > 0) style.lineHeightRatio = Math.round(ratio * 100) / 100
    }
  }

  if (pPr.rPr) style.runStyle = parseRunProperties(pPr.rPr, themeColors)
  return style
}

function parseStylesXml(stylesXml: string | null, themeColors: Map<string, string>): DocxStyles {
  const result: DocxStyles = { defaults: { run: {}, para: {} }, stylesById: new Map() }
  if (!stylesXml) return result

  try {
    const stylesNode = xmlParser.parse(stylesXml)?.styles
    if (!stylesNode) return result

    const docDefaults = stylesNode.docDefaults
    if (docDefaults) {
      if (docDefaults.rPrDefault?.rPr) result.defaults.run = parseRunProperties(docDefaults.rPrDefault.rPr, themeColors)
      if (docDefaults.pPrDefault?.pPr) result.defaults.para = parseParaProperties(docDefaults.pPrDefault.pPr, themeColors)
    }

    for (const s of asArray(stylesNode.style)) {
      const id = s['@_styleId']
      if (!id) continue
      const para = parseParaProperties(s.pPr, themeColors)
      const run = parseRunProperties(s.rPr, themeColors)
      const name = String(s.name?.['@_val'] || id).toLowerCase()
      const m = name.match(/heading\s*(\d)/i) || id.match(/heading\s*(\d)/i)

      if (m) para.tag = `h${Math.min(parseInt(m[1], 10), 6)}`
      else if (name === 'title') para.tag = 'h1'
      else if (name === 'subtitle') para.tag = 'h2'

      result.stylesById.set(id, { para, run, basedOn: s.basedOn?.['@_val'] })
    }
  } catch { }

  return result
}

function resolveParaStyle(styleId: string | undefined, styles: DocxStyles): { para: ParaStyle; run: RunStyle } {
  let currId = styleId
  const paraMerged: ParaStyle = { ...styles.defaults.para }
  const runMerged: RunStyle = { ...styles.defaults.run }

  const chain: string[] = []
  while (currId && styles.stylesById.has(currId) && !chain.includes(currId)) {
    chain.unshift(currId)
    currId = styles.stylesById.get(currId)?.basedOn
  }

  for (const id of chain) {
    const s = styles.stylesById.get(id)
    if (s) {
      Object.assign(paraMerged, s.para)
      Object.assign(runMerged, s.run)
    }
  }
  return { para: paraMerged, run: runMerged }
}

function parseRelationships(relsXml: string | null): Map<string, { target: string; type: string }> {
  const rels = new Map<string, { target: string; type: string }>()
  if (!relsXml) return rels
  try {
    const parsed = xmlParser.parse(relsXml)
    for (const r of asArray(parsed?.Relationships?.Relationship)) {
      const id = r['@_Id']
      const target = r['@_Target']
      if (id && target) rels.set(id, { target, type: r['@_Type'] || '' })
    }
  } catch { }
  return rels
}

function parseNumberingXml(numberingXml: string | null): Map<string, Map<number, NumberingLevel>> {
  const result = new Map<string, Map<number, NumberingLevel>>()
  if (!numberingXml) return result

  try {
    const parsed = xmlParser.parse(numberingXml)
    const abstractMap = new Map<string, Map<number, NumberingLevel>>()

    for (const an of asArray(parsed?.numbering?.abstractNum)) {
      const anId = String(an['@_abstractNumId'] || '')
      if (!anId) continue
      const lvlMap = new Map<number, NumberingLevel>()
      for (const lvl of asArray(an.lvl)) {
        const ilvl = parseInt(String(lvl['@_ilvl'] ?? '0'), 10) || 0
        lvlMap.set(ilvl, {
          format: String(lvl?.numFmt?.['@_val'] || 'bullet'),
          lvlText: lvl?.lvlText?.['@_val'],
        })
      }
      abstractMap.set(anId, lvlMap)
    }

    for (const num of asArray(parsed?.numbering?.num)) {
      const numId = String(num['@_numId'] || '')
      const anId = String(num.abstractNumId?.['@_val'] || '')
      if (numId && anId && abstractMap.has(anId)) {
        result.set(numId, abstractMap.get(anId)!)
      }
    }
  } catch { }

  return result
}

function getTagName(node: OrderedNode): string | null {
  for (const k of Object.keys(node)) {
    if (k !== ':@' && k !== '#text') return k
  }
  return null
}

function findChild(children: OrderedNode[], tag: string): OrderedNode | null {
  for (const c of children) {
    if (tag in c) return c
  }
  return null
}

function orderedToPlainObject(node: OrderedNode | undefined): any {
  if (!node || typeof node !== 'object') return undefined
  const tag = getTagName(node)
  if (!tag) return node['#text'] !== undefined ? { '#text': node['#text'] } : undefined

  const out: Record<string, any> = {}
  if (node[':@']) Object.assign(out, node[':@'])

  const children: OrderedNode[] = Array.isArray(node[tag]) ? node[tag] : []
  for (const child of children) {
    if ('#text' in child) {
      out['#text'] = (out['#text'] ?? '') + String(child['#text'])
      continue
    }
    const cTag = getTagName(child)
    if (!cTag) continue
    const val = orderedToPlainObject(child)
    if (cTag in out) {
      if (Array.isArray(out[cTag])) out[cTag].push(val)
      else out[cTag] = [out[cTag], val]
    } else {
      out[cTag] = val
    }
  }
  return out
}

function findOrderedByTag(nodes: OrderedNode[], tag: string): OrderedNode | null {
  for (const n of nodes) {
    if (tag in n) return n
    const key = getTagName(n)
    if (key && Array.isArray(n[key])) {
      const hit = findOrderedByTag(n[key], tag)
      if (hit) return hit
    }
  }
  return null
}

function toRoman(n: number): string {
  const vals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1]
  const syms = ['M', 'CM', 'D', 'CD', 'C', 'XC', 'L', 'XL', 'X', 'IX', 'V', 'IV', 'I']
  let res = ''
  let rem = Math.max(1, n)
  for (let i = 0; i < vals.length; i++) {
    while (rem >= vals[i]) {
      res += syms[i]
      rem -= vals[i]
    }
  }
  return res
}

function formatListMarker(format: string, count: number): string {
  if (format === 'decimal') return `${count}. `
  if (format === 'lowerLetter') return `${String.fromCharCode(97 + ((count - 1) % 26))}. `
  if (format === 'upperLetter') return `${String.fromCharCode(65 + ((count - 1) % 26))}. `
  if (format === 'lowerRoman') return `${toRoman(count).toLowerCase()}. `
  if (format === 'upperRoman') return `${toRoman(count)}. `
  return '• '
}

export class DocxHtmlConverter {
  private filePath: string
  private zip: JavaObject | null
  private theme: { bg: string; fg: string; alt: string }
  private mediaDir: string | null
  private themeColors: Map<string, string>
  private styles: DocxStyles
  private rels: Map<string, { target: string; type: string }>
  private numbering: Map<string, Map<number, NumberingLevel>>
  private listCounters = new Map<string, number>()

  constructor(
    filePath: string,
    theme: { bg: string; fg: string; alt: string } = { bg: '#ffffff', fg: '#000000', alt: '#eeeeee' },
    mediaDir: string | null = null
  ) {
    this.filePath = filePath
    this.theme = theme
    this.mediaDir = mediaDir
    this.zip = openZipFile(filePath)
    const src = this.zip || filePath
    this.themeColors = parseThemeColorScheme(readZipEntryText(src, 'word/theme/theme1.xml'))
    this.styles = parseStylesXml(readZipEntryText(src, 'word/styles.xml'), this.themeColors)
    this.rels = parseRelationships(readZipEntryText(src, 'word/_rels/document.xml.rels'))
    this.numbering = parseNumberingXml(readZipEntryText(src, 'word/numbering.xml'))
  }

  public convert(): string {
    try {
      const src = this.zip || this.filePath
      const documentXml = readZipEntryText(src, 'word/document.xml')
      if (!documentXml) throw new Error(t('office.docxNotFound'))

      const docNodes = orderedParser.parse(documentXml) as OrderedNode[]
      const docEl = findChild(docNodes, 'document')
      const bodyEl = docEl ? findChild(docEl.document || [], 'body') : null
      if (!bodyEl || !Array.isArray(bodyEl.body)) {
        return `<div class="docx-empty">${t('office.emptyDoc')}</div>`
      }

      const bodyHtml = this.parseOrderedBlocks(bodyEl.body)
      const footerHtml = this.renderFooters(src)
      return footerHtml ? `${bodyHtml}\n${footerHtml}` : bodyHtml
    } finally {
      closeZipFile(this.zip)
      this.zip = null
    }
  }

  private renderFooters(src: string | JavaObject): string {
    const parts: string[] = []
    for (const rel of this.rels.values()) {
      if (!rel.type.toLowerCase().includes('footer')) continue
      let target = rel.target.replace(/^\//, '')
      if (!target.startsWith('word/')) target = `word/${target}`
      const ftrXml = readZipEntryText(src, target)
      if (!ftrXml) continue
      const ftrNodes = orderedParser.parse(ftrXml) as OrderedNode[]
      const ftrEl = findChild(ftrNodes, 'ftr')
      if (!ftrEl || !Array.isArray(ftrEl.ftr)) continue
      const rendered = this.parseOrderedBlocks(ftrEl.ftr).replace(/<p class="docx-p docx-empty-p"><\/p>/g, '').trim()
      if (rendered) parts.push(rendered)
    }
    return parts.length > 0 ? `<footer class="docx-footer">${parts.join('\n')}</footer>` : ''
  }

  private parseOrderedBlocks(nodes: OrderedNode[]): string {
    const chunks: string[] = []
    for (const node of nodes) {
      const tag = getTagName(node)
      if (!tag) continue
      const children: OrderedNode[] = Array.isArray(node[tag]) ? node[tag] : []
      if (tag === 'p') {
        chunks.push(this.renderParagraph(children))
      } else if (tag === 'tbl') {
        chunks.push(this.renderTable(children))
      } else if (tag === 'sdt') {
        const sdtContent = findChild(children, 'sdtContent')
        if (sdtContent && Array.isArray(sdtContent.sdtContent)) {
          chunks.push(this.parseOrderedBlocks(sdtContent.sdtContent))
        }
      }
    }
    return chunks.join('\n')
  }

  private renderParagraph(children: OrderedNode[]): string {
    const pPrNode = findChild(children, 'pPr')
    const pPr = pPrNode ? orderedToPlainObject(pPrNode) || {} : {}
    const resolved = resolveParaStyle(pPr.pStyle?.['@_val'], this.styles)
    const effectivePara: ParaStyle = { ...resolved.para, ...parseParaProperties(pPr, this.themeColors) }
    const baseRunStyle: RunStyle = { ...resolved.run, ...effectivePara.runStyle }

    const numPr = pPr.numPr
    let listPrefix = ''
    let extraIndentPt = 0
    if (numPr) {
      const numId = String(numPr.numId?.['@_val'] || '')
      const ilvl = parseInt(String(numPr.ilvl?.['@_val'] ?? '0'), 10) || 0
      const lvlDef = this.numbering.get(numId)?.get(ilvl)
      const fmt = lvlDef?.format || 'bullet'

      if (ilvl > 0 && effectivePara.leftIndentPt === undefined) {
        extraIndentPt = ilvl * 16
      }

      if (fmt === 'bullet') {
        listPrefix = `<span class="docx-bullet">• </span>`
      } else {
        const counterKey = `${numId}:${ilvl}`
        const count = (this.listCounters.get(counterKey) || 0) + 1
        this.listCounters.set(counterKey, count)
        for (const k of this.listCounters.keys()) {
          if (k.startsWith(`${numId}:`)) {
            const subLvl = parseInt(k.split(':')[1], 10)
            if (subLvl > ilvl) this.listCounters.delete(k)
          }
        }
        listPrefix = `<span class="docx-num">${escapeHtml(formatListMarker(fmt, count))}</span>`
      }
    }

    const runsHtml = this.renderInlineChildren(children, baseRunStyle)
    if (!runsHtml.trim() && !listPrefix) {
      return '<p class="docx-p docx-empty-p"></p>'
    }

    const cssStyles: string[] = []
    if (effectivePara.align) cssStyles.push(`text-align: ${effectivePara.align}`)
    if (effectivePara.firstLineIndentPt !== undefined && effectivePara.firstLineIndentPt > 0) {
      cssStyles.push(`text-indent: ${effectivePara.firstLineIndentPt}pt`)
    }
    const leftIndent = (effectivePara.leftIndentPt ?? 0) + extraIndentPt
    if (leftIndent > 0) cssStyles.push(`margin-left: ${leftIndent}pt`)
    if (effectivePara.rightIndentPt !== undefined && effectivePara.rightIndentPt > 0) {
      cssStyles.push(`margin-right: ${effectivePara.rightIndentPt}pt`)
    }
    if (effectivePara.spaceBeforePt !== undefined && effectivePara.spaceBeforePt > 0) {
      cssStyles.push(`margin-top: ${effectivePara.spaceBeforePt}pt`)
    }
    if (effectivePara.spaceAfterPt !== undefined && effectivePara.spaceAfterPt > 0) {
      cssStyles.push(`margin-bottom: ${effectivePara.spaceAfterPt}pt`)
    }
    if (effectivePara.lineHeightRatio !== undefined) {
      cssStyles.push(`line-height: ${effectivePara.lineHeightRatio}`)
    }

    const styleAttr = cssStyles.length > 0 ? ` style="${cssStyles.join('; ')}"` : ''
    const tag = effectivePara.tag || 'p'
    return `<${tag} class="docx-p"${styleAttr}>${listPrefix}${runsHtml}</${tag}>`
  }

  private renderInlineChildren(children: OrderedNode[], baseRunStyle: RunStyle, inLink = false): string {
    const parts: string[] = []
    for (const child of children) {
      const tag = getTagName(child)
      if (!tag || tag === 'pPr') continue
      const sub: OrderedNode[] = Array.isArray(child[tag]) ? child[tag] : []

      if (tag === 'r') {
        parts.push(this.renderSingleRun(sub, baseRunStyle, inLink))
      } else if (tag === 'hyperlink') {
        const rId = child[':@']?.['@_id']
        const rel = rId ? this.rels.get(rId) : null
        const url = rel ? sanitizeSafeUrl(rel.target) : '#'
        const inner = this.renderInlineChildren(sub, baseRunStyle, url !== '#' || inLink)
        if (url === '#') parts.push(inner)
        else parts.push(`<a href="${url}" class="docx-link" target="_blank">${inner}</a>`)
      } else if (tag === 'drawing' || tag === 'pict') {
        parts.push(this.renderDrawing(sub))
      } else if (tag === 'ins' || tag === 'smartTag' || tag === 'sdt' || tag === 'sdtContent') {
        parts.push(this.renderInlineChildren(sub, baseRunStyle, inLink))
      }
    }
    return parts.join('')
  }

  private renderSingleRun(children: OrderedNode[], baseRunStyle: RunStyle, inLink = false): string {
    const rPrNode = findChild(children, 'rPr')
    const rPr = rPrNode ? orderedToPlainObject(rPrNode) : undefined
    const effective: RunStyle = { ...baseRunStyle, ...parseRunProperties(rPr, this.themeColors) }
    const pieces: string[] = []

    for (const child of children) {
      const tag = getTagName(child)
      if (!tag || tag === 'rPr') continue
      const sub: OrderedNode[] = Array.isArray(child[tag]) ? child[tag] : []

      if (tag === 't') {
        for (const tNode of sub) {
          if ('#text' in tNode) {
            const raw = String(tNode['#text'])
            pieces.push(inLink ? escapeHtml(raw) : linkifyText(raw, 'docx-link', true))
          }
        }
      } else if (tag === 'tab') {
        pieces.push('<span class="docx-tab">&emsp;</span>')
      } else if (tag === 'br' || tag === 'cr') {
        pieces.push('<br>')
      } else if (tag === 'drawing' || tag === 'pict') {
        pieces.push(this.renderDrawing(sub))
      }
    }

    let text = pieces.join('')
    if (!text) return ''

    if (effective.bold) text = `<strong>${text}</strong>`
    if (effective.italic) text = `<em>${text}</em>`
    if (effective.underline) text = `<u>${text}</u>`
    if (effective.strike) text = `<s>${text}</s>`
    if (effective.subscript) text = `<sub>${text}</sub>`
    if (effective.superscript) text = `<sup>${text}</sup>`

    const cssStyles: string[] = []
    if (effective.fontSizePt !== undefined) cssStyles.push(`font-size: ${effective.fontSizePt}pt`)
    if (effective.fontFamily) cssStyles.push(`font-family: '${effective.fontFamily}', serif`)

    const adaptedColor = adaptColorForTheme(effective.color, this.theme.bg)
    if (adaptedColor) cssStyles.push(`color: ${adaptedColor}`)
    if (effective.highlight) cssStyles.push(`background-color: ${effective.highlight}`)

    return cssStyles.length > 0 ? `<span style="${cssStyles.join('; ')}">${text}</span>` : text
  }

  private renderDrawing(nodes: OrderedNode[]): string {
    try {
      const blip = findOrderedByTag(nodes, 'blip')
      const embedId = blip?.[':@']?.['@_embed'] || blip?.[':@']?.['@_link']
      if (!embedId) return ''

      const rel = this.rels.get(embedId)
      if (!rel?.target) return ''

      let targetPath = rel.target.replace(/^\//, '')
      if (!targetPath.startsWith('word/')) targetPath = `word/${targetPath}`

      const mediaUrl = extractZipMediaToUrl(this.zip || this.filePath, targetPath, this.mediaDir)
      if (!mediaUrl) return ''

      const extent = findOrderedByTag(nodes, 'extent')
      let sizeStyles = 'max-width: 100%; height: auto;'
      if (extent?.[':@']) {
        const widthPt = parseEmuToPt(extent[':@']['@_cx'])
        if (widthPt && widthPt > 10) {
          sizeStyles = `max-width: 100%; width: ${Math.min(widthPt, 600)}pt; height: auto;`
        }
      }

      return `<img src="${escapeHtml(mediaUrl)}" style="${sizeStyles} display: inline-block; vertical-align: middle; margin: 4px 0;" alt="" />`
    } catch {
      return ''
    }
  }

  private renderTable(children: OrderedNode[]): string {
    const rowsHtml: string[] = []
    for (const child of children) {
      if (!('tr' in child)) continue
      const trChildren: OrderedNode[] = Array.isArray(child.tr) ? child.tr : []
      const cellsHtml: string[] = []

      for (const tcNode of trChildren) {
        if (!('tc' in tcNode)) continue
        const tcChildren: OrderedNode[] = Array.isArray(tcNode.tc) ? tcNode.tc : []
        const tcPrNode = findChild(tcChildren, 'tcPr')
        const tcPr = tcPrNode ? orderedToPlainObject(tcPrNode) || {} : {}

        const vMerge = tcPr.vMerge
        if (vMerge && (!vMerge['@_val'] || vMerge['@_val'] === 'continue')) continue

        const cellAttrs: string[] = []
        const cellStyles: string[] = ['padding: 6px 10px', 'border: 1px solid currentColor']
        if (tcPr.gridSpan?.['@_val']) cellAttrs.push(`colspan="${tcPr.gridSpan['@_val']}"`)

        const color = normalizeColor(tcPr.shd?.['@_fill'])
        if (color) cellStyles.push(`background-color: ${color}`)
        if (tcPr.vAlign?.['@_val']) cellStyles.push(`vertical-align: ${tcPr.vAlign['@_val']}`)

        const styleStr = cellStyles.length > 0 ? ` style="${cellStyles.join('; ')}"` : ''
        const attrStr = cellAttrs.length > 0 ? ' ' + cellAttrs.join(' ') : ''
        cellsHtml.push(`<td${attrStr}${styleStr}>${this.parseOrderedBlocks(tcChildren)}</td>`)
      }

      if (cellsHtml.length > 0) rowsHtml.push(`<tr>\n${cellsHtml.join('\n')}\n</tr>`)
    }

    return `<div class="docx-table-wrap"><table class="docx-table" style="border-collapse: collapse; width: 100%; margin: 12px 0;">\n<tbody>\n${rowsHtml.join('\n')}\n</tbody>\n</table></div>`
  }
}

export function buildDocxHtml(
  filePath: string,
  theme: { bg: string; fg: string; alt: string },
  mediaDir: string | null = null
): string {
  const bodyContent = new DocxHtmlConverter(filePath, theme, mediaDir).convert()
  const extraCss = `
.docx-p { margin: 0 0 4pt 0; }
.docx-empty-p { min-height: 14pt; }
h1 { font-size: 18pt; }
h2 { font-size: 16pt; }
h3 { font-size: 15pt; }
a.docx-link { color: #4da3ff; text-decoration: underline; }
.docx-tab { display: inline-block; min-width: 2em; }
.docx-num, .docx-bullet { font-weight: bold; display: inline-block; min-width: 1.5em; }
.docx-table-wrap { overflow-x: auto; margin: 8pt 0; }
table.docx-table { border-collapse: collapse; width: 100%; }
table.docx-table td, table.docx-table th { border: 1px solid ${theme.alt}; padding: 6px 10px; }
.docx-footer { margin-top: 24pt; padding-top: 8pt; border-top: 1px solid ${theme.alt}; opacity: 0.7; font-size: 10pt; }
`

  return renderOfficeHtmlShell({
    bodyHtml: bodyContent,
    theme,
    containerClass: 'docx-container',
    extraCss,
  })
}

export async function parseDocxDocument(filePath: string): Promise<PaginatedDoc> {
  const html = new DocxHtmlConverter(filePath).convert()
  const plainText = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || t('office.emptyDoc')
  return {
    pages: [plainText],
    font: 0,
    wrap: true,
  }
}
