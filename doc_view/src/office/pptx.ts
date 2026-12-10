import { createXmlParser, asArray, extractXmlText } from '../utils/xml.js'
import type { PaginatedDoc } from '../types.js'
import { naturalSort } from '../utils/tableFormatter.js'
import { listZipEntries, openZipFile, closeZipFile, readZipEntryText } from '../archive/zip/helper.js'
import { escapeHtml, linkifyText, sanitizeSafeUrl } from '../utils/html.js'
import { applyColorTransforms, parseThemeColorScheme, relativeLuminance } from './colorUtils.js'
import { extractZipMediaToUrl } from './mediaCache.js'
import { t } from '../i18n/index.js'

const xmlParser = createXmlParser({ processEntities: false })
const orderedParser = createXmlParser({ preserveOrder: true, processEntities: false })

function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

type OrderedNode = Record<string, any>
type SlideRelMap = Map<string, { target: string; type: string; targetMode: string }>

interface PptxContext {
  zip: JavaObject | null
  filePath: string
  mediaDir: string | null
  slideW: number
  slideH: number
  cxEmu: number
  cyEmu: number
  schemeColors: Map<string, string>
  clrMap: Record<string, string>
  masterBg: string | null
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

function findChildren(children: OrderedNode[], tag: string): OrderedNode[] {
  return children.filter((c) => tag in c)
}

function orderedToPlain(node: OrderedNode | undefined): any {
  if (!node || typeof node !== 'object') return undefined
  const tag = getTagName(node)
  if (!tag) return node['#text'] !== undefined ? { '#text': node['#text'] } : undefined
  const out: Record<string, any> = {}
  if (node[':@']) Object.assign(out, node[':@'])
  for (const child of asArray<OrderedNode>(node[tag])) {
    if ('#text' in child) {
      out['#text'] = (out['#text'] ?? '') + String(child['#text'])
      continue
    }
    const cTag = getTagName(child)
    if (!cTag) continue
    const val = orderedToPlain(child)
    if (cTag in out) {
      if (Array.isArray(out[cTag])) out[cTag].push(val)
      else out[cTag] = [out[cTag], val]
    } else {
      out[cTag] = val
    }
  }
  return out
}

function resolveZipTarget(baseDir: string, target: string): string {
  const clean = target.replace(/\\/g, '/')
  if (clean.startsWith('/')) return clean.slice(1)
  const parts = (baseDir + clean).split('/')
  const resolved: string[] = []
  for (const p of parts) {
    if (p === '..') resolved.pop()
    else if (p && p !== '.') resolved.push(p)
  }
  return resolved.join('/')
}

function parseRels(xml: string | null): SlideRelMap {
  const map: SlideRelMap = new Map()
  if (!xml) return map
  try {
    const parsed = xmlParser.parse(xml)
    for (const r of asArray(parsed?.Relationships?.Relationship)) {
      const id = String(r?.['@_Id'] || '')
      const target = String(r?.['@_Target'] || '')
      if (id && target) {
        map.set(id, {
          target,
          type: String(r?.['@_Type'] || ''),
          targetMode: String(r?.['@_TargetMode'] || ''),
        })
      }
    }
  } catch { }
  return map
}

function findPptxSlideOrder(filePath: string, zip: JavaObject | null): { slides: string[]; cxEmu: number; cyEmu: number } {
  const { entries } = listZipEntries(filePath, 500)
  const entryNames = entries.map((e) => e.name)
  const src = zip || filePath

  let cxEmu = 12192000
  let cyEmu = 6858000

  const presXml = readZipEntryText(src, 'ppt/presentation.xml')
  const relsXml = readZipEntryText(src, 'ppt/_rels/presentation.xml.rels')

  if (presXml) {
    try {
      const pres = xmlParser.parse(presXml)
      const sldSz = pres?.presentation?.sldSz
      if (sldSz?.['@_cx'] && sldSz?.['@_cy']) {
        const cx = parseInt(String(sldSz['@_cx']), 10)
        const cy = parseInt(String(sldSz['@_cy']), 10)
        if (cx > 0 && cy > 0) {
          cxEmu = cx
          cyEmu = cy
        }
      }

      if (relsXml) {
        const rels = parseRels(relsXml)
        const order: string[] = []
        for (const s of asArray(pres?.presentation?.sldIdLst?.sldId)) {
          const rId = String(s?.['@_r:id'] || s?.['@_id'] || '')
          const rel = rels.get(rId)
          if (!rel) continue
          const target = resolveZipTarget('ppt/', rel.target)
          if (entryNames.includes(target)) order.push(target)
        }
        if (order.length > 0) return { slides: order, cxEmu, cyEmu }
      }
    } catch { }
  }

  return {
    slides: entryNames.filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n)).sort(naturalSort),
    cxEmu,
    cyEmu,
  }
}

