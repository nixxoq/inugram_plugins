import type { DocumentFormat } from '../../types.js'
import type { ArchiveTree } from '../../archive/tree.js'
import type { ZipEntryInfo } from '../../archive/zip/helper.js'
import { t } from '../../i18n/index.js'
import { registerClick } from './viewerListeners.js'
import {
  THEMES,
  getFormatLabel,
  getWebLabel,
  getArchiveLabel,
  toColorInt,
  formatFileSize,
} from './viewerThemes.js'
import { dp, createRoundedDrawable } from './viewerUiUtils.js'

export interface ChromeContext {
  activity: JavaObject
  density: number
  themeIndex: number
  registeredListeners: number[]
  runOnUiThread: (action: () => void) => void
}

export function createChromeButton(
  ctx: ChromeContext,
  text: string,
  sizeSp: number,
  onClick: () => void,
  wDp = 48,
  hDp = 48
): JavaObject {
  const TextViewCls = inu.jvm.cls('android.widget.TextView')
  const LinearLayoutLayoutParamsCls = inu.jvm.cls('android.widget.LinearLayout$LayoutParams')
  const GravityCls = inu.jvm.cls('android.view.Gravity')

  const tv = new TextViewCls(ctx.activity)
  tv.call('setText', text)
  tv.call('setTextSize', sizeSp)
  tv.call('setTextColor', toColorInt(0xffffffff))
  tv.call('setGravity', GravityCls.getStaticField('CENTER'))
  tv.call('setBackground', createRoundedDrawable(THEMES[ctx.themeIndex].btn, hDp / 2, ctx.density))
  tv.call('setLayoutParams', new LinearLayoutLayoutParamsCls(dp(wDp, ctx.density), dp(hDp, ctx.density)))
  tv.call('setClickable', true)
  tv.call('setFocusable', true)

  ctx.registeredListeners.push(
    registerClick(tv, () => {
      ctx.runOnUiThread(() => {
        try { onClick() } catch (err) { console.error('[DocViewer] button onClick error:', err) }
      })
    })
  )
  return tv
}

export function buildTopBarView(
  ctx: ChromeContext,
  root: JavaObject,
  statusBarHeight: number,
  fileName: string,
  onClose: () => void,
  onMenu: () => void
): { topBar: JavaObject; subTitleView: JavaObject; closeBtn: JavaObject } {
  const LinearLayoutCls = inu.jvm.cls('android.widget.LinearLayout')
  const LinearLayoutLayoutParamsCls = inu.jvm.cls('android.widget.LinearLayout$LayoutParams')
  const FrameLayoutLayoutParamsCls = inu.jvm.cls('android.widget.FrameLayout$LayoutParams')
  const TextViewCls = inu.jvm.cls('android.widget.TextView')
  const GravityCls = inu.jvm.cls('android.view.Gravity')
  const TruncateAtCls = inu.jvm.cls('android.text.TextUtils$TruncateAt')
  const TypefaceCls = inu.jvm.cls('android.graphics.Typeface')

  const bar = new LinearLayoutCls(ctx.activity)
  bar.call('setOrientation', 0)
  bar.call('setGravity', GravityCls.getStaticField('CENTER_VERTICAL'))
  bar.call('setBackground', createRoundedDrawable(THEMES[ctx.themeIndex].bar, 28, ctx.density))
  bar.call('setPadding', dp(6, ctx.density), dp(6, ctx.density), dp(6, ctx.density), dp(6, ctx.density))
  bar.call('setClickable', true)

  const closeBtn = createChromeButton(ctx, '✕', 18, onClose)
  bar.call('addView', closeBtn)

  const titles = new LinearLayoutCls(ctx.activity)
  titles.call('setOrientation', 1)

  const nameTv = new TextViewCls(ctx.activity)
  nameTv.call('setText', fileName)
  nameTv.call('setTextColor', toColorInt(0xffffffff))
  nameTv.call('setTextSize', 16.0)
  nameTv.call('setTypeface', TypefaceCls.getStaticField('DEFAULT_BOLD'))
  nameTv.call('setSingleLine', true)
  nameTv.call('setEllipsize', TruncateAtCls.getStaticField('END'))

  const subTv = new TextViewCls(ctx.activity)
  subTv.call('setTextColor', toColorInt(THEMES[ctx.themeIndex].sub))
  subTv.call('setTextSize', 12.5)
  subTv.call('setSingleLine', true)

  titles.call('addView', nameTv)
  titles.call('addView', subTv)

  const tlp = new LinearLayoutLayoutParamsCls(0, -2, 1.0)
  tlp.call('setMargins', dp(12, ctx.density), 0, dp(8, ctx.density), 0)
  bar.call('addView', titles, tlp)

  bar.call('addView', createChromeButton(ctx, '•••', 13, onMenu))

  const blp = new FrameLayoutLayoutParamsCls(-1, -2, GravityCls.getStaticField('TOP'))
  blp.call('setMargins', dp(12, ctx.density), statusBarHeight + dp(8, ctx.density), dp(12, ctx.density), 0)
  root.call('addView', bar, blp)

  return { topBar: bar, subTitleView: subTv, closeBtn }
}

