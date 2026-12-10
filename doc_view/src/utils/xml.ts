import { XMLParser, type X2jOptions } from 'fast-xml-parser'

export function createXmlParser(overrides?: Partial<X2jOptions>): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    trimValues: false,
    ...overrides,
  })
}

export function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return []
  return Array.isArray(val) ? val : [val]
}

export function extractXmlText(node: unknown): string {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  const text = (node as Record<string, unknown>)['#text']
  return text !== undefined ? String(text) : ''
}
