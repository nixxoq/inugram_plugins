import { sanitizeHtml } from '../../web/sanitizer.js'
import { t } from '../../i18n/index.js'
import { openUrlSafely } from '../../settings.js'
import {
  showActionListDialog,
  showJsAlertDialog,
  showJsConfirmDialog,
  showJsPromptDialog,
} from '../dialogs/viewerDialogs.js'

export interface WebViewControllerOptions {
  themeIndex?: () => number
  density?: () => number
}

const LOCAL_ORIGIN = 'https://docview.local/'
const LOCAL_MEDIA_PREFIX = 'https://docview.local/m/'
const LOCAL_MEDIA_PREFIX_LEN = LOCAL_MEDIA_PREFIX.length
const SAFE_EXTERNAL_URL = /^(https?:\/\/|mailto:|tg:\/\/)/i

let nextClientId = 1
const chromeCallbacks = new Map<
  number,
  {
    onAlert: (message: string, result: JavaObject) => void
    onConfirm: (message: string, result: JavaObject) => void
    onPrompt: (message: string, defaultValue: string, result: JavaObject) => void
  }
>()
const webClientCallbacks = new Map<
  number,
  {
    activity: JavaObject
    isClosed: () => boolean
    themeIndex: () => number
    density: () => number
  }
>()

let webChromeClientClass: DefinedClass | null = null
let webViewClientClass: DefinedClass | null = null

function getWebChromeClientClass(): DefinedClass {
  if (!webChromeClientClass) {
    webChromeClientClass = inu.jvm.defineClass({
      superclass: inu.jvm.cls('android.webkit.WebChromeClient'),
      fields: { id: 'int' },
      methods: {
        onJsAlert: {
          params: ['android.webkit.WebView', 'java.lang.String', 'java.lang.String', 'android.webkit.JsResult'],
          returns: 'boolean',
          body: (self, _view, _url, message, result) => {
            try {
              const cbs = chromeCallbacks.get(Number(self.getField('id')))
              if (cbs) {
                cbs.onAlert(String(message ?? ''), result as JavaObject)
                return true
              }
            } catch (err) {
              console.error('[DocViewer] onJsAlert error:', err)
            }
            try { (result as JavaObject).call('confirm') } catch { }
            return true
          },
        },
        onJsConfirm: {
          params: ['android.webkit.WebView', 'java.lang.String', 'java.lang.String', 'android.webkit.JsResult'],
          returns: 'boolean',
          body: (self, _view, _url, message, result) => {
            try {
              const cbs = chromeCallbacks.get(Number(self.getField('id')))
              if (cbs) {
                cbs.onConfirm(String(message ?? ''), result as JavaObject)
                return true
              }
            } catch (err) {
              console.error('[DocViewer] onJsConfirm error:', err)
            }
            try { (result as JavaObject).call('cancel') } catch { }
            return true
          },
        },
        onJsPrompt: {
          params: ['android.webkit.WebView', 'java.lang.String', 'java.lang.String', 'java.lang.String', 'android.webkit.JsPromptResult'],
          returns: 'boolean',
          body: (self, _view, _url, message, defaultValue, result) => {
            try {
              const cbs = chromeCallbacks.get(Number(self.getField('id')))
              if (cbs) {
                cbs.onPrompt(String(message ?? ''), String(defaultValue ?? ''), result as JavaObject)
                return true
              }
            } catch (err) {
              console.error('[DocViewer] onJsPrompt error:', err)
            }
            try { (result as JavaObject).call('cancel') } catch { }
            return true
          },
        },
      },
    })
  }
  return webChromeClientClass
}