function resolveColorNode(colorParent: any, schemeColors: Map<string, string>, clrMap: Record<string, string>): string | undefined {
  if (!colorParent || typeof colorParent !== 'object') return undefined

  let base: string | undefined
  let node: any = null

  if (colorParent.srgbClr) {
    node = colorParent.srgbClr
    const val = String(node['@_val'] || '').trim()
    if (/^[0-9a-fA-F]{6}$/.test(val)) base = `#${val}`
  } else if (colorParent.schemeClr) {
    node = colorParent.schemeClr
    const key = String(node['@_val'] || '')
    const mapped = clrMap[key] || key
    base = schemeColors.get(mapped) || schemeColors.get(key)
  } else if (colorParent.sysClr) {
    node = colorParent.sysClr
    const val = String(node['@_lastClr'] || '').trim()
    if (/^[0-9a-fA-F]{6}$/.test(val)) base = `#${val}`
  }

  if (!base || !node) return base

  const num = (v: unknown) => (v !== undefined ? parseFloat(String(v)) : undefined)
  const tint = num(node.tint?.['@_val'])
  const shade = num(node.shade?.['@_val'])
  const lumMod = num(node.lumMod?.['@_val'])
  const lumOff = num(node.lumOff?.['@_val'])

  if (tint !== undefined || shade !== undefined || lumMod !== undefined || lumOff !== undefined) {
    return applyColorTransforms(base, { tint, shade, lumMod, lumOff })
  }
  return base
}

function emuToCqw(emu: number, slideEmuW: number): string {
  return `${((emu / slideEmuW) * 100).toFixed(4)}cqw`
}

function ptToCqw(pt: number, slideW: number): string {
  return `${(((pt * 4) / 3 / slideW) * 100).toFixed(4)}cqw`
}

function resolveHref(rId: string | undefined, rels: SlideRelMap): string | null {
  if (!rId) return null
  const rel = rels.get(rId)
  if (!rel?.target) return null
  const safe = sanitizeSafeUrl(rel.target)
  return safe === '#' ? null : safe
}

function parseXfrm(spPr: any): { x: number; y: number; cx: number; cy: number; rot: number; flipH: boolean; flipV: boolean } | null {
  const xfrm = spPr?.xfrm
  if (!xfrm?.off || !xfrm?.ext) return null
  const x = parseFloat(String(xfrm.off['@_x'] ?? '0'))
  const y = parseFloat(String(xfrm.off['@_y'] ?? '0'))
  const cx = parseFloat(String(xfrm.ext['@_cx'] ?? '0'))
  const cy = parseFloat(String(xfrm.ext['@_cy'] ?? '0'))
  if (isNaN(x) || isNaN(y) || isNaN(cx) || isNaN(cy)) return null
  return {
    x,
    y,
    cx,
    cy,
    rot: xfrm['@_rot'] ? parseFloat(String(xfrm['@_rot'])) / 60000 : 0,
    flipH: xfrm['@_flipH'] === '1',
    flipV: xfrm['@_flipV'] === '1',
  }
}

