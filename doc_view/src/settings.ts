import type { DocViewerSettings, FormatCategory, LanguageSetting } from './types.js'
import { t, setLanguage } from './i18n/index.js'

export const DEFAULT_SETTINGS: DocViewerSettings = {
  pdf: true,
  docs: true,
  books: true,
  text: true,
  web: true,
  image: true,
  archive: true,

  invert: false,
  fitwidth: false,
  remember: true,
  volume: true,
  keepon: true,
  wrap: true,
  prettyjson: true,
  csv_table: true,

  theme: 0,
  font: 0,
  text_size: 15,
  language: 'system',
  history: '{}',
}

const STORAGE_PREFIX = 'doc_view:'

type BooleanSettingKey = Exclude<{
  [K in keyof DocViewerSettings]: DocViewerSettings[K] extends boolean ? K : never
}[keyof DocViewerSettings], undefined>

function parseVal<K extends keyof DocViewerSettings>(key: K, str: string | null): DocViewerSettings[K] {
  const def = DEFAULT_SETTINGS[key]
  if (str === null || str === undefined) return def
  if (typeof def === 'boolean') return (str === '1' || str === 'true') as DocViewerSettings[K]
  if (typeof def === 'number') {
    const n = Number(str)
    return (!isNaN(n) ? n : def) as DocViewerSettings[K]
  }
  return str as DocViewerSettings[K]
}

class SettingsManager {
  private cache: DocViewerSettings = { ...DEFAULT_SETTINGS }
  private db: inu.sqlite.Database | null = null

