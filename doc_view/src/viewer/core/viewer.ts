import type { DocumentFormat, PaginatedDoc, ActiveContentReport, JsDecision } from '../../types.js'
import { settings } from '../../settings.js'
import { loadImageBitmapAsync, type DecodedImage } from '../image/imageLoader.js'
import { createMediaCacheDir, cleanupMediaCacheDir } from '../../office/mediaCache.js'
import { openPdfDocument, type PdfDocument } from '../pdf/pdfRenderer.js'
import { buildDocumentAsync, buildHtmlDocumentAsync } from '../../parsers/dispatcher.js'
import { inspectActiveContent } from '../../security/activeContentDetector.js'
import { sanitizeHtml } from '../../web/sanitizer.js'
import { bundleHtmlResources } from '../../web/bundler.js'
import { loadArchiveTree } from '../../archive/main.js'
import {
  openArchiveEntryInViewer,
  closeArchiveSession,
  type ViewerOwnershipLease,
  type CancellationToken,
} from '../../archive/extract.js'
import {
  PasswordRequiredError,
  InvalidPasswordError,
  CancelledError,
} from '../../archive/errors.js'
import { filterAndSortComicEntries } from '../../books/comic.js'
import { readZipCatalog, type ZipEntryInfo } from '../../archive/zip/helper.js'
import { getKindForFormat, sniffHeaderMagic } from '../../detector.js'
import {
  registerClick,
  registerDismiss,
  registerKey,
  cleanupAllListeners,
  detachAllViewListeners,
} from './viewerListeners.js'
import {
  THEMES,
  getFontNames,
  getArchiveLabel,
  toColorInt,
  isMainThread,
} from './viewerThemes.js'
import { t } from '../../i18n/index.js'
import {
  dp,
  createRoundedDrawable,
  runOnUiThread,
  getSystemDimension,
  openExternallySafe,
} from './viewerUiUtils.js'
import {
  buildTopBarView,
  buildBottomPagerView,
  computeViewerSubtitle,
  type ChromeContext,
} from './viewerChrome.js'
import {
  resolveFormatDisplayLabel,
  buildVisualMenuItems,
  buildWebMenuItems,
  buildArchiveMenuItems,
  buildTextMenuItems,
} from './viewerMenus.js'
import { ImageTransformController } from '../image/imageTransform.js'
import { WebViewController } from '../web/webController.js'
import { ArchiveBrowserUi, type ArchiveBrowserCallbacks } from '../archive/archiveBrowserUi.js'
import {
  showActionListDialog,
  showFontDialog,
  showThemeDialog,
  showEncodingDialog,
  showFileInfoDialog,
  showActiveContentWarningDialog,
  showJumpToPageDialog,
  promptArchivePassword,
  showArchiveEntryInfoDialog,
  showArchiveInfoDialog,
  type ActionDialogItem,
} from '../dialogs/viewerDialogs.js'

export { THEMES, openExternallySafe }

const activeViewers = new Set<DocViewer>()

export function closeAllViewers(): void {
  detachAllViewListeners()
  for (const viewer of activeViewers) {
    try { viewer.dismiss() } catch { }
  }
  activeViewers.clear()
}

export interface DocViewerOptions {
  archiveContext?: {
    archivePath: string
    entryPath: string
    archivePassword?: string
    charset?: string
  }
}

export class DocViewer {
  private activity: JavaObject
  private filePath: string
  private fileName: string
  private mimeType: string
  private format: DocumentFormat
  private fileSize: number
  private density = 1.0

  public archiveContext?: DocViewerOptions['archiveContext']

  private dialog: JavaObject | null = null
  private currentMenuDialog: JavaObject | null = null
  private rootView: JavaObject | null = null
  private scrollView: JavaObject | null = null
  private horizontalScrollView: JavaObject | null = null
  private textView: JavaObject | null = null
  private loadingView: JavaObject | null = null
  private topBar: JavaObject | null = null
  private bottomBox: JavaObject | null = null
  private pager: JavaObject | null = null
  private counterView: JavaObject | null = null
  private prevButton: JavaObject | null = null
  private nextButton: JavaObject | null = null
  private subTitleView: JavaObject | null = null
  private topBarCloseBtn: JavaObject | null = null

  private imageTransform: ImageTransformController | null = null
  private webController: WebViewController | null = null
  private archiveBrowser: ArchiveBrowserUi | null = null

  private isArchive = false
  private isImage = false
  private isPdf = false
  private isWeb = false
  private isComic = false
  private fileExtension = ''

  private isJsAllowedForCurrentDoc = false
  private currentActiveContentReport: ActiveContentReport | null = null
  private rawDocumentHtml: string | null = null
  private mediaCacheDir: string | null = null
  private webView: JavaObject | null = null

  private pdfDoc: PdfDocument | null = null
  private pdfPageCount = 0
  private imageView: JavaObject | null = null
  private isInverted = false

  public ownershipLease: ViewerOwnershipLease | null = null
  public parentViewer: DocViewer | null = null
  private heldExternalLeases: ViewerOwnershipLease[] = []
  private archivePassword?: string
  private comicEntries: ZipEntryInfo[] = []
  private comicTotalPages = 0
  private comicPageLease: ViewerOwnershipLease | null = null
  private comicCancellationToken: CancellationToken | null = null

  private pages: string[] = []
  private currentPage = 0
  private currentEncoding = 'UTF-8'
  private fontIndex = 0
  private fontSize = 15.0
  private themeIndex = 0
  private isWrapEnabled = true
  private isChromeVisible = true
  private isClosed = false
  private registeredListeners: number[] = []