function renderTextBody(txBodyNode: OrderedNode, ctx: PptxContext, rels: SlideRelMap, inLink = false): string {
  const children: OrderedNode[] = asArray(txBodyNode.txBody)
  const bodyPrNode = findChild(children, 'bodyPr')
  const bodyPr = bodyPrNode ? orderedToPlain(bodyPrNode) || {} : {}

  const anchor = bodyPr['@_anchor']
  const justify = anchor === 'ctr' ? 'center' : anchor === 'b' ? 'flex-end' : 'flex-start'

  const lIns = bodyPr['@_lIns'] !== undefined ? parseFloat(String(bodyPr['@_lIns'])) : 91440
  const rIns = bodyPr['@_rIns'] !== undefined ? parseFloat(String(bodyPr['@_rIns'])) : 91440
  const tIns = bodyPr['@_tIns'] !== undefined ? parseFloat(String(bodyPr['@_tIns'])) : 45720
  const bIns = bodyPr['@_bIns'] !== undefined ? parseFloat(String(bodyPr['@_bIns'])) : 45720

  const pNodes = findChildren(children, 'p')
  const parasHtml: string[] = []
  let autoNumCounter = 0

  for (const pNode of pNodes) {
    const pChildren: OrderedNode[] = asArray(pNode.p)
    const pPrNode = findChild(pChildren, 'pPr')
    const pPr = pPrNode ? orderedToPlain(pPrNode) || {} : {}

    const algn = pPr['@_algn']
    const textAlign = algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'just' ? 'justify' : 'left'
    const marL = pPr['@_marL'] ? parseFloat(String(pPr['@_marL'])) : 0
    const indent = pPr['@_indent'] ? parseFloat(String(pPr['@_indent'])) : 0
    const spcBef = pPr.spcBef?.spcPts?.['@_val'] ? parseFloat(String(pPr.spcBef.spcPts['@_val'])) / 100 : 0
    const spcAft = pPr.spcAft?.spcPts?.['@_val'] ? parseFloat(String(pPr.spcAft.spcPts['@_val'])) / 100 : 0
    const lnSpc = pPr.lnSpc?.spcPct?.['@_val'] ? parseFloat(String(pPr.lnSpc.spcPct['@_val'])) / 100000 : 1.15

    let bulletHtml = ''
    if (pPr.buChar?.['@_char']) {
      bulletHtml = `<span class="pptx-bu">${escapeHtml(String(pPr.buChar['@_char']))} </span>`
    } else if (pPr.buAutoNum) {
      autoNumCounter++
      bulletHtml = `<span class="pptx-bu">${autoNumCounter}. </span>`
    } else {
      autoNumCounter = 0
    }

    const runsHtml: string[] = []
    for (const child of pChildren) {
      const tag = getTagName(child)
      if (!tag || tag === 'pPr' || tag === 'endParaRPr') continue
      if (tag === 'br') {
        runsHtml.push('<br>')
        continue
      }
      if (tag === 'r' || tag === 'fld') {
        const rChildren: OrderedNode[] = asArray(child[tag])
        const rPrNode = findChild(rChildren, 'rPr')
        const rPr = rPrNode ? orderedToPlain(rPrNode) || {} : {}
        const tNode = findChild(rChildren, 't')
        const rawText = tNode
          ? decodeXmlEntities(asArray<OrderedNode>(tNode.t).map((n) => ('#text' in n ? String(n['#text']) : '')).join(''))
          : ''
        if (!rawText) continue

        const szPt = rPr['@_sz'] ? parseFloat(String(rPr['@_sz'])) / 100 : 18
        const bold = rPr['@_b'] === '1' || rPr['@_b'] === 'true'
        const italic = rPr['@_i'] === '1' || rPr['@_i'] === 'true'
        const underline = rPr['@_u'] && rPr['@_u'] !== 'none'
        const strike = rPr['@_strike'] && rPr['@_strike'] !== 'noStrike'
        const color = resolveColorNode(rPr.solidFill, ctx.schemeColors, ctx.clrMap) || '#272D29'
        const font = rPr.latin?.['@_typeface'] || rPr.ea?.['@_typeface'] || rPr.cs?.['@_typeface']

        const css: string[] = [`font-size:${ptToCqw(szPt, ctx.slideW)}`, `color:${color}`]
        if (bold) css.push('font-weight:700')
        if (italic) css.push('font-style:italic')
        if (underline) css.push('text-decoration:underline')
        if (strike) css.push('text-decoration:line-through')
        if (font) css.push(`font-family:'${escapeHtml(String(font))}',Calibri,Arial,sans-serif`)

        const href = !inLink ? resolveHref(rPr.hlinkClick?.['@_id'], rels) : null
        const inner = href
          ? `<a href="${href}" class="pptx-link">${escapeHtml(rawText)}</a>`
          : inLink
            ? escapeHtml(rawText)
            : linkifyText(rawText, 'pptx-link')
        runsHtml.push(`<span style="${css.join(';')}">${inner}</span>`)
      }
    }

    if (runsHtml.length === 0 && !bulletHtml) continue

    const pCss: string[] = [
      `text-align:${textAlign}`,
      `line-height:${lnSpc.toFixed(2)}`,
      'margin:0',
    ]
    if (marL > 0) pCss.push(`padding-left:${emuToCqw(marL, ctx.cxEmu)}`)
    if (indent !== 0) pCss.push(`text-indent:${emuToCqw(indent, ctx.cxEmu)}`)
    if (spcBef > 0) pCss.push(`margin-top:${ptToCqw(spcBef, ctx.slideW)}`)
    if (spcAft > 0) pCss.push(`margin-bottom:${ptToCqw(spcAft, ctx.slideW)}`)

    parasHtml.push(`<p style="${pCss.join(';')}">${bulletHtml}${runsHtml.join('')}</p>`)
  }

  if (parasHtml.length === 0) return ''

  const wrapCss = [
    'width:100%',
    'height:100%',
    'box-sizing:border-box',
    'display:flex',
    'flex-direction:column',
    `justify-content:${justify}`,
    `padding:${emuToCqw(tIns, ctx.cxEmu)} ${emuToCqw(rIns, ctx.cxEmu)} ${emuToCqw(bIns, ctx.cxEmu)} ${emuToCqw(lIns, ctx.cxEmu)}`,
    'overflow:visible',
  ].join(';')

  return `<div style="${wrapCss}">${parasHtml.join('')}</div>`
}