  constructor() {
    try {
      if (typeof inu !== 'undefined' && inu.sqlite?.open) {
        this.db = inu.sqlite.open()
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS reading_history (file_path TEXT PRIMARY KEY, page INTEGER NOT NULL, total INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        `)
      }
    } catch (e) {
      console.warn('[DocViewer] SQLite init failed:', e)
    }
    this.load()
  }

  private readLegacyLocalStorage(): Partial<Record<keyof DocViewerSettings, string>> {
    const found: Partial<Record<keyof DocViewerSettings, string>> = {}
    if (typeof localStorage === 'undefined') return found
    try {
      const legacy = localStorage.getItem('doc_viewer_settings')
      if (legacy) {
        const obj = JSON.parse(legacy)
        for (const k of Object.keys(DEFAULT_SETTINGS) as Array<keyof DocViewerSettings>) {
          if (k in obj) found[k] = String(obj[k])
        }
        localStorage.removeItem('doc_viewer_settings')
      }
      for (const k of Object.keys(DEFAULT_SETTINGS) as Array<keyof DocViewerSettings>) {
        const item = localStorage.getItem(STORAGE_PREFIX + k) ?? localStorage.getItem(k)
        if (item !== null) found[k] = item
      }
    } catch { }
    return found
  }

  load(): void {
    try {
      const cache = this.cache as Record<string, any>
      if (this.db) {
        const rows = this.db.prepare<{ key: string; value: string }>('SELECT key, value FROM settings').all()
        if (rows.length > 0) {
          for (const row of rows) {
            const k = row.key as keyof DocViewerSettings
            if (k in DEFAULT_SETTINGS) cache[k] = parseVal(k, row.value)
          }
          return
        }
        const legacy = this.readLegacyLocalStorage()
        for (const [k, raw] of Object.entries(legacy) as Array<[keyof DocViewerSettings, string]>) {
          cache[k] = parseVal(k, raw)
          this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, raw)
        }
        return
      }

      const stored = this.readLegacyLocalStorage()
      for (const [k, raw] of Object.entries(stored) as Array<[keyof DocViewerSettings, string]>) {
        cache[k] = parseVal(k, raw)
      }
    } catch { }
  }

  get<K extends keyof DocViewerSettings>(key: K): DocViewerSettings[K] {
    return this.cache[key] ?? DEFAULT_SETTINGS[key]
  }

  set<K extends keyof DocViewerSettings>(key: K, value: DocViewerSettings[K]): void {
    this.cache[key] = value
    const strVal = typeof value === 'boolean' ? (value ? '1' : '0') : String(value)

    if (this.db) {
      try {
        this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, strVal)
        return
      } catch { }
    }

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_PREFIX + key, strVal)
      } catch { }
    }
  }

  isCategoryEnabled(cat: FormatCategory): boolean {
    return Boolean(this.cache[cat])
  }

  getReadingPosition(filePath: string): number | undefined {
    try {
      const row = this.db?.prepare<{ page: number }>('SELECT page FROM reading_history WHERE file_path = ?').get(filePath)
      if (row && typeof row.page === 'number') return row.page
    } catch { }

    try {
      const hist = JSON.parse(this.cache.history || '{}')
      const item = hist[filePath]
      if (item && typeof item.page === 'number') {
        this.db?.prepare('INSERT OR REPLACE INTO reading_history (file_path, page, total, updated_at) VALUES (?, ?, ?, ?)').run(
          filePath,
          item.page,
          item.total || 0,
          item.ts || Date.now()
        )
        return item.page
      }
    } catch { }
    return undefined
  }

  saveReadingPosition(filePath: string, page: number, total: number): void {
    if (this.db) {
      try {
        this.db.prepare('INSERT OR REPLACE INTO reading_history (file_path, page, total, updated_at) VALUES (?, ?, ?, ?)').run(
          filePath,
          page,
          total,
          Date.now()
        )
        return
      } catch { }
    }

    try {
      const hist = JSON.parse(this.cache.history || '{}')
      hist[filePath] = { page, total, ts: Date.now() }
      this.set('history', JSON.stringify(hist))
    } catch { }
  }
}

export function getPluginVersion(): string {
  try {
    if (typeof inu !== 'undefined') {
      const header = inu?.info?.()?.header
      const v = header?.['version']?.[0] || header?.['@version']?.[0]
      if (v && v.trim()) return v.trim()
      const pluginObj = (inu as any).plugin
      if (pluginObj?.version) return String(pluginObj.version).trim()
      const manifest = (inu as any).manifest
      if (manifest?.version) return String(manifest.version).trim()
    }
  } catch { }
  return 'unknown'
}

export const GITHUB_REPO_URL = 'https://github.com/nixxoq/inugram_plugins'
export const TELEGRAM_CHANNEL_URL = 'https://t.me/inu_nixxoq'

export function openUrlSafely(targetUrl: string): void {
  try {
    if (typeof inu !== 'undefined' && typeof inu?.openUrl === 'function') {
      inu.openUrl(targetUrl)
      return
    }
  } catch { }

  try {
    const IntentCls = inu.jvm.cls('android.content.Intent')
    const uri = inu.jvm.cls('android.net.Uri').callStatic('parse', targetUrl)
    const intent = new IntentCls(String(IntentCls.getStaticField('ACTION_VIEW')), uri)
    intent.call('addFlags', Number(IntentCls.getStaticField('FLAG_ACTIVITY_NEW_TASK')))
    const appCtx = inu.jvm.cls('org.telegram.messenger.ApplicationLoader').getStaticField('applicationContext') as JavaObject
    appCtx.call('startActivity', intent)
  } catch { }
}

export const settings = new SettingsManager()

export function createSettingsPage(): inu.ui.UIPage {
  let page: inu.ui.UIPage | null = null
  const LANG_OPTIONS: LanguageSetting[] = ['system', 'en', 'ru']

  const checkItem = (id: string, key: BooleanSettingKey, text: string) =>
    inu.ui.check({
      id,
      text,
      checked: Boolean(settings.get(key)),
      onChange: (v) => {
        settings.set(key, v)
        page?.invalidate()
      },
    })

  page = inu.ui.settingsPage({
    title: t('settings.title'),
    items: () => {
      const selectedLangIdx = Math.max(0, LANG_OPTIONS.indexOf(settings.get('language') || 'system'))

      return [
        inu.ui.button({
          id: 'pref_telegram_channel',
          text: t('settings.telegramChannel'),
          subtitle: '@inu_nixxoq',
          icon: inu.android?.resourceIcon ? inu.android.resourceIcon('msg_channel') : inu.icons?.common?.('channel'),
          onClick: () => openUrlSafely(TELEGRAM_CHANNEL_URL),
        }),
        inu.ui.button({
          id: 'pref_github_repo',
          text: t('settings.githubRepo'),
          icon: inu.android?.resourceIcon ? inu.android.resourceIcon('msg_link') : inu.icons?.common?.('link'),
          onClick: () => openUrlSafely(GITHUB_REPO_URL),
        }),

        inu.ui.header(t('settings.language')),
        inu.ui.select({
          id: 'pref_language',
          text: t('settings.language'),
          items: [t('settings.languageSystem'), t('settings.languageEn'), t('settings.languageRu')],
          selected: selectedLangIdx,
          onChange: (idx) => {
            const chosen = LANG_OPTIONS[idx] || 'system'
            settings.set('language', chosen)
            setLanguage(chosen)
            page?.invalidate()
          },
        }),

        inu.ui.header(t('settings.formatsHeader')),
        checkItem('fmt_pdf', 'pdf', 'PDF'),
        checkItem('fmt_docs', 'docs', 'DOC, DOCX, XLSX, PPTX, ODF, RTF, EML'),
        checkItem('fmt_books', 'books', t('settings.formatBooks')),
        checkItem('fmt_text', 'text', 'Text, Code, JSON, CSV, Jupyter'),
        checkItem('fmt_web', 'web', 'Markdown, HTML, SVG'),
        checkItem('fmt_image', 'image', t('settings.formatImages')),
        checkItem('fmt_archive', 'archive', t('settings.formatArchives')),

        inu.ui.header(t('settings.viewingHeader')),
        checkItem('pref_invert', 'invert', t('settings.nightMode')),
        checkItem('pref_fitwidth', 'fitwidth', t('settings.fitWidth')),
        checkItem('pref_remember', 'remember', t('settings.rememberPage')),
        checkItem('pref_volume', 'volume', t('settings.volumePaging')),
        checkItem('pref_keepon', 'keepon', t('settings.keepScreenOn')),
        checkItem('pref_wrap', 'wrap', t('settings.wordWrap')),
        checkItem('pref_prettyjson', 'prettyjson', t('settings.prettyJson')),
        checkItem('pref_csv_table', 'csv_table', t('settings.csvAsTable')),

        inu.ui.separator(t('settings.versionFooter', { version: getPluginVersion() })),
      ]
    },
  })

  return page
}