  constructor(
    activity: JavaObject,
    filePath: string,
    fileName: string,
    mimeType: string,
    format: DocumentFormat,
    fileSize: number,
    options?: DocViewerOptions
  ) {
    this.activity = activity
    this.filePath = filePath
    this.fileName = fileName
    this.mimeType = mimeType
    this.format = format
    this.fileSize = fileSize
    this.archiveContext = options?.archiveContext

    const dotIndex = this.fileName.lastIndexOf('.')
    this.fileExtension = dotIndex !== -1 ? this.fileName.slice(dotIndex + 1).toLowerCase() : ''

    const kind = getKindForFormat(this.format)
    this.isPdf = kind === 'pdf'
    this.isComic = this.format === 'comic'
    this.isImage = kind === 'image' && !this.isComic
    this.isWeb = kind === 'web'
    this.isArchive = this.format === 'archive'

    this.isInverted = Boolean(settings.get('invert'))
    this.themeIndex = Math.max(0, Math.min(THEMES.length - 1, Number(settings.get('theme') || 0)))
    this.fontSize = Math.max(8, Math.min(34, Number(settings.get('text_size') || 15.0)))
    this.fontIndex = Math.max(0, Math.min(getFontNames().length - 1, Number(settings.get('font') || 0)))
    this.isWrapEnabled = Boolean(settings.get('wrap'))
  }

  setOwnershipLease(lease: ViewerOwnershipLease): void {
    this.ownershipLease = lease
  }

  private getChromeContext(): ChromeContext {
    return {
      activity: this.activity,
      density: this.density,
      themeIndex: this.themeIndex,
      registeredListeners: this.registeredListeners,
      runOnUiThread: (action) => this.runOnUiThread(action),
    }
  }

  show(): void {
    const act = this.activity
    const res = act.call('getResources') as JavaObject
    const dm = res.call('getDisplayMetrics') as JavaObject
    this.density = Number(dm.getField('density')) || 1.0

    const statusBarHeight = Math.max(getSystemDimension(res, 'status_bar_height'), dp(48, this.density))
    const navBarHeight = Math.max(getSystemDimension(res, 'navigation_bar_height'), dp(32, this.density))

    let themeStyleId = 0x01030007
    try {
      themeStyleId = Number(inu.jvm.cls('android.R$style').getStaticField('Theme_Black_NoTitleBar_Fullscreen'))
    } catch { }

    const dialog = new (inu.jvm.cls('android.app.Dialog'))(act, themeStyleId)
    this.dialog = dialog

    const isMediaSurface = this.isImage || this.isPdf || this.isComic
    const win = dialog.call('getWindow') as JavaObject
    try {
      const winBg = isMediaSurface ? 0xff09090d : THEMES[this.themeIndex].bg
      win.call('setBackgroundDrawable', new (inu.jvm.cls('android.graphics.drawable.ColorDrawable'))(toColorInt(winBg)))
      const attrs = win.call('getAttributes') as JavaObject
      attrs.setField('windowAnimations', 0x01030002)
      win.call('setAttributes', attrs)
      try { win.call('setLayout', -1, -1) } catch { }
      if (settings.get('keepon')) win.call('addFlags', 128)
    } catch { }

    const FrameLayoutCls = inu.jvm.cls('android.widget.FrameLayout')
    const FrameLayoutLayoutParamsCls = inu.jvm.cls('android.widget.FrameLayout$LayoutParams')
    const TextViewCls = inu.jvm.cls('android.widget.TextView')
    const ScrollViewCls = inu.jvm.cls('android.widget.ScrollView')
    const GravityCls = inu.jvm.cls('android.view.Gravity')

    const root = new FrameLayoutCls(act)
    root.call('setBackgroundColor', toColorInt(isMediaSurface ? 0xff09090d : THEMES[this.themeIndex].bg))
    this.rootView = root

    if (isMediaSurface) {
      const ImageViewCls = inu.jvm.cls('android.widget.ImageView')
      const ScaleTypeCls = inu.jvm.cls('android.widget.ImageView$ScaleType')

      this.imageTransform = new ImageTransformController(act, this.density, () => this.isClosed)
      this.imageTransform.isInverted = this.isInverted

      const iv = new ImageViewCls(act)
      iv.call('setScaleType', ScaleTypeCls.getStaticField('FIT_CENTER'))
      iv.call('setBackgroundColor', toColorInt(0x00000000))
      this.imageView = iv

      this.imageTransform.setupTouch(iv, () => this.viewSize(), {
        onSingleTap: () => this.toggleChrome(),
        onPagePrev: () => this.goToPage(this.currentPage - 1),
        onPageNext: () => this.goToPage(this.currentPage + 1),
        onSubtitleUpdate: () => this.updateSubtitle(),
      })
      root.call('addView', iv, new FrameLayoutLayoutParamsCls(-1, -1))
    } else if (this.isWeb) {
      this.webController = new WebViewController(act, () => this.isClosed, {
        themeIndex: () => this.themeIndex,
        density: () => this.density,
      })
      const wv = this.webController.createWebView()
      this.webView = wv

      const isMd = this.fileExtension === 'md' || this.fileExtension === 'markdown' || this.fileExtension === 'mdown'
      const isOffice = this.format !== 'web'
      wv.call('setBackgroundColor', toColorInt(isMd || isOffice ? THEMES[this.themeIndex].bg : 0xffffffff))

      const lp = new FrameLayoutLayoutParamsCls(-1, -1)
      const isSpreadsheet = this.format === 'xlsx' || this.format === 'csv' || (this.format === 'odf' && (this.fileExtension === 'ods' || this.fileExtension === 'ots'))
      lp.call('setMargins', 0, statusBarHeight + dp(76, this.density), 0, isSpreadsheet ? navBarHeight : 0)
      root.call('addView', wv, lp)
    } else if (this.isArchive) {
      this.setupArchiveViews(root, statusBarHeight, navBarHeight)
    } else {
      const sv = new ScrollViewCls(act)
      sv.call('setVerticalScrollBarEnabled', true)
      this.scrollView = sv

      const tv = new TextViewCls(act)
      tv.call('setLineSpacing', 0.0, 1.25)
      tv.call('setPadding', dp(18, this.density), statusBarHeight + dp(86, this.density), dp(18, this.density), navBarHeight + dp(130, this.density))
      try { tv.call('setTextIsSelectable', true) } catch { }

      this.registeredListeners.push(registerClick(tv, () => this.toggleChrome()))
      this.textView = tv
      this.attachTextView()
      this.applyFont()
      this.applyTheme()
      root.call('addView', sv, new FrameLayoutLayoutParamsCls(-1, -1))
    }

    const ld = new TextViewCls(act)
    ld.call('setText', t('common.loading'))
    ld.call('setTextColor', toColorInt(THEMES[this.themeIndex].sub))
    ld.call('setTextSize', 15.0)
    ld.call('setGravity', GravityCls.getStaticField('CENTER'))
    ld.call('setPadding', dp(28, this.density), 0, dp(28, this.density), 0)
    this.loadingView = ld
    root.call('addView', ld, new FrameLayoutLayoutParamsCls(-1, -2, GravityCls.getStaticField('CENTER')))

    const top = buildTopBarView(
      this.getChromeContext(),
      root,
      statusBarHeight,
      this.fileName,
      () => {
        if (this.isArchive && this.archiveBrowser && this.archiveBrowser.currentArchiveFolder !== '') {
          this.archiveBrowser.navigateUp(this.getArchiveCallbacks())
        } else {
          this.dismiss()
        }
      },
      () => this.showMenu()
    )
    this.topBar = top.topBar
    this.subTitleView = top.subTitleView
    this.topBarCloseBtn = top.closeBtn
    this.archiveBrowser?.setTopBarCloseBtn(top.closeBtn)
    this.updateSubtitle()

    if (!this.isImage && !this.isWeb && !this.isArchive) {
      const bottom = buildBottomPagerView(
        this.getChromeContext(),
        root,
        navBarHeight,
        () => this.goToPage(this.currentPage - 1),
        () => this.showJumpDialog(),
        () => this.goToPage(this.currentPage + 1)
      )
      this.bottomBox = bottom.bottomBox
      this.pager = bottom.bottomBox
      this.prevButton = bottom.prevButton
      this.counterView = bottom.counterView
      this.nextButton = bottom.nextButton
      this.updateCounter()
    }

    dialog.call('setContentView', root)
    this.registeredListeners.push(registerDismiss(dialog, () => this.cleanup()))
    this.registeredListeners.push(registerKey(dialog, (code, ev) => this.onKey(code, ev)))

    activeViewers.add(this)
    dialog.call('show')
    try { (dialog.call('getWindow') as JavaObject).call('setLayout', -1, -1) } catch { }

    this.startBackgroundLoad()
  }