function getWebViewClientClass(): DefinedClass {
  if (!webViewClientClass) {
    const FileCls = inu.jvm.cls('java.io.File')
    const FileInputStreamCls = inu.jvm.cls('java.io.FileInputStream')
    const WebResourceResponseCls = inu.jvm.cls('android.webkit.WebResourceResponse')
    const ByteArrayInputStreamCls = inu.jvm.cls('java.io.ByteArrayInputStream')
    const ByteCls = inu.jvm.cls('java.lang.Byte')
    const ArrayCls = inu.jvm.cls('java.lang.reflect.Array')
    const emptyBytes = ArrayCls.callStatic('newInstance', ByteCls.getStaticField('TYPE'), 0)

    webViewClientClass = inu.jvm.defineClass({
      superclass: inu.jvm.cls('android.webkit.WebViewClient'),
      fields: {
        id: 'int',
        mediaDir: 'java.lang.String',
      },
      methods: {
        shouldInterceptRequest: {
          params: ['android.webkit.WebView', 'android.webkit.WebResourceRequest'],
          returns: 'android.webkit.WebResourceResponse',
          body: inu.jvm.routine(function (_view: any, request: any) {
            try {
              const dir: any = (this as any).mediaDir
              const url = request !== null ? request.getUrl().toString() : ''
              if (dir !== null && url.startsWith(LOCAL_MEDIA_PREFIX)) {
                const name = url.substring(LOCAL_MEDIA_PREFIX_LEN)
                if (name.length() > 0 && !name.contains('/') && !name.contains('\\') && !name.contains('..')) {
                  const file = new (FileCls as any)(dir, name)
                  if (file.exists() && file.isFile()) {
                    const lower = name.toLowerCase()
                    let mime = 'image/png'
                    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) mime = 'image/jpeg'
                    else if (lower.endsWith('.webp')) mime = 'image/webp'
                    else if (lower.endsWith('.gif')) mime = 'image/gif'
                    else if (lower.endsWith('.svg')) mime = 'image/svg+xml'
                    return new (WebResourceResponseCls as any)(mime, null, new (FileInputStreamCls as any)(file))
                  }
                }
              }
            } catch {
            }
            return new (WebResourceResponseCls as any)('text/plain', 'utf-8', new (ByteArrayInputStreamCls as any)(emptyBytes))
          }),
        },
        shouldOverrideUrlLoading: {
          params: ['android.webkit.WebView', 'android.webkit.WebResourceRequest'],
          returns: 'boolean',
          body: (self, _view, request) => {
            try {
              const url = String((request as JavaObject)?.call('getUrl')?.call('toString') || '')
              if (!url || url === 'about:blank' || url.startsWith(LOCAL_ORIGIN)) return false

              const cb = webClientCallbacks.get(Number(self.getField('id')))
              if (cb?.isClosed()) return true

              if (SAFE_EXTERNAL_URL.test(url) && cb) {
                showActionListDialog(
                  cb.activity,
                  t('security.externalLinkTitle'),
                  [
                    { label: t('common.open'), action: () => openUrlSafely(url) },
                    { label: t('common.cancel'), action: () => { } },
                  ],
                  {
                    message: t('security.externalLinkMessage', { url }),
                    themeIndex: cb.themeIndex(),
                    density: cb.density(),
                    isClosed: cb.isClosed,
                  }
                )
              }
            } catch (err) {
              console.error('[DocViewer] shouldOverrideUrlLoading error:', err)
            }
            return true
          },
        },
      },
    })
  }
  return webViewClientClass
}

export class WebViewController {
  private activity: JavaObject
  private isClosed: () => boolean
  private options: WebViewControllerOptions
  private clientId: number | null = null
  private webViewClient: JavaObject | null = null

  public webView: JavaObject | null = null
  public rawDocumentHtml: string | null = null
  public isJsAllowed = false
  public webZoom = 100

  constructor(
    activity: JavaObject,
    isClosed: () => boolean = () => false,
    options: WebViewControllerOptions = {}
  ) {
    this.activity = activity
    this.isClosed = isClosed
    this.options = options
  }