function boxStyle(x: number, y: number, cx: number, cy: number, rot: number, flipH: boolean, flipV: boolean, ctx: PptxContext): string[] {
  const css = [
    'position:absolute',
    `left:${((x / ctx.cxEmu) * 100).toFixed(4)}%`,
    `top:${((y / ctx.cyEmu) * 100).toFixed(4)}%`,
    `width:${((cx / ctx.cxEmu) * 100).toFixed(4)}%`,
    `height:${((cy / ctx.cyEmu) * 100).toFixed(4)}%`,
    'box-sizing:border-box',
  ]
  const transforms: string[] = []
  if (rot) transforms.push(`rotate(${rot.toFixed(2)}deg)`)
  if (flipH) transforms.push('scaleX(-1)')
  if (flipV) transforms.push('scaleY(-1)')
  if (transforms.length > 0) css.push(`transform:${transforms.join(' ')}`)
  return css
}

function renderShape(spNode: OrderedNode, ctx: PptxContext, rels: SlideRelMap, offsetScale?: { ox: number; oy: number; sx: number; sy: number }): string {
  const children: OrderedNode[] = asArray(spNode.sp)
  const spPrNode = findChild(children, 'spPr')
  const spPr = spPrNode ? orderedToPlain(spPrNode) || {} : {}
  const xfrm = parseXfrm(spPr)
  if (!xfrm) return ''

  const nvSpPr = orderedToPlain(findChild(children, 'nvSpPr') || undefined) || {}
  const isTextBox = nvSpPr.cNvSpPr?.['@_txBox'] === '1'
  const shapeHref = resolveHref(nvSpPr.cNvPr?.hlinkClick?.['@_id'], rels)

  const x = offsetScale ? offsetScale.ox + xfrm.x * offsetScale.sx : xfrm.x
  const y = offsetScale ? offsetScale.oy + xfrm.y * offsetScale.sy : xfrm.y
  const cx = offsetScale ? xfrm.cx * offsetScale.sx : xfrm.cx
  const cy = offsetScale ? xfrm.cy * offsetScale.sy : xfrm.cy

  const css = boxStyle(x, y, cx, cy, xfrm.rot, xfrm.flipH, xfrm.flipV, ctx)
  const prst = spPr.prstGeom?.['@_prst']
  if (prst === 'roundRect') css.push('border-radius:1.2cqw')
  else if (prst === 'ellipse') css.push('border-radius:50%')

  let bgColor: string | undefined
  if (spPr.solidFill) {
    bgColor = resolveColorNode(spPr.solidFill, ctx.schemeColors, ctx.clrMap)
  } else if (!spPr.noFill && !isTextBox) {
    const stylePlain = orderedToPlain(findChild(children, 'style') || undefined)
    const fillIdx = parseInt(String(stylePlain?.fillRef?.['@_idx'] || '0'), 10)
    if (fillIdx > 0) {
      bgColor = resolveColorNode(stylePlain.fillRef, ctx.schemeColors, ctx.clrMap)
    }
  }
  if (bgColor) css.push(`background-color:${bgColor}`)

  if (spPr.ln && !spPr.ln.noFill && spPr.ln.solidFill) {
    const lnColor = resolveColorNode(spPr.ln.solidFill, ctx.schemeColors, ctx.clrMap)
    const lnW = spPr.ln['@_w'] ? parseFloat(String(spPr.ln['@_w'])) : 12700
    if (lnColor) css.push(`border:${emuToCqw(lnW, ctx.cxEmu)} solid ${lnColor}`)
  }

  const txBodyNode = findChild(children, 'txBody')
  const inner = txBodyNode ? renderTextBody(txBodyNode, ctx, rels, Boolean(shapeHref)) : ''
  if (!bgColor && !inner && !spPr.ln?.solidFill) return ''

  const el = `<div style="${css.join(';')}">${inner}</div>`
  return shapeHref ? `<a href="${shapeHref}" class="pptx-shape-link">${el}</a>` : el
}