  get isClosedState(): boolean {
    return this.isClosed
  }

  private runOnUiThread(action: () => void): void {
    runOnUiThread(this.activity, action, () => this.isClosed)
  }

  dismiss(): void {
    if (this.isClosed) return
    this.detachListeners()

    const doDismiss = () => {
      if (this.currentMenuDialog) {
        try { this.currentMenuDialog.call('dismiss') } catch { }
        this.currentMenuDialog = null
      }
      if (this.dialog) {
        try { this.dialog.call('dismiss') } catch { }
      }
      this.cleanup()
    }

    if (isMainThread()) doDismiss()
    else this.runOnUiThread(doDismiss)
  }

  private detachListeners(): void {
    if (this.imageView) {
      try {
        this.imageView.call('setOnTouchListener', null)
        this.imageView.call('setOnClickListener', null)
      } catch { }
    }
    for (const dlg of [this.dialog, this.currentMenuDialog]) {
      if (!dlg) continue
      try {
        dlg.call('setOnDismissListener', null)
        dlg.call('setOnKeyListener', null)
      } catch { }
    }
  }

  private cleanup(): void {
    if (this.isClosed) return
    this.isClosed = true

    this.isJsAllowedForCurrentDoc = false
    this.currentActiveContentReport = null
    this.rawDocumentHtml = null

    this.savePosition()
    this.detachListeners()

    if (this.currentMenuDialog) {
      try { this.currentMenuDialog.call('dismiss') } catch { }
      this.currentMenuDialog = null
    }

    if (this.webController) {
      this.webController.dispose()
      this.webController = null
      this.webView = null
    }

    if (this.mediaCacheDir) {
      cleanupMediaCacheDir(this.mediaCacheDir)
      this.mediaCacheDir = null
    }

    if (this.archiveBrowser) {
      this.archiveBrowser.dispose()
      this.archiveBrowser = null
    }

    if (this.pdfDoc) {
      try { this.pdfDoc.close() } catch { }
      this.pdfDoc = null
    }

    if (this.imageView) {
      try {
        this.imageView.call('setImageDrawable', null)
        this.imageView.call('setImageBitmap', null)
      } catch { }
      this.imageView = null
    }

    this.imageTransform = null
    cleanupAllListeners(this.registeredListeners)
    this.registeredListeners = []

    const leasesToRelease = [this.ownershipLease, this.comicPageLease, ...this.heldExternalLeases]
    this.ownershipLease = null
    this.comicPageLease = null
    this.heldExternalLeases = []
    for (const lease of leasesToRelease) {
      lease?.release().catch(() => { })
    }

    if (this.comicCancellationToken) {
      this.comicCancellationToken.isCancelled = true
      this.comicCancellationToken = null
    }

    if (this.isArchive || this.isComic) {
      closeArchiveSession(this.filePath).catch((err) => console.error('[DocViewer] closeArchiveSession error:', err))
    }

    activeViewers.delete(this)
    this.dialog = null
    this.rootView = null
    this.scrollView = null
    this.horizontalScrollView = null
    this.textView = null
    this.loadingView = null
  }

  private startBackgroundLoad(desiredCharset?: string): void {
    this.runOnUiThread(() => {
      if (this.loadingView) {
        this.loadingView.call('setText', t('common.loading'))
        this.loadingView.call('setVisibility', 0)
      }
    })

    if (['tar', 'tgz', 'tbz2', 'txz'].includes(this.fileExtension)) {
      this.runOnUiThread(() => this.showError(t('viewer.unsupportedTar')))
      return
    }
    if (this.fileExtension === 'cbr' || this.fileExtension === 'rar') {
      this.runOnUiThread(() => this.showError(t('viewer.unsupportedRar')))
      return
    }

    if (this.isComic) return this.loadComicAsync()
    if (this.isPdf) return this.loadPdfAsync()
    if (this.isImage) return this.loadImageAsync()
    if (this.isWeb) return this.loadWebAsync()
    if (this.isArchive) return this.loadArchiveAsync(desiredCharset)

    setTimeout(async () => {
      try {
        const doc = await buildDocumentAsync(this.filePath, this.format, this.fileExtension, desiredCharset)
        if (this.isClosed) return
        this.runOnUiThread(() => this.onDocumentLoaded(doc))
      } catch (err: any) {
        if (this.isClosed) return
        this.runOnUiThread(() => this.showError(String(err?.message || err)))
      }
    }, 0)
  }

