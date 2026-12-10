import { t } from '../../i18n/index.js'
import type { JsDecision } from '../../types.js'
import type { ArchiveFileItem, ArchiveTree } from '../../archive/tree.js'
import {
  registerClick,
  registerDismiss,
  cleanupAllListeners,
} from '../core/viewerListeners.js'
import {
  THEMES,
  getFontNames,
  formatFileSize,
  toColorInt,
} from '../core/viewerThemes.js'
import { dp, createRoundedDrawable, runOnUiThread } from '../core/viewerUiUtils.js'
import { SUPPORTED_ENCODINGS } from '../text/textReader.js'

export interface ActionDialogItem {
  label: string
  value?: string
  action: () => void
}

export interface FileInfoParams {
  fileName: string
  filePath: string
  formatLabel: string
  fileSize: number
  mimeType?: string
  pageCount?: number
}

function getThemeColors(themeIdx: number) {
  const isDark = themeIdx === 0
  const isLight = themeIdx === 1
  return {
    cardBgColor: isDark ? 0xff212129 : isLight ? 0xffffffff : 0xffebdcb9,
    titleColor: isDark ? 0xffffffff : isLight ? 0xff1a1a1a : 0xff3d3222,
    textColor: isDark ? 0xfff0f0f5 : isLight ? 0xff222226 : 0xff3d3222,
    valueColor: isDark ? 0x88e0e0e0 : isLight ? 0x881a1a1a : 0x883d3222,
    dividerColor: isDark ? 0x18ffffff : isLight ? 0x12000000 : 0x183d3222,
  }
}

function copyWithToast(text: string, message: string): void {
  try {
    inu.clipboard?.write(text)
    inu.ui?.toast(message)
  } catch { }
}

