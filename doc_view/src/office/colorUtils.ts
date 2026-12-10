import { createXmlParser } from '../utils/xml.js'

const xmlParser = createXmlParser({ processEntities: false })

export function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`
}

export function relativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex)
  if (!rgb) return 0
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function applyColorTransforms(
  hex: string,
  opts: { tint?: number; shade?: number; lumMod?: number; lumOff?: number }
): string {
  const rgb = parseHexRgb(hex)
  if (!rgb) return hex
  let [r, g, b] = rgb

  if (opts.shade !== undefined) {
    const f = Math.max(0, Math.min(1, opts.shade / 100000))
    r *= f
    g *= f
    b *= f
  }
  if (opts.tint !== undefined) {
    const f = Math.max(0, Math.min(1, opts.tint / 100000))
    r = r * f + 255 * (1 - f)
    g = g * f + 255 * (1 - f)
    b = b * f + 255 * (1 - f)
  }
  if (opts.lumMod !== undefined || opts.lumOff !== undefined) {
    const mod = opts.lumMod !== undefined ? opts.lumMod / 100000 : 1
    const off = opts.lumOff !== undefined ? (opts.lumOff / 100000) * 255 : 0
    r = r * mod + off
    g = g * mod + off
    b = b * mod + off
  }

  return rgbToHex(r, g, b)
}

export function adaptColorForTheme(hexColor: string | undefined, themeBgHex: string): string | undefined {
  if (!hexColor) return undefined
  const rgb = parseHexRgb(hexColor)
  if (!rgb) return hexColor

  const bgLum = relativeLuminance(themeBgHex)
  const colorLum = relativeLuminance(hexColor)
  const chroma = Math.max(...rgb) - Math.min(...rgb)

  if (bgLum < 0.2) {
    // Dark theme: neutral near-black text inherits theme.fg; dark saturated accents are lifted
    if (colorLum < 0.2 && chroma < 35) return undefined
    if (colorLum < 0.25) {
      let [r, g, b] = rgb
      for (let step = 0; step < 6; step++) {
        r = r + (255 - r) * 0.28
        g = g + (255 - g) * 0.28
        b = b + (255 - b) * 0.28
        const candidate = rgbToHex(r, g, b)
        if (relativeLuminance(candidate) >= 0.42) return candidate
      }
      return rgbToHex(r, g, b)
    }
    return hexColor
  }

  if (bgLum >= 0.5 && colorLum > 0.92 && chroma < 25) {
    return undefined
  }

  return hexColor
}

export function parseThemeColorScheme(themeXml: string | null): Map<string, string> {
  const map = new Map<string, string>()
  if (!themeXml) return map

  try {
    const parsed = xmlParser.parse(themeXml)
    const clrScheme = parsed?.theme?.themeElements?.clrScheme
    if (!clrScheme || typeof clrScheme !== 'object') return map

    for (const [key, val] of Object.entries(clrScheme)) {
      if (key.startsWith('@_') || !val || typeof val !== 'object') continue
      const node = val as Record<string, any>
      const rawHex = node.srgbClr?.['@_val'] || node.sysClr?.['@_lastClr']
      if (rawHex && /^[0-9a-fA-F]{6}$/.test(String(rawHex).trim())) {
        map.set(key, `#${String(rawHex).trim()}`)
      }
    }
  } catch { }

  return map
}
