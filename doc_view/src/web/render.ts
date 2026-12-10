import { Marked, Renderer } from 'marked'
import { escapeHtml } from '../utils/html.js'

const SAFE_MD_URL = /^(https?:\/\/|mailto:|tg:\/\/|#)/i

const mdRenderer = new Renderer()

mdRenderer.link = function ({ href, title, tokens }) {
  const label = this.parser.parseInline(tokens)
  if (!href || !SAFE_MD_URL.test(href.trim())) return label
  const safeHref = escapeHtml(href.trim())
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
  return `<a href="${safeHref}"${titleAttr}>${label}</a>`
}

mdRenderer.image = function ({ href, text }) {
  if (href && /^data:image\//i.test(href.trim())) {
    return `<img src="${escapeHtml(href.trim())}" alt="${escapeHtml(text || '')}" style="max-width:100%;height:auto;" />`
  }
  return `<em>[${escapeHtml(text || 'image')}]</em>`
}

mdRenderer.html = function ({ text }) {
  return escapeHtml(text)
}

mdRenderer.table = function (token) {
  return `<div class="t">${Renderer.prototype.table.call(this, token)}</div>`
}

const markedInstance = new Marked({
  gfm: true,
  breaks: false,
  renderer: mdRenderer,
})

export interface WebTheme {
  bg: string
  fg: string
  alt: string
}

export function buildMarkdownHtml(text: string, theme: WebTheme): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const body = String(markedInstance.parse(normalized))

  const css = `
html, body { margin: 0; background: ${theme.bg}; color: ${theme.fg}; }
body { font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 18px; word-wrap: break-word; overflow-wrap: anywhere; }
h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.2em 0 .5em; }
h1, h2 { border-bottom: 1px solid ${theme.alt}; padding-bottom: .25em; }
a { color: #4da3ff; text-decoration: none; }
hr { border: 0; border-top: 1px solid ${theme.alt}; margin: 1.5em 0; }
code { background: ${theme.alt}; padding: .15em .35em; border-radius: 4px; font-family: monospace, monospace; font-size: .92em; }
pre { background: ${theme.alt}; padding: 14px; border-radius: 8px; overflow-x: auto; }
pre code { background: none; padding: 0; }
blockquote { margin: .8em 0; padding: 0 0 0 14px; border-left: 4px solid ${theme.alt}; opacity: .88; }
.t { overflow-x: auto; margin: 1em 0; }
table { border-collapse: collapse; width: 100%; }
td, th { border: 1px solid ${theme.alt}; padding: 8px 12px; }
th { background: ${theme.alt}; font-weight: bold; }
ul, ol { padding-left: 1.4em; }
li { margin: .25em 0; }
input[type="checkbox"] { margin-right: 6px; }
`

  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none';">
<style>${css}</style></head><body>${body}</body></html>`
}

export function buildSvgHtml(svgText: string): string {
  const svg = svgText.replace(/<\?xml.*?\?>|<!DOCTYPE[^>\[]*(\[[^\]]*\])?\s*>/gis, '').trim()

  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none';">
<style>
html, body { margin: 0; padding: 12px; background: #ffffff; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
svg { display: block; max-width: 100%; height: auto; margin: 0 auto; }
</style></head><body>${svg}</body></html>`
}