export function showActionListDialog(
  activity: JavaObject,
  title: string,
  items: ActionDialogItem[],
  options?: {
    themeIndex?: number
    density?: number
    message?: string
    onCancel?: () => void
    isClosed?: () => boolean
  }
): JavaObject | null {
  if (options?.isClosed?.() || !activity || Boolean(activity.call('isFinishing'))) return null

  let createdDialog: JavaObject | null = null

  runOnUiThread(activity, () => {
    if (options?.isClosed?.() || !activity || Boolean(activity.call('isFinishing'))) return

    try {
      const DialogCls = inu.jvm.cls('android.app.Dialog')
      const LinearLayoutCls = inu.jvm.cls('android.widget.LinearLayout')
      const LinearLayoutLayoutParamsCls = inu.jvm.cls('android.widget.LinearLayout$LayoutParams')
      const FrameLayoutCls = inu.jvm.cls('android.widget.FrameLayout')
      const FrameLayoutLayoutParamsCls = inu.jvm.cls('android.widget.FrameLayout$LayoutParams')
      const ScrollViewCls = inu.jvm.cls('android.widget.ScrollView')
      const TextViewCls = inu.jvm.cls('android.widget.TextView')
      const ViewCls = inu.jvm.cls('android.view.View')
      const GravityCls = inu.jvm.cls('android.view.Gravity')
      const TypefaceCls = inu.jvm.cls('android.graphics.Typeface')
      const ColorDrawableCls = inu.jvm.cls('android.graphics.drawable.ColorDrawable')

      const density = options?.density || 1.0
      const colors = getThemeColors(options?.themeIndex ?? 0)

      const dm = (activity.call('getResources') as JavaObject).call('getDisplayMetrics') as JavaObject
      const widthPixels = Number(dm.getField('widthPixels')) || 1080
      const heightPixels = Number(dm.getField('heightPixels')) || 1920

      const menuDialog = new DialogCls(activity, 0x01030006)
      menuDialog.call('setCanceledOnTouchOutside', true)

      const win = menuDialog.call('getWindow') as JavaObject
      win.call('setBackgroundDrawable', new ColorDrawableCls(0))
      try {
        win.call('setWindowAnimations', Number(inu.jvm.cls('android.R$style').getStaticField('Animation_Dialog')))
      } catch { }

      const card = new LinearLayoutCls(activity)
      card.call('setOrientation', 1)
      card.call('setBackground', createRoundedDrawable(colors.cardBgColor, 18, density))
      card.call('setClickable', true)

      let isDismissing = false
      let isActionTaken = false
      const dismissDialog = () => {
        if (isDismissing) return
        isDismissing = true
        try { menuDialog.call('dismiss') } catch { }
      }

      const localListeners: number[] = []

      if (title) {
        const titleRow = new LinearLayoutCls(activity)
        titleRow.call('setOrientation', 0)
        titleRow.call('setGravity', GravityCls.getStaticField('CENTER_VERTICAL'))

        const titleTv = new TextViewCls(activity)
        titleTv.call('setText', title)
        titleTv.call('setTextSize', 16.5)
        titleTv.call('setTextColor', toColorInt(colors.titleColor))
        titleTv.call('setTypeface', TypefaceCls.getStaticField('DEFAULT_BOLD'))
        titleTv.call('setPadding', dp(20, density), dp(16, density), dp(8, density), dp(14, density))
        titleRow.call('addView', titleTv, new LinearLayoutLayoutParamsCls(0, -2, 1.0))

        const closeBtn = new TextViewCls(activity)
        closeBtn.call('setText', '✕')
        closeBtn.call('setTextSize', 15.0)
        closeBtn.call('setTextColor', toColorInt(colors.valueColor))
        closeBtn.call('setGravity', GravityCls.getStaticField('CENTER'))
        closeBtn.call('setPadding', dp(16, density), dp(16, density), dp(20, density), dp(14, density))
        localListeners.push(registerClick(closeBtn, () => {
          isActionTaken = false
          dismissDialog()
        }))
        titleRow.call('addView', closeBtn)
        card.call('addView', titleRow)

        const titleDivider = new ViewCls(activity)
        titleDivider.call('setBackgroundColor', toColorInt(colors.dividerColor))
        card.call('addView', titleDivider, new LinearLayoutLayoutParamsCls(-1, Math.max(1, dp(1, density))))

        if (options?.message) {
          const msgTv = new TextViewCls(activity)
          msgTv.call('setText', options.message)
          msgTv.call('setTextSize', 13.5)
          msgTv.call('setTextColor', toColorInt(colors.textColor))
          msgTv.call('setPadding', dp(20, density), dp(12, density), dp(20, density), dp(12, density))
          card.call('addView', msgTv)

          const msgDivider = new ViewCls(activity)
          msgDivider.call('setBackgroundColor', toColorInt(colors.dividerColor))
          card.call('addView', msgDivider, new LinearLayoutLayoutParamsCls(-1, Math.max(1, dp(1, density))))
        }
      }

      const sv = new ScrollViewCls(activity)
      sv.call('setVerticalScrollBarEnabled', true)
      const listLayout = new LinearLayoutCls(activity)
      listLayout.call('setOrientation', 1)

      items.forEach((item, index) => {
        const row = new LinearLayoutCls(activity)
        row.call('setOrientation', 0)
        row.call('setGravity', GravityCls.getStaticField('CENTER_VERTICAL'))
        row.call('setPadding', dp(20, density), dp(13, density), dp(20, density), dp(13, density))
        row.call('setClickable', true)

        const labelTv = new TextViewCls(activity)
        labelTv.call('setText', item.label)
        labelTv.call('setTextSize', 15.0)
        labelTv.call('setTextColor', toColorInt(colors.textColor))
        row.call('addView', labelTv, new LinearLayoutLayoutParamsCls(0, -2, 1.0))

        if (item.value) {
          const valTv = new TextViewCls(activity)
          valTv.call('setText', item.value)
          valTv.call('setTextSize', 13.5)
          valTv.call('setTextColor', toColorInt(item.value === '✓' ? 0xff4caf50 : colors.valueColor))
          if (item.value === '✓') valTv.call('setTypeface', TypefaceCls.getStaticField('DEFAULT_BOLD'))
          valTv.call('setGravity', GravityCls.getStaticField('RIGHT') | GravityCls.getStaticField('CENTER_VERTICAL'))
          row.call('addView', valTv)
        }

        localListeners.push(registerClick(row, () => {
          isActionTaken = true
          try { item.action() } catch (err) { console.error('[DocViewer] Item action error:', err) }
          dismissDialog()
        }))

        listLayout.call('addView', row, new LinearLayoutLayoutParamsCls(-1, -2))

        if (index < items.length - 1) {
          const div = new ViewCls(activity)
          div.call('setBackgroundColor', toColorInt(colors.dividerColor))
          const divLp = new LinearLayoutLayoutParamsCls(-1, Math.max(1, dp(0.5, density)))
          divLp.call('setMargins', dp(20, density), 0, dp(20, density), 0)
          listLayout.call('addView', div, divLp)
        }
      })

      const totalListHeight = items.length * dp(46, density)
      const maxScrollHeight = Math.round(heightPixels * 0.58)
      sv.call('addView', listLayout, new LinearLayoutLayoutParamsCls(-1, -2))
      card.call('addView', sv, new LinearLayoutLayoutParamsCls(-1, totalListHeight > maxScrollHeight ? maxScrollHeight : -2))

      const container = new FrameLayoutCls(activity)
      localListeners.push(registerClick(container, () => {
        isActionTaken = false
        dismissDialog()
      }))

      const cardWidth = Math.min(widthPixels - dp(36, density), dp(340, density))
      container.call('addView', card, new FrameLayoutLayoutParamsCls(cardWidth, -2, GravityCls.getStaticField('CENTER')))

      menuDialog.call('setContentView', container)
      localListeners.push(registerDismiss(menuDialog, () => {
        if (!isActionTaken) options?.onCancel?.()
        cleanupAllListeners(localListeners)
      }))

      createdDialog = menuDialog
      menuDialog.call('show')
    } catch (err) {
      console.error('[DocViewer] showActionListDialog error:', err)
    }
  }, options?.isClosed)

  return createdDialog
}