function renderPicture(picNode: OrderedNode, ctx: PptxContext, rels: SlideRelMap, offsetScale?: { ox: number; oy: number; sx: number; sy: number }): string {
  const children: OrderedNode[] = asArray(picNode.pic)
  const spPr = orderedToPlain(findChild(children, 'spPr') || undefined) || {}
  const xfrm = parseXfrm(spPr)
  if (!xfrm) return ''

  const nvPicPr = orderedToPlain(findChild(children, 'nvPicPr') || undefined) || {}
  const picHref = resolveHref(nvPicPr.cNvPr?.hlinkClick?.['@_id'], rels)

  const blipFill = orderedToPlain(findChild(children, 'blipFill') || undefined) || {}
  const rId = blipFill.blip?.['@_embed'] || blipFill.blip?.['@_link']
  const rel = rId ? rels.get(String(rId)) : null
  if (!rel?.target) return ''

  const mediaPath = resolveZipTarget('ppt/slides/', rel.target)
  const mediaUrl = extractZipMediaToUrl(ctx.zip || ctx.filePath, mediaPath, ctx.mediaDir, 1600)
  if (!mediaUrl) return ''

  const x = offsetScale ? offsetScale.ox + xfrm.x * offsetScale.sx : xfrm.x
  const y = offsetScale ? offsetScale.oy + xfrm.y * offsetScale.sy : xfrm.y
  const cx = offsetScale ? xfrm.cx * offsetScale.sx : xfrm.cx
  const cy = offsetScale ? xfrm.cy * offsetScale.sy : xfrm.cy

  const css = [...boxStyle(x, y, cx, cy, xfrm.rot, xfrm.flipH, xfrm.flipV, ctx), 'overflow:hidden']

  const srcRect = blipFill.srcRect || {}
  const l = (parseFloat(String(srcRect['@_l'] || '0')) || 0) / 100000
  const r = (parseFloat(String(srcRect['@_r'] || '0')) || 0) / 100000
  const tCrop = (parseFloat(String(srcRect['@_t'] || '0')) || 0) / 100000
  const bCrop = (parseFloat(String(srcRect['@_b'] || '0')) || 0) / 100000
  const vw = Math.max(0.05, 1 - l - r)
  const vh = Math.max(0.05, 1 - tCrop - bCrop)

  const imgCss = (l || r || tCrop || bCrop)
    ? `position:absolute;left:${((-l / vw) * 100).toFixed(3)}%;top:${((-tCrop / vh) * 100).toFixed(3)}%;width:${((1 / vw) * 100).toFixed(3)}%;height:${((1 / vh) * 100).toFixed(3)}%;object-fit:fill;display:block;`
    : 'width:100%;height:100%;object-fit:fill;display:block;'

  const box = `<div style="${css.join(';')}"><img src="${escapeHtml(mediaUrl)}" style="${imgCss}" alt="" /></div>`
  return picHref ? `<a href="${picHref}" class="pptx-shape-link">${box}</a>` : box
}