  public createWebView(): JavaObject {
    const wv = new (inu.jvm.cls('android.webkit.WebView'))(this.activity)
    this.webView = wv

    const s = wv.call('getSettings') as JavaObject
    s.call('setJavaScriptEnabled', false)
    s.call('setBlockNetworkLoads', true)
    s.call('setAllowFileAccess', false)
    s.call('setAllowContentAccess', false)
    try {
      s.call('setAllowFileAccessFromFileURLs', false)
      s.call('setAllowUniversalAccessFromFileURLs', false)
      s.call('setGeolocationEnabled', false)
      s.call('setSaveFormData', false)
      s.call('setSupportZoom', true)
      s.call('setBuiltInZoomControls', true)
      s.call('setDisplayZoomControls', false)
    } catch { }

    const id = nextClientId++
    this.clientId = id

    const chromeClient = new (getWebChromeClientClass())()
    chromeClient.setField('id', id)
    chromeCallbacks.set(id, {
      onAlert: (message, result) => {
        if (this.isClosed()) {
          try { result.call('confirm') } catch { }
          return
        }
        let done = false
        showJsAlertDialog(this.activity, message, () => {
          if (done) return
          done = true
          try { result.call('confirm') } catch { }
        })
      },
      onConfirm: (message, result) => {
        if (this.isClosed()) {
          try { result.call('cancel') } catch { }
          return
        }
        let done = false
        showJsConfirmDialog(this.activity, message, (confirmed) => {
          if (done) return
          done = true
          try {
            if (confirmed) result.call('confirm')
            else result.call('cancel')
          } catch { }
        })
      },
      onPrompt: (message, defaultValue, result) => {
        if (this.isClosed()) {
          try { result.call('cancel') } catch { }
          return
        }
        let done = false
        showJsPromptDialog(
          this.activity,
          message,
          defaultValue,
          (val) => {
            if (done) return
            done = true
            try {
              if (val !== null) result.call('confirm', val)
              else result.call('cancel')
            } catch { }
          },
          { isClosed: this.isClosed }
        )
      },
    })
    wv.call('setWebChromeClient', chromeClient)

    const wvClient = new (getWebViewClientClass())()
    wvClient.setField('id', id)
    wvClient.setField('mediaDir', null)
    this.webViewClient = wvClient
    webClientCallbacks.set(id, {
      activity: this.activity,
      isClosed: this.isClosed,
      themeIndex: () => this.options.themeIndex?.() ?? 0,
      density: () => this.options.density?.() ?? 1,
    })
    wv.call('setWebViewClient', wvClient)

    return wv
  }

  public loadHtml(html: string, enableJs: boolean, options?: { mediaDir?: string | null }): void {
    if (this.isClosed() || !this.webView) return

    try {
      const MAX_BRIDGE_STRING_BYTES = 1040000
      let safeHtml = html
      if (safeHtml.length > MAX_BRIDGE_STRING_BYTES) {
        console.warn(`[DocViewer] HTML length (${safeHtml.length} bytes) exceeds bridge limit, truncating safely`)
        safeHtml = safeHtml.slice(0, MAX_BRIDGE_STRING_BYTES - 200) + '</div></body></html>'
      }

      const mediaDir = options?.mediaDir ?? null
      this.webViewClient?.setField('mediaDir', mediaDir)

      const s = this.webView.call('getSettings') as JavaObject
      s.call('setJavaScriptEnabled', enableJs)
      try {
        s.call('setJavaScriptCanOpenWindowsAutomatically', enableJs)
        s.call('setDomStorageEnabled', true)
      } catch { }
      s.call('setBlockNetworkLoads', !mediaDir)
      s.call('setAllowFileAccess', false)
      s.call('setAllowContentAccess', false)
      try {
        s.call('setAllowFileAccessFromFileURLs', false)
        s.call('setAllowUniversalAccessFromFileURLs', false)
        s.call('setGeolocationEnabled', false)
        s.call('setSaveFormData', false)
      } catch { }

      this.isJsAllowed = enableJs
      this.webView.call('loadDataWithBaseURL', mediaDir ? LOCAL_ORIGIN : null, safeHtml, 'text/html', 'utf-8', null)
    } catch (err) {
      console.error('[DocViewer] loadHtml error:', err)
      throw err
    }
  }

  public reloadWithSanitization(html: string, allowJs: boolean): void {
    this.rawDocumentHtml = html
    this.loadHtml(sanitizeHtml(html, { allowInlineScripts: allowJs }), allowJs)
  }

  public zoomIn(): void {
    if (!this.webView) return
    try {
      this.webView.call('zoomIn')
      this.webZoom = Math.min(300, this.webZoom + 20)
    } catch { }
  }

  public zoomOut(): void {
    if (!this.webView) return
    try {
      this.webView.call('zoomOut')
      this.webZoom = Math.max(50, this.webZoom - 20)
    } catch { }
  }

  public dispose(): void {
    if (this.clientId !== null) {
      chromeCallbacks.delete(this.clientId)
      webClientCallbacks.delete(this.clientId)
      this.clientId = null
    }
    if (this.webViewClient) {
      try { this.webViewClient.setField('mediaDir', null) } catch { }
      this.webViewClient = null
    }
    if (this.webView) {
      try {
        this.webView.call('stopLoading')
        this.webView.call('setWebChromeClient', null)
        this.webView.call('setWebViewClient', null)
        this.webView.call('loadUrl', 'about:blank')
        this.webView.call('destroy')
      } catch { }
      this.webView = null
    }
    this.rawDocumentHtml = null
  }
}
