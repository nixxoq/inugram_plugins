import type { DocumentFormat } from '../../types.js'
import { t } from '../../i18n/index.js'
import { THEMES, getFontNames, getFormatLabel, getWebLabel, getArchiveLabel } from './viewerThemes.js'
import type { ActionDialogItem } from '../dialogs/viewerDialogs.js'

export function resolveFormatDisplayLabel(format: DocumentFormat, fileExtension: string, isComic: boolean): string {
  if (format === 'web') return getWebLabel(fileExtension)
  if (isComic) return 'CBZ'
  if (format === 'archive') return getArchiveLabel(fileExtension)
  return getFormatLabel(format) || fileExtension.toUpperCase() || format.toUpperCase()
}

export function buildVisualMenuItems(opts: {
  paginated: boolean
  isInverted: boolean
  onJump: () => void
  onToggleInvert: () => void
  onResetScale: () => void
  onFileInfo: () => void
  onOpenExternal: () => void
}): ActionDialogItem[] {
  const items: ActionDialogItem[] = []
  if (opts.paginated) items.push({ label: t('viewer.goToPage'), action: opts.onJump })
  items.push(
    {
      label: t('viewer.invertColors'),
      value: opts.isInverted ? t('common.yes') : t('common.no'),
      action: opts.onToggleInvert,
    },
    { label: t('viewer.resetScale'), action: opts.onResetScale },
    { label: t('common.fileInfo'), action: opts.onFileInfo },
    { label: t('common.openExternal'), action: opts.onOpenExternal }
  )
  return items
}

export function buildWebMenuItems(opts: {
  hasActiveContent: boolean
  isJsAllowed: boolean
  webZoom: number
  themeIndex: number
  onToggleJs: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onTheme: () => void
  onFileInfo: () => void
  onOpenExternal: () => void
}): ActionDialogItem[] {
  const items: ActionDialogItem[] = []
  if (opts.hasActiveContent) {
    items.push({
      label: opts.isJsAllowed ? t('security.openWithoutJs') : t('security.enableJs'),
      value: opts.isJsAllowed ? t('common.enabled') : t('common.disabled'),
      action: opts.onToggleJs,
    })
  }
  items.push(
    { label: `${t('viewer.fontSizeLarger')} (${opts.webZoom}%)`, action: opts.onZoomIn },
    { label: `${t('viewer.fontSizeSmaller')} (${opts.webZoom}%)`, action: opts.onZoomOut },
    { label: t('viewer.theme'), value: THEMES[opts.themeIndex]?.name || '', action: opts.onTheme },
    { label: t('common.fileInfo'), action: opts.onFileInfo },
    { label: t('common.openExternal'), action: opts.onOpenExternal }
  )
  return items
}

export function buildArchiveMenuItems(opts: {
  archiveEncoding: string
  themeIndex: number
  onEncoding: () => void
  onTheme: () => void
  onArchiveInfo: () => void
  onOpenExternal: () => void
}): ActionDialogItem[] {
  return [
    { label: t('archive.encoding'), value: opts.archiveEncoding.toUpperCase(), action: opts.onEncoding },
    { label: t('viewer.theme'), value: THEMES[opts.themeIndex]?.name || '', action: opts.onTheme },
    { label: t('archive.infoTitle'), action: opts.onArchiveInfo },
    { label: t('common.openExternal'), action: opts.onOpenExternal },
  ]
}

export function buildTextMenuItems(opts: {
  pageCount: number
  currentPage: number
  fontIndex: number
  fontSize: number
  isWrapEnabled: boolean
  themeIndex: number
  currentEncoding: string
  onJump: () => void
  onStart: () => void
  onEnd: () => void
  onFont: () => void
  onFontLarger: () => void
  onFontSmaller: () => void
  onToggleWrap: () => void
  onTheme: () => void
  onEncoding: () => void
  onCopyPage: () => void
  onCopyAll: () => void
  onFileInfo: () => void
  onOpenExternal: () => void
}): ActionDialogItem[] {
  const items: ActionDialogItem[] = []
  if (opts.pageCount > 1) {
    items.push(
      { label: t('viewer.goToPage'), value: `${opts.currentPage + 1} / ${opts.pageCount}`, action: opts.onJump },
      { label: t('viewer.toStart'), action: opts.onStart },
      { label: t('viewer.toEnd'), action: opts.onEnd }
    )
  }
  items.push(
    { label: t('viewer.font'), value: getFontNames()[opts.fontIndex] || getFontNames()[0], action: opts.onFont },
    { label: t('viewer.fontSizeLarger'), value: `${Math.round(opts.fontSize)} sp`, action: opts.onFontLarger },
    { label: t('viewer.fontSizeSmaller'), value: `${Math.round(opts.fontSize)} sp`, action: opts.onFontSmaller },
    {
      label: t('viewer.wordWrap'),
      value: opts.isWrapEnabled ? t('common.enabled') : t('common.disabled'),
      action: opts.onToggleWrap,
    },
    { label: t('viewer.theme'), value: THEMES[opts.themeIndex].name, action: opts.onTheme },
    { label: t('viewer.encoding'), value: opts.currentEncoding, action: opts.onEncoding },
    { label: t('viewer.copyPage'), action: opts.onCopyPage },
    { label: t('viewer.copyAll'), action: opts.onCopyAll },
    { label: t('common.fileInfo'), action: opts.onFileInfo },
    { label: t('common.openExternal'), action: opts.onOpenExternal }
  )
  return items
}