function renderGraphicFrame(gfNode: OrderedNode, ctx: PptxContext, rels: SlideRelMap): string {
  const children: OrderedNode[] = asArray(gfNode.graphicFrame)
  const xfrmPlain = orderedToPlain(findChild(children, 'xfrm') || undefined)
  const xfrm = xfrmPlain ? parseXfrm({ xfrm: xfrmPlain }) : null
  if (!xfrm) return ''

  const graphic = findChild(children, 'graphic')
  const graphicData = graphic ? findChild(asArray(graphic.graphic), 'graphicData') : null
  const tblNode = graphicData ? findChild(asArray(graphicData.graphicData), 'tbl') : null
  if (!tblNode) return ''

  const tblChildren = asArray<OrderedNode>(tblNode.tbl)
  const rowsHtml: string[] = []
  for (const trNode of findChildren(tblChildren, 'tr')) {
    const cellsHtml: string[] = []
    for (const tcNode of findChildren(asArray<OrderedNode>(trNode.tr), 'tc')) {
      const tcChildren = asArray<OrderedNode>(tcNode.tc)
      const tcPr = orderedToPlain(findChild(tcChildren, 'tcPr') || undefined) || {}
      const bg = resolveColorNode(tcPr.solidFill, ctx.schemeColors, ctx.clrMap)
      const cellCss = ['padding:0.4cqw 0.6cqw', 'border:1px solid rgba(0,0,0,0.2)', 'vertical-align:middle']
      if (bg) cellCss.push(`background-color:${bg}`)
      const txBody = findChild(tcChildren, 'txBody')
      const text = txBody ? renderTextBody(txBody, ctx, rels) : ''
      cellsHtml.push(`<td style="${cellCss.join(';')}">${text}</td>`)
    }
    if (cellsHtml.length > 0) rowsHtml.push(`<tr>${cellsHtml.join('')}</tr>`)
  }
  if (rowsHtml.length === 0) return ''

  const css = [...boxStyle(xfrm.x, xfrm.y, xfrm.cx, xfrm.cy, xfrm.rot, xfrm.flipH, xfrm.flipV, ctx), 'overflow:auto']
  return `<div style="${css.join(';')}"><table style="width:100%;height:100%;border-collapse:collapse;"><tbody>${rowsHtml.join('')}</tbody></table></div>`
}

function renderGroup(grpNode: OrderedNode, ctx: PptxContext, rels: SlideRelMap, parentScale?: { ox: number; oy: number; sx: number; sy: number }): string {
  const children: OrderedNode[] = asArray(grpNode.grpSp)
  const grpSpPr = orderedToPlain(findChild(children, 'grpSpPr') || undefined) || {}
  const xfrm = grpSpPr.xfrm
  let nextScale = parentScale

  if (xfrm?.off && xfrm?.ext && xfrm?.chOff && xfrm?.chExt) {
    const gx = parseFloat(String(xfrm.off['@_x'] ?? '0'))
    const gy = parseFloat(String(xfrm.off['@_y'] ?? '0'))
    const gcx = parseFloat(String(xfrm.ext['@_cx'] ?? '1')) || 1
    const gcy = parseFloat(String(xfrm.ext['@_cy'] ?? '1')) || 1
    const chx = parseFloat(String(xfrm.chOff['@_x'] ?? '0'))
    const chy = parseFloat(String(xfrm.chOff['@_y'] ?? '0'))
    const chcx = parseFloat(String(xfrm.chExt['@_cx'] ?? '1')) || 1
    const chcy = parseFloat(String(xfrm.chExt['@_cy'] ?? '1')) || 1

    const sx = (gcx / chcx) * (parentScale?.sx ?? 1)
    const sy = (gcy / chcy) * (parentScale?.sy ?? 1)
    const ox = (parentScale?.ox ?? 0) + (gx - chx * (gcx / chcx)) * (parentScale?.sx ?? 1)
    const oy = (parentScale?.oy ?? 0) + (gy - chy * (gcy / chcy)) * (parentScale?.sy ?? 1)
    nextScale = { ox, oy, sx, sy }
  }

  return renderSpTreeChildren(children, ctx, rels, nextScale)
}