export function showFontDialog(
  activity: JavaObject,
  currentFontIndex: number,
  density: number,
  themeIndex: number,
  onSelectFont: (index: number) => void
): void {
  const items: ActionDialogItem[] = getFontNames().map((name, idx) => ({
    label: name,
    value: idx === currentFontIndex ? '✓' : undefined,
    action: () => onSelectFont(idx),
  }))
  showActionListDialog(activity, t('viewer.font'), items, { themeIndex, density })
}

export function showThemeDialog(
  activity: JavaObject,
  currentThemeIndex: number,
  density: number,
  themeIndex: number,
  onSelectTheme: (index: number) => void
): void {
  const items: ActionDialogItem[] = THEMES.map((theme, idx) => ({
    label: theme.name,
    value: idx === currentThemeIndex ? '✓' : undefined,
    action: () => onSelectTheme(idx),
  }))
  showActionListDialog(activity, t('viewer.theme'), items, { themeIndex, density })
}

export function showEncodingDialog(
  activity: JavaObject,
  currentEncoding: string,
  density: number,
  themeIndex: number,
  onSelectEncoding: (charset: string) => void
): void {
  const items: ActionDialogItem[] = SUPPORTED_ENCODINGS.map((enc) => ({
    label: enc.charset === '' ? t('text.autoEncoding') : enc.label,
    value: (enc.charset || 'auto').toLowerCase() === (currentEncoding || 'auto').toLowerCase() ? '✓' : undefined,
    action: () => onSelectEncoding(enc.charset),
  }))
  showActionListDialog(activity, t('viewer.encoding'), items, { themeIndex, density })
}

export function showFileInfoDialog(
  activity: JavaObject,
  info: FileInfoParams,
  density: number,
  themeIndex: number
): void {
  const items: ActionDialogItem[] = [
    { label: t('viewer.fileName'), value: info.fileName, action: () => copyWithToast(info.fileName, t('viewer.filenameCopied')) },
    { label: t('viewer.format'), value: info.formatLabel, action: () => { } },
    { label: t('viewer.fileSize'), value: `${formatFileSize(info.fileSize)} (${info.fileSize.toLocaleString()} B)`, action: () => { } },
  ]

  if (info.pageCount && info.pageCount > 1) {
    items.push({ label: t('viewer.pages'), value: String(info.pageCount), action: () => { } })
  }
  if (info.mimeType) {
    items.push({ label: t('viewer.mimeType'), value: info.mimeType, action: () => { } })
  }
  items.push({ label: t('viewer.path'), value: info.filePath, action: () => copyWithToast(info.filePath, t('viewer.pathCopied')) })

  showActionListDialog(activity, t('viewer.fileProperties'), items, { themeIndex, density })
}

export function showActiveContentWarningDialog(
  activity: JavaObject,
  density: number,
  themeIndex: number,
  onDecision: (decision: JsDecision) => void
): void {
  const items: ActionDialogItem[] = [
    { label: t('security.openWithoutJs'), value: '✓', action: () => onDecision('open_without_js') },
    { label: t('security.enableJs'), action: () => onDecision('enable_js') },
    { label: t('security.cancel'), action: () => onDecision('cancel') },
  ]
  showActionListDialog(activity, t('security.jsDetectedTitle'), items, {
    themeIndex,
    density,
    message: t('security.jsDetectedMessage'),
    onCancel: () => onDecision('cancel'),
  })
}

export function showJumpToPageDialog(
  _activity: JavaObject,
  totalPages: number,
  currentPage: number,
  onPageSelected: (pageIndex: number) => void,
  options?: { isClosed?: () => boolean }
): void {
  inu.ui.prompt({
    title: t('viewer.goToPage'),
    hint: t('viewer.enterPageNumber', { total: totalPages }),
    value: String(currentPage + 1),
    selectAll: true,
  }).then((raw) => {
    if (options?.isClosed?.() || raw === null) return
    const num = parseInt(raw.trim(), 10)
    if (!Number.isFinite(num) || num < 1 || num > totalPages) {
      inu.ui.toast(t('viewer.invalidPageNumber'))
      return
    }
    onPageSelected(num - 1)
  }).catch(() => { })
}

