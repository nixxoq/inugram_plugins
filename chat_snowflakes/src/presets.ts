export const PRESET_IDS = [
  'stock',
  'star',
  'crystal',
  'heart',
  'lightning',
  'custom',
] as const

export type PresetId = (typeof PRESET_IDS)[number]

export const DEFAULT_CUSTOM_SYMBOL = '⚡'

export interface ResolvedParticleSpec {
  readonly kind: 'stock' | 'glyph'
  readonly symbol: string
}

const PRESET_GLYPHS: Record<Exclude<PresetId, 'stock' | 'custom'>, string> = {
  star: '✦',
  crystal: '❄',
  heart: '♥',
  lightning: '⚡',
}

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === 'string' && (PRESET_IDS as readonly string[]).includes(value)
}

function takeFirstGraphemeFallback(input: string): string {
  const chars = Array.from(input)
  if (chars.length === 0) return ''

  let out = chars[0]!
  let i = 1
  while (i < chars.length) {
    const cp = chars[i]!.codePointAt(0)!
    // Variation selectors, combining marks, skin tone modifiers, keycap
    const isModifier =
      cp === 0xFE0E ||
      cp === 0xFE0F ||
      cp === 0x20E3 ||
      (cp >= 0x1F3FB && cp <= 0x1F3FF) ||
      (cp >= 0x0300 && cp <= 0x036F)

    if (isModifier) {
      out += chars[i]!
      i++
      continue
    }
    // Zero-Width Joiner sequence
    if (cp === 0x200D && i + 1 < chars.length) {
      out += chars[i]! + chars[i + 1]!
      i += 2
      continue
    }
    // Regional indicator pair (flags)
    const firstCp = out.codePointAt(0)!
    if (firstCp >= 0x1F1E6 && firstCp <= 0x1F1FF && cp >= 0x1F1E6 && cp <= 0x1F1FF && out.length <= 2) {
      out += chars[i]!
      i++
      continue
    }
    break
  }
  return out
}

/**
 * Trims whitespace and extracts a single visible symbol / emoji grapheme cluster.
 */
export function normalizeCustomSymbol(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''

  const IntlAny = typeof Intl !== 'undefined'
    ? (Intl as unknown as {
        Segmenter?: new (locales?: string, options?: { granularity: 'grapheme' }) => {
          segment(input: string): Iterable<{ segment: string }>
        }
      })
    : undefined

  if (typeof IntlAny?.Segmenter === 'function') {
    try {
      const seg = new IntlAny.Segmenter(undefined, { granularity: 'grapheme' })
      for (const part of seg.segment(trimmed)) {
        if (part.segment) return part.segment
      }
    } catch {
      // Fall through to manual grapheme extraction
    }
  }

  return takeFirstGraphemeFallback(trimmed)
}

export function resolveParticleSpec(style: PresetId, customSymbol: string): ResolvedParticleSpec {
  if (style === 'stock') {
    return { kind: 'stock', symbol: '' }
  }
  if (style === 'custom') {
    const normalized = normalizeCustomSymbol(customSymbol) || DEFAULT_CUSTOM_SYMBOL
    return { kind: 'glyph', symbol: normalized }
  }
  return { kind: 'glyph', symbol: PRESET_GLYPHS[style] }
}
