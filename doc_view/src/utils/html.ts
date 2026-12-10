export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

export function sanitizeSafeUrl(url: string): string {
  const clean = url.trim()
  const lower = clean.toLowerCase()
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:')) {
    return escapeHtml(clean)
  }
  return '#'
}

const PLAIN_URL_RE = /https?:\/\/[^\s<>"'`]+/gi

export function linkifyText(rawText: string, linkClass: string, targetBlank = false): string {
  if (!rawText) return ''
  PLAIN_URL_RE.lastIndex = 0
  let out = ''
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = PLAIN_URL_RE.exec(rawText)) !== null) {
    const start = match.index
    if (start > lastIndex) out += escapeHtml(rawText.slice(lastIndex, start))

    let url = match[0]
    let trailing = ''
    while (url.length > 0) {
      const ch = url[url.length - 1]
      if (ch === '.' || ch === ',' || ch === ';' || ch === ':' || ch === '!' || ch === '?') {
        trailing = ch + trailing
        url = url.slice(0, -1)
        continue
      }
      if (ch === ')' || ch === ']' || ch === '}') {
        const open = ch === ')' ? '(' : ch === ']' ? '[' : '{'
        const opens = url.split(open).length - 1
        const closes = url.split(ch).length - 1
        if (closes > opens) {
          trailing = ch + trailing
          url = url.slice(0, -1)
          continue
        }
      }
      break
    }

    const safe = sanitizeSafeUrl(url)
    if (safe !== '#') {
      const targetAttr = targetBlank ? ' target="_blank"' : ''
      out += `<a href="${safe}" class="${linkClass}"${targetAttr}>${escapeHtml(url)}</a>`
    } else {
      out += escapeHtml(url)
    }
    if (trailing) out += escapeHtml(trailing)
    lastIndex = start + match[0].length
  }

  if (lastIndex < rawText.length) out += escapeHtml(rawText.slice(lastIndex))
  return out
}

export function stripHtml(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<h[1-6][^>]*>/gi, '\n\n# ')
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}