  private loadComicAsync(): void {
    setTimeout(async () => {
      try {
        const centralDir = readZipCatalog(this.filePath)
        const comicEntries = filterAndSortComicEntries(centralDir.entries)
        if (comicEntries.length === 0) throw new Error(t('viewer.noComicImages'))
        if (this.isClosed) return

        this.comicEntries = comicEntries
        this.comicTotalPages = comicEntries.length
        this.currentPage = settings.get('remember')
          ? Math.max(0, Math.min(this.comicTotalPages - 1, this.getSavedPosition()))
          : 0
        await this.loadComicPage(this.currentPage)
      } catch (err: any) {
        if (this.isClosed) return
        this.runOnUiThread(() => this.showError(t('viewer.openFailed', { error: String(err?.message || err) })))
      }
    }, 0)
  }

  private loadPdfAsync(): void {
    setTimeout(async () => {
      try {
        const doc = openPdfDocument(this.filePath)
        if (this.isClosed) {
          doc.close()
          return
        }
        this.pdfDoc = doc
        this.pdfPageCount = doc.getPageCount()
        this.currentPage = settings.get('remember')
          ? Math.max(0, Math.min(this.pdfPageCount - 1, this.getSavedPosition()))
          : 0
        await this.loadPdfPage(this.currentPage)
      } catch (err: any) {
        if (this.isClosed) return
        const message = String(err?.message || err)
        this.runOnUiThread(() => {
          this.showError(t('viewer.openPdfError', { error: message }))
          try {
            inu.ui.dialog({
              title: t('common.error'),
              message: `${message}\n\n${t('common.openExternal')}`,
              positive: t('common.ok'),
              negative: t('common.cancel'),
            }).then((result) => {
              if (result === 'positive' && this.activity) {
                openExternallySafe(this.activity, this.filePath, 'application/pdf')
                this.dismiss()
              }
            })
          } catch { }
        })
      }
    }, 0)
  }

  private loadImageAsync(): void {
    setTimeout(async () => {
      try {
        const dm = (this.activity.call('getResources') as JavaObject).call('getDisplayMetrics') as JavaObject
        const w = Number(dm.getField('widthPixels')) || 1080
        const h = Number(dm.getField('heightPixels')) || 1920
        const decoded = await loadImageBitmapAsync(this.filePath, Math.min(2560, w * 2), Math.min(2560, h * 2))
        if (this.isClosed) {
          try { decoded.bitmap.call('recycle') } catch { }
          return
        }
        this.runOnUiThread(() => this.onImageLoaded(decoded))
      } catch (err: any) {
        if (this.isClosed) return
        this.runOnUiThread(() => this.showError(String(err?.message || err)))
      }
    }, 0)
  }

  private loadWebAsync(): void {
    setTimeout(async () => {
      try {
        if (this.mediaCacheDir) {
          cleanupMediaCacheDir(this.mediaCacheDir)
          this.mediaCacheDir = null
        }
        const usesMediaCache = this.format === 'docx' || this.format === 'pptx'
        const mediaDir = usesMediaCache ? createMediaCacheDir() : null
        this.mediaCacheDir = mediaDir

        const currentTheme = THEMES[this.themeIndex]
        const themeColors = {
          bg: currentTheme.cssBg || '#09090d',
          fg: currentTheme.cssFg || '#e0e0e0',
          alt: currentTheme.cssAlt || '#181820',
        }
        const rawHtml = await buildHtmlDocumentAsync(this.filePath, this.format, this.fileExtension, themeColors, mediaDir)
        const bundledHtml = this.format === 'web'
          ? await bundleHtmlResources(rawHtml, { filePath: this.filePath, archiveContext: this.archiveContext })
          : rawHtml

        this.rawDocumentHtml = bundledHtml
        if (this.isClosed) return

        if (this.format === 'web') {
          const report = inspectActiveContent(bundledHtml, this.fileExtension)
          this.currentActiveContentReport = report

          if (report.hasActiveContent && !this.isJsAllowedForCurrentDoc) {
            this.runOnUiThread(() => {
              if (this.isClosed) return
              this.loadingView?.call('setVisibility', 8)
              showActiveContentWarningDialog(this.activity, this.density, this.themeIndex, (decision: JsDecision) => {
                if (decision === 'open_without_js') {
                  this.isJsAllowedForCurrentDoc = false
                  this.loadHtmlIntoWebView(sanitizeHtml(bundledHtml, { allowInlineScripts: false }), false)
                } else if (decision === 'enable_js') {
                  this.isJsAllowedForCurrentDoc = true
                  this.loadHtmlIntoWebView(sanitizeHtml(bundledHtml, { allowInlineScripts: true }), true)
                } else {
                  this.dismiss()
                }
              })
            })
            return
          }

          const enableJs = this.isJsAllowedForCurrentDoc
          this.runOnUiThread(() => this.loadHtmlIntoWebView(sanitizeHtml(bundledHtml, { allowInlineScripts: enableJs }), enableJs))
        } else {
          const isSpreadsheet = this.format === 'xlsx' || this.format === 'csv'
            || (this.format === 'odf' && (this.fileExtension === 'ods' || this.fileExtension === 'ots'))
          this.runOnUiThread(() => this.loadHtmlIntoWebView(rawHtml, isSpreadsheet, mediaDir))
        }
      } catch (err: any) {
        if (this.isClosed) return
        this.runOnUiThread(() => this.showError(t('viewer.loadDocError', { error: String(err?.message || err) })))
      }
    }, 0)
  }

