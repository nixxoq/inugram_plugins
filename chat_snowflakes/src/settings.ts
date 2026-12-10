import { getStrings } from './i18n.js'
import {
  DEFAULT_CUSTOM_SYMBOL,
  isPresetId,
  normalizeCustomSymbol,
  PRESET_IDS,
  type PresetId,
} from './presets.js'

export interface SnowflakesSettings {
  chat: boolean
  header: boolean
  drawer: boolean
  style: PresetId
  customSymbol: string
}

export const DEFAULT_SETTINGS: Readonly<SnowflakesSettings> = {
  chat: true,
  header: false,
  drawer: false,
  style: 'stock',
  customSymbol: DEFAULT_CUSTOM_SYMBOL,
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const KEYS = {
  chat: 'zone.chat',
  header: 'zone.header',
  drawer: 'zone.drawer',
  style: 'particle.style',
  customSymbol: 'particle.customSymbol',
} as const

function readBool(storage: StorageLike, key: string, fallback: boolean): boolean {
  const raw = storage.getItem(key)
  if (raw === null) return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'boolean' ? parsed : fallback
  } catch {
    return fallback
  }
}

function readString(storage: StorageLike, key: string, fallback: string): string {
  const raw = storage.getItem(key)
  if (raw === null) return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'string' ? parsed : fallback
  } catch {
    return raw || fallback
  }
}

export interface SettingsStore {
  get(): SnowflakesSettings
  update(patch: Partial<SnowflakesSettings>): SnowflakesSettings
}

export function createSettingsStore(storage: StorageLike): SettingsStore {
  const storedStyle = readString(storage, KEYS.style, DEFAULT_SETTINGS.style)
  const storedCustom = normalizeCustomSymbol(readString(storage, KEYS.customSymbol, DEFAULT_SETTINGS.customSymbol))

  let current: SnowflakesSettings = {
    chat: readBool(storage, KEYS.chat, DEFAULT_SETTINGS.chat),
    header: readBool(storage, KEYS.header, DEFAULT_SETTINGS.header),
    drawer: readBool(storage, KEYS.drawer, DEFAULT_SETTINGS.drawer),
    style: isPresetId(storedStyle) ? storedStyle : DEFAULT_SETTINGS.style,
    customSymbol: storedCustom || DEFAULT_SETTINGS.customSymbol,
  }

  return {
    get(): SnowflakesSettings {
      return { ...current }
    },
    update(patch: Partial<SnowflakesSettings>): SnowflakesSettings {
      const next: SnowflakesSettings = { ...current }

      if (typeof patch.chat === 'boolean') {
        next.chat = patch.chat
        storage.setItem(KEYS.chat, JSON.stringify(next.chat))
      }
      if (typeof patch.header === 'boolean') {
        next.header = patch.header
        storage.setItem(KEYS.header, JSON.stringify(next.header))
      }
      if (typeof patch.drawer === 'boolean') {
        next.drawer = patch.drawer
        storage.setItem(KEYS.drawer, JSON.stringify(next.drawer))
      }
      if (patch.style !== undefined && isPresetId(patch.style)) {
        next.style = patch.style
        storage.setItem(KEYS.style, JSON.stringify(next.style))
      }
      if (typeof patch.customSymbol === 'string') {
        const normalized = normalizeCustomSymbol(patch.customSymbol)
        if (normalized) {
          next.customSymbol = normalized
          storage.setItem(KEYS.customSymbol, JSON.stringify(next.customSymbol))
        }
      }

      current = next
      return { ...current }
    },
  }
}

export function createSettingsPage(
  store: SettingsStore,
  onSettingsChanged: (settings: SnowflakesSettings) => void,
): inu.ui.UIPage {
  const s = getStrings()
  const presetLabels: string[] = [
    s.presetStock,
    s.presetStar,
    s.presetCrystal,
    s.presetHeart,
    s.presetLightning,
    s.presetCustom,
  ]

  let page: inu.ui.UIPage | null = null

  const applyPatch = (patch: Partial<SnowflakesSettings>): void => {
    const next = store.update(patch)
    onSettingsChanged(next)
  }

  const openCustomSymbolPrompt = async (): Promise<void> => {
    const cur = store.get()
    const entered = await inu.ui.prompt({
      title: s.customSymbolPromptTitle,
      hint: s.customSymbolPromptHint,
      value: cur.customSymbol,
    })
    if (entered === null) return

    const normalized = normalizeCustomSymbol(entered)
    if (!normalized) {
      inu.ui.toast(s.customSymbolEmptyToast)
      return
    }
    applyPatch({ style: 'custom', customSymbol: normalized })
    page?.invalidate()
  }

  page = inu.ui.settingsPage({
    title: s.settingsTitle,
    items: () => {
      const cfg = store.get()
      const selectedIdx = Math.max(0, PRESET_IDS.indexOf(cfg.style))

      const rows: inu.UIElement[] = [
        inu.ui.header(s.zonesHeader),
        inu.ui.check({
          id: 'zone_chat',
          text: s.zoneChat,
          subtitle: s.zoneChatSub,
          icon: inu.icons.common('star'),
          checked: cfg.chat,
          onChange: (checked) => applyPatch({ chat: checked }),
        }),
        inu.ui.check({
          id: 'zone_header',
          text: s.zoneHeader,
          subtitle: s.zoneHeaderSub,
          icon: inu.icons.common('pin'),
          checked: cfg.header,
          onChange: (checked) => applyPatch({ header: checked }),
        }),
        inu.ui.check({
          id: 'zone_drawer',
          text: s.zoneDrawer,
          subtitle: s.zoneDrawerSub,
          icon: inu.icons.common('user'),
          checked: cfg.drawer,
          onChange: (checked) => applyPatch({ drawer: checked }),
        }),
        inu.ui.separator(),
        inu.ui.header(s.appearanceHeader),
        inu.ui.select({
          id: 'particle_style',
          text: s.styleTitle,
          icon: inu.icons.common('settings'),
          items: presetLabels,
          selected: selectedIdx,
          onChange: (idx) => {
            const preset = PRESET_IDS[idx] ?? 'stock'
            applyPatch({ style: preset })
          },
        }),
      ]

      if (cfg.style === 'custom') {
        rows.push(
          inu.ui.button({
            id: 'custom_symbol_btn',
            text: s.customSymbolTitle,
            subtitle: s.customSymbolSubtitle,
            icon: inu.icons.common('edit'),
            value: cfg.customSymbol,
            onClick: () => {
              openCustomSymbolPrompt().catch((err) => {
                console.error('[ChatSnowflakes] Prompt failed:', err)
              })
            },
          }),
        )
      }

      rows.push(inu.ui.separator(s.footerNote))
      return rows
    },
  })

  return page
}