function renderSpTreeChildren(children: OrderedNode[], ctx: PptxContext, rels: SlideRelMap, scale?: { ox: number; oy: number; sx: number; sy: number }): string {
  const out: string[] = []
  for (const child of children) {
    const tag = getTagName(child)
    if (!tag) continue
    if (tag === 'sp') out.push(renderShape(child, ctx, rels, scale))
    else if (tag === 'pic') out.push(renderPicture(child, ctx, rels, scale))
    else if (tag === 'grpSp') out.push(renderGroup(child, ctx, rels, scale))
    else if (tag === 'graphicFrame') out.push(renderGraphicFrame(child, ctx, rels))
  }
  return out.join('')
}

function resolveSlideBg(cSldChildren: OrderedNode[], ctx: PptxContext): string {
  const bgNode = findChild(cSldChildren, 'bg')
  if (bgNode) {
    const bgPlain = orderedToPlain(bgNode)
    const fill = bgPlain?.bgPr?.solidFill || bgPlain?.bgRef
    const color = resolveColorNode(fill, ctx.schemeColors, ctx.clrMap)
    if (color) return color
  }
  return ctx.masterBg || '#ffffff'
}

export function buildPptxHtml(
  filePath: string,
  theme: { bg: string; fg: string; alt: string },
  mediaDir: string | null = null
): string {
  const zip = openZipFile(filePath)
  const src = zip || filePath

  try {
    const { slides, cxEmu, cyEmu } = findPptxSlideOrder(filePath, zip)
    if (slides.length === 0) {
      return `<!doctype html><html><body style="background:${theme.bg};color:${theme.fg};padding:24px;font-family:sans-serif;">${escapeHtml(t('office.emptyPresentation'))}</body></html>`
    }

    const schemeColors = parseThemeColorScheme(readZipEntryText(src, 'ppt/theme/theme1.xml'))
    const clrMap: Record<string, string> = {}
    let masterBg: string | null = null

    const masterXml = readZipEntryText(src, 'ppt/slideMasters/slideMaster1.xml')
    if (masterXml) {
      try {
        const master = xmlParser.parse(masterXml)?.sldMaster
        if (master?.clrMap) {
          for (const [k, v] of Object.entries(master.clrMap)) {
            if (k.startsWith('@_') && typeof v === 'string') clrMap[k.slice(2)] = v
          }
        }
        const mBgFill = master?.cSld?.bg?.bgPr?.solidFill || master?.cSld?.bg?.bgRef
        masterBg = resolveColorNode(mBgFill, schemeColors, clrMap) || null
      } catch { }
    }

    const slideW = cxEmu / 9525
    const slideH = cyEmu / 9525
    const ctx: PptxContext = { zip, filePath, mediaDir, slideW, slideH, cxEmu, cyEmu, schemeColors, clrMap, masterBg }

    const slidesHtml: string[] = []
    for (let i = 0; i < slides.length; i++) {
      const slidePath = slides[i]
      const slideXml = readZipEntryText(src, slidePath)
      if (!slideXml) continue

      const relsPath = slidePath.replace(/\/([^/]+)$/, '/_rels/$1.rels')
      const rels = parseRels(readZipEntryText(src, relsPath))

      const rootNodes = orderedParser.parse(slideXml) as OrderedNode[]
      const sldNode = findChild(rootNodes, 'sld')
      const cSldNode = sldNode ? findChild(asArray(sldNode.sld), 'cSld') : null
      const cSldChildren = cSldNode ? asArray<OrderedNode>(cSldNode.cSld) : []
      const spTreeNode = findChild(cSldChildren, 'spTree')
      const spTreeChildren = spTreeNode ? asArray<OrderedNode>(spTreeNode.spTree) : []

      const bgColor = resolveSlideBg(cSldChildren, ctx)
      const isDarkSlide = relativeLuminance(bgColor) < 0.35
      const elementsHtml = renderSpTreeChildren(spTreeChildren, ctx, rels)
      const label = escapeHtml(t('office.slideLabel', { index: i + 1, total: slides.length }))

      slidesHtml.push(
        `<section class="pptx-slide-wrap">` +
        `<div class="pptx-slide-num">${label}</div>` +
        `<div class="pptx-slide"${isDarkSlide ? ' data-dark="1"' : ''} style="background-color:${bgColor};">${elementsHtml}</div>` +
        `</section>`
      )
    }

    if (slidesHtml.length === 0) {
      return `<!doctype html><html><body style="background:${theme.bg};color:${theme.fg};padding:24px;font-family:sans-serif;">${escapeHtml(t('office.emptyPresentation'))}</body></html>`
    }

    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, user-scalable=yes">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src https://docview.local data:; font-src data:; form-action 'none';">
  <style>
html, body {
  margin: 0; padding: 0;
  background-color: ${theme.bg};
  color: ${theme.fg};
  font-family: Calibri, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
.pptx-deck {
  max-width: 960px;
  margin: 0 auto;
  padding: 8px 10px 32px 10px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.pptx-slide-wrap {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.pptx-slide-num {
  font-size: 12px;
  opacity: 0.6;
  padding-left: 4px;
}
.pptx-slide {
  width: 100%;
  aspect-ratio: ${slideW} / ${slideH};
  container-type: inline-size;
  position: relative;
  overflow: hidden;
  border-radius: 8px;
  box-shadow: 0 3px 14px rgba(0, 0, 0, 0.28);
  color: #272D29;
}
.pptx-slide p { word-wrap: break-word; overflow-wrap: break-word; }
.pptx-bu { font-weight: 700; }
.pptx-link { color: #1A56DB; text-decoration: underline; }
.pptx-slide[data-dark="1"] .pptx-link { color: #7DD3FC; }
.pptx-shape-link { display: contents; text-decoration: none; color: inherit; }
  </style>
</head>
<body>
  <main class="pptx-deck">${slidesHtml.join('\n')}</main>
</body>
</html>`
  } finally {
    closeZipFile(zip)
  }
}

function parsePptxPara(p: any): string {
  const parts: string[] = []
  function walk(n: any): void {
    if (!n || typeof n !== 'object') return
    for (const [k, v] of Object.entries(n)) {
      if (k.startsWith('@_')) continue
      if (k === 't') {
        for (const item of asArray(v)) parts.push(extractXmlText(item))
      } else if (k === 'br') {
        parts.push('\n')
      } else if (Array.isArray(v)) {
        for (const child of v) walk(child)
      } else if (typeof v === 'object') {
        walk(v)
      }
    }
  }
  walk(p)
  return parts.join('').trim()
}

export async function parsePptxDocument(filePath: string): Promise<PaginatedDoc> {
  const zip = openZipFile(filePath)
  try {
    const { slides } = findPptxSlideOrder(filePath, zip)
    if (slides.length === 0) {
      return { pages: [t('office.emptyPresentation')], font: 0, wrap: true }
    }

    const pages: string[] = []
    const src = zip || filePath

    for (let i = 0; i < slides.length; i++) {
      const slideXml = readZipEntryText(src, slides[i])
      if (!slideXml) continue

      const parsed = xmlParser.parse(slideXml)
      const paras: string[] = []

      function findParas(node: any): void {
        if (!node || typeof node !== 'object') return
        for (const [k, v] of Object.entries(node)) {
          if (k.startsWith('@_')) continue
          if (k === 'p') {
            for (const item of asArray(v)) {
              const str = parsePptxPara(item)
              if (str) paras.push(str)
            }
          } else if (Array.isArray(v)) {
            for (const child of v) findParas(child)
          } else if (typeof v === 'object') {
            findParas(v)
          }
        }
      }

      findParas(parsed)
      const body = paras.length > 0 ? paras.join('\n\n') : t('office.noText')
      pages.push(`${t('office.slideHeader', { index: i + 1 })}\n\n${body}`)
    }

    return {
      pages: pages.length > 0 ? pages : [t('office.emptyPresentation')],
      font: 0,
      wrap: true,
    }
  } finally {
    closeZipFile(zip)
  }
}