  private loadArchiveAsync(desiredCharset?: string): void {
    setTimeout(async () => {
      try {
        const enc = this.archiveBrowser?.archiveEncoding ?? 'auto'
        const charset = desiredCharset || (enc === 'auto' ? undefined : enc)
        const tree = loadArchiveTree(this.filePath, charset)
        if (this.isClosed) return

        if (this.archiveBrowser) {
          this.archiveBrowser.archiveTree = tree
          this.archiveBrowser.currentArchiveFolder = ''
        }

        this.runOnUiThread(() => {
          if (this.isClosed) return
          this.loadingView?.call('setVisibility', 8)
          this.archiveBrowser?.renderCurrentFolder(this.getArchiveCallbacks())
          this.updateSubtitle()
        })
      } catch (err: any) {
        if (this.isClosed) return
        const magic = sniffHeaderMagic(this.filePath)
        if (!magic.isZip && magic.isXmlOrText) {
          const { filePath, fileName, fileSize } = this
          this.dismiss()
          launchDocViewerAsync(filePath, fileName, 'text/plain', 'text', fileSize).catch(console.error)
          return
        }
        this.runOnUiThread(() => this.showError(t('viewer.readArchiveCatalogError', { error: String(err?.message || err) })))
      }
    }, 0)
  }

  private onDocumentLoaded(doc: PaginatedDoc): void {
    this.pages = doc.pages
    this.currentEncoding = doc.encoding || 'UTF-8'

    if (doc.wrap !== undefined) {
      this.isWrapEnabled = doc.wrap
      this.attachTextView()
    }
    if (doc.font !== undefined) {
      this.fontIndex = Math.max(0, Math.min(getFontNames().length - 1, doc.font))
      this.applyFont()
    }

    this.loadingView?.call('setVisibility', 8)
    const startPage = settings.get('remember')
      ? Math.max(0, Math.min(this.pages.length - 1, this.getSavedPosition()))
      : 0
    this.goToPage(startPage, false)
  }

  private showError(message: string): void {
    if (this.loadingView) {
      this.loadingView.call('setText', message)
      this.loadingView.call('setTextColor', toColorInt(0xffff5555))
      this.loadingView.call('setVisibility', 0)
    }
    inu.ui.toast(message)
  }

  private async loadPdfPage(pageIdx: number): Promise<void> {
    if (!this.pdfDoc || this.isClosed) return
    const dm = (this.activity.call('getResources') as JavaObject).call('getDisplayMetrics') as JavaObject
    const w = Number(dm.getField('widthPixels')) || 1080
    const h = Number(dm.getField('heightPixels')) || 1920

    try {
      const bmp = this.pdfDoc.renderPage(pageIdx, w, h)
      if (this.isClosed) return

      this.currentPage = pageIdx
      if (this.imageTransform) {
        this.imageTransform.srcBitmap = bmp
        this.imageTransform.rawWidth = Number(bmp.call('getWidth'))
        this.imageTransform.rawHeight = Number(bmp.call('getHeight'))
      }

      this.runOnUiThread(() => {
        this.loadingView?.call('setVisibility', 8)
        this.displayImage(bmp)
        this.updateCounter()
        this.updateSubtitle()
        this.savePosition()
      })

      this.pdfDoc.prefetch(pageIdx - 1, w, h)
      this.pdfDoc.prefetch(pageIdx + 1, w, h)
    } catch (err: any) {
      this.runOnUiThread(() => inu.ui.toast(t('viewer.pageError', { page: pageIdx + 1, error: err?.message || err })))
    }
  }

