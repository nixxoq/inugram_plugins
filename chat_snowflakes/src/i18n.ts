export interface Strings {
  settingsTitle: string
  zonesHeader: string
  zoneChat: string
  zoneChatSub: string
  zoneHeader: string
  zoneHeaderSub: string
  zoneDrawer: string
  zoneDrawerSub: string
  appearanceHeader: string
  styleTitle: string
  presetStock: string
  presetStar: string
  presetCrystal: string
  presetHeart: string
  presetLightning: string
  presetCustom: string
  customSymbolTitle: string
  customSymbolSubtitle: string
  customSymbolPromptTitle: string
  customSymbolPromptHint: string
  customSymbolEmptyToast: string
  footerNote: string
}

const EN: Strings = {
  settingsTitle: 'Chat Snowflakes',
  zonesHeader: 'Where to show',
  zoneChat: 'Chat background',
  zoneChatSub: 'Falling particles over chat wallpapers',
  zoneHeader: 'Chat list header',
  zoneHeaderSub: 'ActionBar snow without holiday title icon',
  zoneDrawer: 'Side drawer header',
  zoneDrawerSub: 'Snow over the navigation drawer profile header',
  appearanceHeader: 'Appearance',
  styleTitle: 'Particle style',
  presetStock: 'Stock snowflake',
  presetStar: 'Star (✦)',
  presetCrystal: 'Crystal (❄)',
  presetHeart: 'Heart (♥)',
  presetLightning: 'Lightning (⚡)',
  presetCustom: 'Custom symbol',
  customSymbolTitle: 'Custom symbol',
  customSymbolSubtitle: 'Any single character or emoji (e.g. ⚡)',
  customSymbolPromptTitle: 'Enter a symbol or emoji',
  customSymbolPromptHint: '⚡',
  customSymbolEmptyToast: 'Enter at least one symbol',
  footerNote: 'Changes apply immediately. Ambient spark dots are kept for all styles, and the effect pauses automatically when Power Saving mode is active.',
}

const RU: Strings = {
  settingsTitle: 'Снежинки в чате',
  zonesHeader: 'Где показывать',
  zoneChat: 'Фон чата',
  zoneChatSub: 'Падающие частицы поверх обоев чата',
  zoneHeader: 'Шапка списка чатов',
  zoneHeaderSub: 'Снег в ActionBar без праздничной иконки',
  zoneDrawer: 'Шапка бокового меню',
  zoneDrawerSub: 'Снег в шапке профиля в боковом меню',
  appearanceHeader: 'Внешний вид',
  styleTitle: 'Стиль частиц',
  presetStock: 'Стоковая снежинка',
  presetStar: 'Звёздочка (✦)',
  presetCrystal: 'Кристалл (❄)',
  presetHeart: 'Сердечко (♥)',
  presetLightning: 'Молния (⚡)',
  presetCustom: 'Свой символ',
  customSymbolTitle: 'Свой символ',
  customSymbolSubtitle: 'Любой символ или эмодзи (например, ⚡)',
  customSymbolPromptTitle: 'Введите символ или эмодзи',
  customSymbolPromptHint: '⚡',
  customSymbolEmptyToast: 'Введите хотя бы один символ',
  footerNote: 'Изменения применяются сразу. Мелкие точки-искры сохраняются для всех стилей, а при активном режиме энергосбережения (Power Saving) анимация автоматически ставится на паузу.',
}

export function getStrings(): Strings {
  const lang = inu.info().language.toLowerCase()
  return lang.startsWith('ru') ? RU : EN
}