export function buildBottomPagerView(
  ctx: ChromeContext,
  root: JavaObject,
  navBarHeight: number,
  onPrev: () => void,
  onJump: () => void,
  onNext: () => void
): { bottomBox: JavaObject; prevButton: JavaObject; counterView: JavaObject; nextButton: JavaObject } {
  const LinearLayoutCls = inu.jvm.cls('android.widget.LinearLayout')
  const FrameLayoutLayoutParamsCls = inu.jvm.cls('android.widget.FrameLayout$LayoutParams')
  const TextViewCls = inu.jvm.cls('android.widget.TextView')
  const GravityCls = inu.jvm.cls('android.view.Gravity')
  const TypefaceCls = inu.jvm.cls('android.graphics.Typeface')

  const box = new LinearLayoutCls(ctx.activity)
  box.call('setOrientation', 0)
  box.call('setGravity', GravityCls.getStaticField('CENTER'))
  box.call('setBackground', createRoundedDrawable(THEMES[ctx.themeIndex].bar, 28, ctx.density))
  box.call('setPadding', dp(8, ctx.density), dp(6, ctx.density), dp(8, ctx.density), dp(6, ctx.density))
  box.call('setClickable', true)

  const prevButton = createChromeButton(ctx, '‹', 22, onPrev)
  box.call('addView', prevButton)

  const counter = new TextViewCls(ctx.activity)
  counter.call('setText', '—')
  counter.call('setTextColor', toColorInt(THEMES[ctx.themeIndex].sub))
  counter.call('setTextSize', 14.0)
  counter.call('setTypeface', TypefaceCls.getStaticField('DEFAULT_BOLD'))
  counter.call('setGravity', GravityCls.getStaticField('CENTER'))
  counter.call('setPadding', dp(16, ctx.density), 0, dp(16, ctx.density), 0)
  counter.call('setClickable', true)
  counter.call('setFocusable', true)
  ctx.registeredListeners.push(registerClick(counter, onJump))
  box.call('addView', counter)

  const nextButton = createChromeButton(ctx, '›', 22, onNext)
  box.call('addView', nextButton)

  const blp = new FrameLayoutLayoutParamsCls(
    -2,
    -2,
    GravityCls.getStaticField('BOTTOM') | GravityCls.getStaticField('CENTER_HORIZONTAL')
  )
  blp.call('setMargins', dp(16, ctx.density), 0, dp(16, ctx.density), navBarHeight + dp(12, ctx.density))
  root.call('addView', box, blp)

  return { bottomBox: box, prevButton, counterView: counter, nextButton }
}

export interface SubtitleState {
  format: DocumentFormat
  fileExtension: string
  fileSize: number
  isPdf: boolean
  isComic: boolean
  isImage: boolean
  isWeb: boolean
  isArchive: boolean
  rotDeg: number
  rawWidth: number
  rawHeight: number
  pdfPageCount: number
  comicTotalPages: number
  comicEntry?: ZipEntryInfo
  archiveTree?: ArchiveTree | null
  textPageCount: number
}

export function computeViewerSubtitle(state: SubtitleState): string {
  if (state.isPdf) {
    const parts = ['PDF']
    if (state.pdfPageCount > 1) parts.push(`${t('viewer.pages')}: ${state.pdfPageCount}`)
    if (state.rotDeg !== 0) parts.push(`+${state.rotDeg}°`)
    parts.push(formatFileSize(state.fileSize))
    return parts.join(' · ')
  }

  if (state.isComic) {
    const parts = ['CBZ']
    if (state.comicTotalPages > 1) parts.push(`${t('viewer.pages')}: ${state.comicTotalPages}`)
    if (state.comicEntry) parts.push(state.comicEntry.name || state.comicEntry.rawPath)
    if (state.rotDeg !== 0) parts.push(`+${state.rotDeg}°`)
    parts.push(formatFileSize(state.fileSize))
    return parts.join(' · ')
  }

  if (state.isImage) {
    const parts: string[] = []
    if (state.rawWidth > 0 && state.rawHeight > 0) {
      const rot90 = (state.rotDeg % 180) !== 0
      parts.push(`${rot90 ? state.rawHeight : state.rawWidth} × ${rot90 ? state.rawWidth : state.rawHeight}`)
    } else {
      parts.push(getFormatLabel('image'))
    }
    if (state.rotDeg !== 0) parts.push(`+${state.rotDeg}°`)
    parts.push(formatFileSize(state.fileSize))
    return parts.join(' · ')
  }

  if (state.isWeb) {
    const label = state.format === 'web'
      ? getWebLabel(state.fileExtension)
      : (getFormatLabel(state.format) || state.fileExtension.toUpperCase() || 'DOC')
    return [label, formatFileSize(state.fileSize)].join(' · ')
  }

  if (state.isArchive) {
    if (state.archiveTree) {
      const parts = [
        getArchiveLabel(state.fileExtension),
        `${state.archiveTree.totalFilesCount} ${t('archive.totalFiles').toLowerCase()}`,
        formatFileSize(state.archiveTree.totalUncompressedSize),
      ]
      if (state.archiveTree.detectedEncoding) parts.push(state.archiveTree.detectedEncoding)
      return parts.join(' · ')
    }
    return `${getArchiveLabel(state.fileExtension)} · ${formatFileSize(state.fileSize)}`
  }

  const parts = [getFormatLabel(state.format)]
  if (state.textPageCount > 1) parts.push(`${t('viewer.pages')}: ${state.textPageCount}`)
  parts.push(formatFileSize(state.fileSize))
  return parts.join(' · ')
}