  private async loadComicPage(pageIdx: number): Promise<void> {
    if (this.isClosed || this.comicTotalPages <= 0 || pageIdx < 0 || pageIdx >= this.comicTotalPages) return
    if (this.comicCancellationToken) this.comicCancellationToken.isCancelled = true

    const token: CancellationToken = { isCancelled: false }
    this.comicCancellationToken = token
    const entry = this.comicEntries[pageIdx]
    if (!entry) return

    try {
      const result = await openArchiveEntryInViewer(this.filePath, entry, {
        cancellationToken: token,
        password: this.archivePassword,
      })
      if (token.isCancelled || this.isClosed) {
        result.lease.release().catch(() => { })
        return
      }

      const oldLease = this.comicPageLease
      this.comicPageLease = result.lease
      oldLease?.release().catch(() => { })

      const lowerPath = entry.rawPath.toLowerCase()
      const decoded = await loadImageBitmapAsync(result.targetPath, 2048, 2048, lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg'))
      if (token.isCancelled || this.isClosed) return

      this.currentPage = pageIdx
      if (this.imageTransform) {
        this.imageTransform.srcBitmap = decoded.bitmap
        this.imageTransform.rawWidth = decoded.width
        this.imageTransform.rawHeight = decoded.height
      }

      this.runOnUiThread(() => {
        if (token.isCancelled || this.isClosed) return
        this.loadingView?.call('setVisibility', 8)
        this.displayImage(decoded.bitmap)
        this.updateCounter()
        this.updateSubtitle()
        this.savePosition()
      })
    } catch (err: any) {
      if (token.isCancelled || this.isClosed || err instanceof CancelledError) return
      if (err instanceof PasswordRequiredError || err instanceof InvalidPasswordError) {
        this.archivePassword = undefined
        const pwd = await promptArchivePassword()
        if (pwd) {
          this.archivePassword = pwd
          return this.loadComicPage(pageIdx)
        }
      }
      this.runOnUiThread(() => inu.ui.toast(t('viewer.pageError', { page: pageIdx + 1, error: String(err?.message || err) })))
    }
  }

  private getTotalPages(): number {
    return this.isPdf ? this.pdfPageCount : this.isComic ? this.comicTotalPages : this.pages.length
  }

  private goToPage(idx: number, animated = true): void {
    const total = this.getTotalPages()
    if (total <= 0) return
    const target = Math.max(0, Math.min(total - 1, idx))

    if (this.isPdf) {
      if (target === this.currentPage && this.imageTransform?.srcBitmap) return
      this.loadPdfPage(target).catch(console.error)
      return
    }
    if (this.isComic) {
      if (target === this.currentPage && this.imageTransform?.srcBitmap) return
      this.loadComicPage(target).catch(console.error)
      return
    }

    this.currentPage = target
    this.textView?.call('setText', this.pages[target] || '')
    this.scrollView?.call(animated ? 'smoothScrollTo' : 'scrollTo', 0, 0)
    this.horizontalScrollView?.call(animated ? 'smoothScrollTo' : 'scrollTo', 0, 0)
    this.updateCounter()
    this.updateSubtitle()
    this.savePosition()
  }

  private updateCounter(): void {
    if (!this.counterView) return
    const total = this.getTotalPages()
    if (total <= 1) {
      this.pager?.call('setVisibility', 8)
      return
    }
    this.pager?.call('setVisibility', 0)
    this.counterView.call('setText', `${this.currentPage + 1} / ${total}`)
    if (this.prevButton) {
      this.prevButton.call('setEnabled', this.currentPage > 0)
      this.prevButton.call('setAlpha', this.currentPage > 0 ? 1.0 : 0.3)
    }
    if (this.nextButton) {
      this.nextButton.call('setEnabled', this.currentPage < total - 1)
      this.nextButton.call('setAlpha', this.currentPage < total - 1 ? 1.0 : 0.3)
    }
  }

  private updateSubtitle(): void {
    if (!this.subTitleView) return
    const text = computeViewerSubtitle({
      format: this.format,
      fileExtension: this.fileExtension,
      fileSize: this.fileSize,
      isPdf: this.isPdf,
      isComic: this.isComic,
      isImage: this.isImage,
      isWeb: this.isWeb,
      isArchive: this.isArchive,
      rotDeg: this.imageTransform?.rotDeg ?? 0,
      rawWidth: this.imageTransform?.rawWidth ?? 0,
      rawHeight: this.imageTransform?.rawHeight ?? 0,
      pdfPageCount: this.pdfPageCount,
      comicTotalPages: this.comicTotalPages,
      comicEntry: this.comicEntries[this.currentPage],
      archiveTree: this.archiveBrowser?.archiveTree,
      textPageCount: this.pages.length,
    })
    this.subTitleView.call('setText', text)
  }

  private savePosition(): void {
    if (!settings.get('remember')) return
    try {
      const total = this.getTotalPages()
      if (total > 1) settings.saveReadingPosition(this.filePath, this.currentPage, total)
    } catch { }
  }

  private getSavedPosition(): number {
    try {
      const page = settings.getReadingPosition(this.filePath)
      if (typeof page === 'number') return page
    } catch { }
    return 0
  }

  private attachTextView(): void {
    if (!this.rootView || !this.textView) return
    const FrameLayoutLayoutParamsCls = inu.jvm.cls('android.widget.FrameLayout$LayoutParams')

    for (const view of [this.scrollView, this.horizontalScrollView]) {
      if (!view) continue
      try {
        view.call('removeAllViews')
        this.rootView.call('removeView', view)
      } catch { }
    }
    this.scrollView = null
    this.horizontalScrollView = null

    const sv = new (inu.jvm.cls('android.widget.ScrollView'))(this.activity)
    sv.call('setVerticalScrollBarEnabled', true)

    if (this.isWrapEnabled) {
      sv.call('addView', this.textView, new FrameLayoutLayoutParamsCls(-1, -2))
    } else {
      const hsv = new (inu.jvm.cls('android.widget.HorizontalScrollView'))(this.activity)
      hsv.call('setHorizontalScrollBarEnabled', true)
      hsv.call('addView', this.textView, new FrameLayoutLayoutParamsCls(-2, -2))
      sv.call('addView', hsv, new FrameLayoutLayoutParamsCls(-2, -2))
      this.horizontalScrollView = hsv
    }
    this.scrollView = sv
    this.rootView.call('addView', sv, 0, new FrameLayoutLayoutParamsCls(-1, -1))
  }

  private applyTheme(): void {
    const theme = THEMES[this.themeIndex]
    if (this.rootView && !this.isImage && !this.isPdf && !this.isComic) {
      this.rootView.call('setBackgroundColor', toColorInt(theme.bg))
    }
    this.textView?.call('setTextColor', toColorInt(theme.fg))
    this.topBar?.call('setBackground', createRoundedDrawable(theme.bar, 28, this.density))
    this.subTitleView?.call('setTextColor', toColorInt(theme.sub))
    this.bottomBox?.call('setBackground', createRoundedDrawable(theme.bar, 28, this.density))
    this.counterView?.call('setTextColor', toColorInt(theme.sub))
    if (this.archiveBrowser) {
      this.archiveBrowser.setThemeIndex(this.themeIndex)
      this.archiveBrowser.renderCurrentFolder(this.getArchiveCallbacks())
    }
  }

  private applyFont(): void {
    if (!this.textView) return
    const TypefaceCls = inu.jvm.cls('android.graphics.Typeface')
    const tf = this.fontIndex === 1
      ? TypefaceCls.getStaticField('SERIF')
      : this.fontIndex === 2
        ? TypefaceCls.getStaticField('MONOSPACE')
        : TypefaceCls.getStaticField('SANS_SERIF')
    this.textView.call('setTypeface', tf as JavaObject)
    this.textView.call('setTextSize', this.fontSize)
  }

  private toggleChrome(): void {
    this.runOnUiThread(() => {
      this.isChromeVisible = !this.isChromeVisible
      const vis = this.isChromeVisible ? 0 : 8
      try { this.topBar?.call('setVisibility', vis) } catch { }
      try { this.bottomBox?.call('setVisibility', vis) } catch { }
      try { this.archiveBrowser?.archiveBreadcrumbsScroll?.call('setVisibility', vis) } catch { }
    })
  }

  private onKey(keyCode: number, event: JavaObject): boolean {
    if (this.isArchive && keyCode === 4 && this.archiveBrowser && this.archiveBrowser.currentArchiveFolder !== '') {
      if (Number(event.call('getAction')) === 1) this.archiveBrowser.navigateUp(this.getArchiveCallbacks())
      return true
    }

    if ((keyCode !== 24 && keyCode !== 25) || !settings.get('volume')) return false
    if (Number(event.call('getAction')) !== 0) return false

    const step = keyCode === 25 ? 1 : -1
    if (this.isPdf || this.isComic) {
      this.goToPage(this.currentPage + step)
    } else if (this.scrollView) {
      if (this.pages.length <= 1) {
        const height = Number(this.scrollView.call('getHeight')) || 1000
        this.scrollView.call('smoothScrollBy', 0, Math.round(step * height * 0.85))
      } else {
        this.goToPage(this.currentPage + step)
      }
    }
    return true
  }

  private viewSize(): { w: number; h: number } {
    if (this.rootView) {
      const rw = Number(this.rootView.call('getWidth'))
      const rh = Number(this.rootView.call('getHeight'))
      if (rw > 0 && rh > 0) return { w: rw, h: rh }
    }
    const dm = (this.activity.call('getResources') as JavaObject).call('getDisplayMetrics') as JavaObject
    return { w: Number(dm.getField('widthPixels')) || 1080, h: Number(dm.getField('heightPixels')) || 1920 }
  }

  private onImageLoaded(decoded: DecodedImage): void {
    this.loadingView?.call('setVisibility', 8)
    if (this.imageTransform) {
      this.imageTransform.srcBitmap = decoded.bitmap
      this.imageTransform.rawWidth = decoded.width
      this.imageTransform.rawHeight = decoded.height
    }
    this.displayImage(decoded.bitmap)
    this.updateSubtitle()
  }

  private displayImage(src: JavaObject): void {
    this.imageTransform?.displayImage(src, this.imageView!, () => this.viewSize())
  }

  private loadHtmlIntoWebView(html: string, enableJs: boolean, mediaDir?: string | null): void {
    if (this.isClosed || !this.webController) return
    this.loadingView?.call('setVisibility', 8)
    try { this.webController.loadHtml(html, enableJs, { mediaDir }) } catch (err) { console.error('[DocViewer] loadHtmlIntoWebView error:', err) }
  }

  private showMenu(): void {
    if (this.isImage || this.isPdf || this.isComic) {
      const fallbackMime = this.isPdf ? 'application/pdf' : this.isComic ? 'application/vnd.comicbook+zip' : ''
      const items = buildVisualMenuItems({
        paginated: this.isPdf || this.isComic,
        isInverted: Boolean(this.imageTransform?.isInverted),
        onJump: () => this.showJumpDialog(),
        onToggleInvert: () => {
          if (this.imageTransform && this.imageView) {
            this.imageTransform.toggleInvert(this.imageView)
            this.isInverted = this.imageTransform.isInverted
          }
        },
        onResetScale: () => {
          const s = this.viewSize()
          this.imageTransform?.resetImage(this.imageView, s.w, s.h)
        },
        onFileInfo: () => this.showFileInfo(),
        onOpenExternal: () => openExternallySafe(this.activity, this.filePath, this.mimeType || fallbackMime),
      })
      return this.showActionList(t('common.options'), items)
    }

    if (this.isWeb) {
      const items = buildWebMenuItems({
        hasActiveContent: Boolean(this.format === 'web' && this.currentActiveContentReport?.hasActiveContent),
        isJsAllowed: this.isJsAllowedForCurrentDoc,
        webZoom: this.webController?.webZoom ?? 100,
        themeIndex: this.themeIndex,
        onToggleJs: () => {
          this.isJsAllowedForCurrentDoc = !this.isJsAllowedForCurrentDoc
          if (this.rawDocumentHtml) {
            this.loadHtmlIntoWebView(sanitizeHtml(this.rawDocumentHtml, { allowInlineScripts: this.isJsAllowedForCurrentDoc }), this.isJsAllowedForCurrentDoc)
          }
        },
        onZoomIn: () => this.webController?.zoomIn(),
        onZoomOut: () => this.webController?.zoomOut(),
        onTheme: () => this.showThemePicker(),
        onFileInfo: () => this.showFileInfo(),
        onOpenExternal: () => openExternallySafe(this.activity, this.filePath, this.mimeType),
      })
      return this.showActionList(t('common.options'), items)
    }

    if (this.isArchive) {
      const items = buildArchiveMenuItems({
        archiveEncoding: this.archiveBrowser?.archiveEncoding || 'auto',
        themeIndex: this.themeIndex,
        onEncoding: () => this.showArchiveEncodingPicker(),
        onTheme: () => this.showThemePicker(),
        onArchiveInfo: () => {
          if (!this.archiveBrowser?.archiveTree) return
          showArchiveInfoDialog(this.activity, this.archiveBrowser.archiveTree, getArchiveLabel(this.fileExtension), this.fileName, this.filePath, this.fileSize, this.density, this.themeIndex)
        },
        onOpenExternal: () => openExternallySafe(this.activity, this.filePath, this.mimeType),
      })
      return this.showActionList(t('archive.options'), items)
    }

    const items = buildTextMenuItems({
      pageCount: this.pages.length,
      currentPage: this.currentPage,
      fontIndex: this.fontIndex,
      fontSize: this.fontSize,
      isWrapEnabled: this.isWrapEnabled,
      themeIndex: this.themeIndex,
      currentEncoding: this.currentEncoding,
      onJump: () => this.showJumpDialog(),
      onStart: () => this.runOnUiThread(() => this.goToPage(0)),
      onEnd: () => this.runOnUiThread(() => this.goToPage(this.pages.length - 1)),
      onFont: () => showFontDialog(this.activity, this.fontIndex, this.density, this.themeIndex, (idx) => {
        this.fontIndex = idx
        settings.set('font', idx)
        this.runOnUiThread(() => this.applyFont())
      }),
      onFontLarger: () => {
        this.fontSize = Math.min(34.0, this.fontSize + 1.0)
        settings.set('text_size', this.fontSize)
        this.runOnUiThread(() => this.applyFont())
      },
      onFontSmaller: () => {
        this.fontSize = Math.max(8.0, this.fontSize - 1.0)
        settings.set('text_size', this.fontSize)
        this.runOnUiThread(() => this.applyFont())
      },
      onToggleWrap: () => {
        this.isWrapEnabled = !this.isWrapEnabled
        settings.set('wrap', this.isWrapEnabled)
        this.runOnUiThread(() => this.attachTextView())
      },
      onTheme: () => this.showThemePicker(),
      onEncoding: () => showEncodingDialog(this.activity, this.currentEncoding, this.density, this.themeIndex, (charset) => {
        this.currentEncoding = charset || 'UTF-8'
        this.startBackgroundLoad(charset || undefined)
      }),
      onCopyPage: async () => {
        try {
          await inu.clipboard.write(this.pages[this.currentPage] || '')
          inu.ui.toast(t('viewer.pageCopied'))
        } catch (err) { console.error('[DocViewer] Copy page error:', err) }
      },
      onCopyAll: async () => {
        try {
          const text = this.pages.join('')
          if (text.length > 900000) return inu.ui.toast(t('viewer.textTooLarge'))
          await inu.clipboard.write(text)
          inu.ui.toast(t('viewer.allTextCopied'))
        } catch (err) { console.error('[DocViewer] Copy all error:', err) }
      },
      onFileInfo: () => this.showFileInfo(),
      onOpenExternal: () => openExternallySafe(this.activity, this.filePath, this.mimeType),
    })
    this.showActionList(t('common.options'), items)
  }

  private showThemePicker(): void {
    showThemeDialog(this.activity, this.themeIndex, this.density, this.themeIndex, (idx) => {
      this.themeIndex = idx
      settings.set('theme', idx)
      this.runOnUiThread(() => {
        this.applyTheme()
        if (this.isWeb) this.startBackgroundLoad()
      })
    })
  }

  private showArchiveEncodingPicker(): void {
    const encodings = ['auto', 'cp866', 'cp1251', 'cp1252', 'utf-8']
    const items = encodings.map((enc) => ({
      label: enc.toUpperCase(),
      value: (this.archiveBrowser?.archiveEncoding || 'auto') === enc ? '✓' : undefined,
      action: () => {
        if (this.archiveBrowser) this.archiveBrowser.archiveEncoding = enc
        inu.ui.toast(t('archive.reloading'))
        this.startBackgroundLoad(enc)
      },
    }))
    this.showActionList(t('archive.encoding'), items)
  }

  private showFileInfo(): void {
    showFileInfoDialog(
      this.activity,
      {
        fileName: this.fileName,
        filePath: this.filePath,
        formatLabel: resolveFormatDisplayLabel(this.format, this.fileExtension, this.isComic),
        fileSize: this.fileSize,
        mimeType: this.mimeType,
        pageCount: this.getTotalPages(),
      },
      this.density,
      this.themeIndex
    )
  }

  private showJumpDialog(): void {
    const total = this.getTotalPages()
    if (total <= 1) return
    showJumpToPageDialog(this.activity, total, this.currentPage, (target) => this.goToPage(target), {
      isClosed: () => this.isClosed,
    })
  }

  private showActionList(title: string, items: ActionDialogItem[]): void {
    if (this.currentMenuDialog) {
      try { this.currentMenuDialog.call('dismiss') } catch { }
      this.currentMenuDialog = null
    }
    this.currentMenuDialog = showActionListDialog(this.activity, title, items, {
      themeIndex: this.themeIndex,
      density: this.density,
      isClosed: () => this.isClosed,
    })
  }

  private getArchiveCallbacks(): ArchiveBrowserCallbacks {
    return {
      onOpenChildViewer: (filePath, fileName, mimeType, format, fileSize, lease, archiveContext) => {
        const child = new DocViewer(this.activity, filePath, fileName, mimeType, format, fileSize, { archiveContext })
        child.setOwnershipLease(lease)
        child.parentViewer = this
        this.runOnUiThread(() => {
          try {
            child.show()
          } catch (childErr) {
            console.error('[DocViewer] Failed to show child viewer:', childErr)
            this.heldExternalLeases.push(lease)
            openExternallySafe(this.activity, filePath, mimeType)
          }
        })
      },
      onOpenExternal: (filePath, mimeType, lease) => {
        this.heldExternalLeases.push(lease)
        this.runOnUiThread(() => openExternallySafe(this.activity, filePath, mimeType))
      },
      onShowEntryInfo: (fileItem) => showArchiveEntryInfoDialog(this.activity, fileItem, this.density, this.themeIndex),
      onUpdateSubtitle: () => this.updateSubtitle(),
      isClosed: () => this.isClosed,
    }
  }

  private setupArchiveViews(root: JavaObject, statusBarHeight: number, navBarHeight: number): void {
    if (!this.archiveBrowser) {
      this.archiveBrowser = new ArchiveBrowserUi(this.activity, this.filePath, this.fileName, this.density, this.themeIndex)
    }
    this.archiveBrowser.setTopBarCloseBtn(this.topBarCloseBtn)
    this.archiveBrowser.buildArchiveLayout(root, statusBarHeight, navBarHeight)
  }
}

export async function launchDocViewerAsync(
  filePath: string,
  fileName: string,
  mimeType: string,
  format: DocumentFormat,
  fileSize: number
): Promise<void> {
  let activity: JavaObject | null = null
  try {
    activity = inu.android.getCurrentActivity()
    if (!activity || Boolean(activity.call('isFinishing'))) {
      throw new Error('Activity is unavailable or finishing')
    }

    try { closeAllViewers() } catch { }

    const currentAct = activity
    let targetFormat = format
    let targetMime = mimeType

    if (format === 'archive' || format === 'comic') {
      const magic = sniffHeaderMagic(filePath)
      if (!magic.isZip && magic.isXmlOrText) {
        targetFormat = 'text'
        targetMime = 'text/plain'
      }
    } else if (format === 'doc') {
      const magic = sniffHeaderMagic(filePath)
      if (magic.isRtf) targetFormat = 'rtf'
    }

    const viewer = new DocViewer(currentAct, filePath, fileName, targetMime, targetFormat, fileSize)
    currentAct.call(
      'runOnUiThread',
      inu.jvm.runnable(() => {
        try {
          if (!viewer.isClosedState) viewer.show()
        } catch (showErr: any) {
          console.error('[DocViewer] viewer.show() failed on UI thread:', showErr)
          inu.ui.toast(t('viewer.openFailed', { error: showErr?.message || showErr }))
          try { openExternallySafe(currentAct, filePath, mimeType) } catch { }
        }
      })
    )
  } catch (err: any) {
    console.error('[DocViewer] Deferred viewer launch failed:', err)
    inu.ui.toast(t('viewer.openFailed', { error: String(err?.message || err) }))
    try {
      const act = activity || inu.android.getCurrentActivity()
      if (act) openExternallySafe(act, filePath, mimeType)
    } catch { }
  }
}