export function showJsPromptDialog(
  _activity: JavaObject,
  message: string,
  defaultValue: string,
  onInput: (value: string | null) => void,
  options?: { isClosed?: () => boolean }
): void {
  inu.ui.prompt({
    title: t('security.jsPromptTitle'),
    hint: message,
    value: defaultValue,
    selectAll: true,
  }).then((val) => {
    if (options?.isClosed?.()) return onInput(null)
    onInput(val)
  }).catch(() => onInput(null))
}

export function showJsAlertDialog(
  _activity: JavaObject,
  message: string,
  onConfirm: () => void
): void {
  inu.ui.dialog({
    title: t('security.jsAlertTitle'),
    message,
    positive: t('common.ok'),
  }).then(() => onConfirm()).catch(() => onConfirm())
}

export function showJsConfirmDialog(
  _activity: JavaObject,
  message: string,
  onDecision: (confirmed: boolean) => void
): void {
  inu.ui.dialog({
    title: t('security.jsConfirmTitle'),
    message,
    positive: t('common.ok'),
    negative: t('common.cancel'),
  }).then((res) => onDecision(res === 'positive')).catch(() => onDecision(false))
}

export async function promptArchivePassword(): Promise<string | null> {
  const pwd = await inu.ui?.prompt({
    title: t('archive.passwordPromptTitle'),
    hint: t('archive.passwordRequired'),
  })
  return pwd || null
}

export function showArchiveEntryInfoDialog(
  activity: JavaObject,
  fileItem: ArchiveFileItem,
  density: number,
  themeIndex: number
): void {
  const entry = fileItem.entry
  const ratio = entry.size > 0 ? Math.round((1 - entry.compressedSize / entry.size) * 100) : 0
  const methodStr = entry.method === 8
    ? t('archive.methodDeflate')
    : entry.method === 0
      ? t('archive.methodStored')
      : t('archive.methodOther', { method: entry.method })

  const items: ActionDialogItem[] = [
    { label: t('viewer.fileName'), value: fileItem.basename, action: () => copyWithToast(fileItem.basename, t('viewer.filenameCopied')) },
    { label: t('archive.originalSize'), value: `${formatFileSize(entry.size)} (${entry.size.toLocaleString()} B)`, action: () => { } },
    { label: t('archive.compressedSize'), value: `${formatFileSize(entry.compressedSize)} (${entry.compressedSize.toLocaleString()} B)`, action: () => { } },
    { label: t('archive.ratio'), value: `-${ratio}%`, action: () => { } },
    { label: t('archive.compressionMethod'), value: methodStr, action: () => { } },
    { label: t('archive.encryption'), value: entry.isEncrypted ? t('common.yes') : t('common.no'), action: () => { } },
    { label: t('archive.modifiedDate'), value: entry.mtimeStr, action: () => { } },
    { label: t('viewer.path'), value: entry.rawPath, action: () => copyWithToast(entry.rawPath, t('viewer.pathCopied')) },
  ]

  showActionListDialog(activity, t('archive.entryProperties'), items, { themeIndex, density })
}

export function showArchiveInfoDialog(
  activity: JavaObject,
  archiveTree: ArchiveTree,
  formatLabel: string,
  fileName: string,
  filePath: string,
  fileSize: number,
  density: number,
  themeIndex: number
): void {
  const totalRatio = archiveTree.totalUncompressedSize > 0
    ? Math.round((1 - fileSize / archiveTree.totalUncompressedSize) * 100)
    : 0

  const items: ActionDialogItem[] = [
    { label: t('viewer.fileName'), value: fileName, action: () => copyWithToast(fileName, t('viewer.filenameCopied')) },
    { label: t('viewer.format'), value: formatLabel, action: () => { } },
    { label: t('archive.totalFiles'), value: archiveTree.totalFilesCount.toLocaleString(), action: () => { } },
    { label: t('archive.totalFolders'), value: archiveTree.totalFoldersCount.toLocaleString(), action: () => { } },
    { label: t('archive.unpackedSize'), value: `${formatFileSize(archiveTree.totalUncompressedSize)} (${archiveTree.totalUncompressedSize.toLocaleString()} B)`, action: () => { } },
    { label: t('archive.totalCompression'), value: `-${totalRatio}%`, action: () => { } },
  ]

  if (archiveTree.detectedEncoding) {
    items.push({ label: t('archive.detectedEncoding'), value: archiveTree.detectedEncoding, action: () => { } })
  }
  items.push({ label: t('viewer.path'), value: filePath, action: () => copyWithToast(filePath, t('viewer.pathCopied')) })

  showActionListDialog(activity, t('archive.infoTitle'), items, { themeIndex, density })
}
