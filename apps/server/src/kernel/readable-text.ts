import { type ARTIFACT_FORMATS, decodeEntities } from '@software-factory/contract'

/** Tags that sit inside a line of text: a browser shows `<code>make</code>,` as `make,`, so they leave no space behind. */
const INLINE_TAGS =
  'a|abbr|b|bdi|bdo|cite|code|data|dfn|em|i|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|del|ins'

/**
 * The text a reader can select, as a plain line. HTML: without comments, scripts and styles; inline tags leave nothing,
 * every other tag a space; entities decoded. Markdown: without the marks that do not show (emphasis, headings, quotes,
 * links keep their text). Whitespace collapses. A quote is found in this text, so a quote taken from the rendered page
 * matches the source it came from.
 */
export function readableText(content: string, format: (typeof ARTIFACT_FORMATS)[number]): string {
  const flat =
    format === 'html'
      ? decodeEntities(
          content
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
            .replace(new RegExp(`</?(?:${INLINE_TAGS})\\b[^>]*>`, 'gi'), '')
            .replace(/<[^>]*>/g, ' '),
        )
      : decodeEntities(
          content
            .replace(/```[^\n]*\n?/g, ' ')
            // a table's rule row (`|-|:-:|`) shows nothing, and its cell borders are not text: cells read as separate words
            .replace(/^[ \t]*[|:\- \t]*\|[|:\- \t]*$/gm, ' ')
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
            // an autolink shows its address as the link text
            .replace(/<([a-z][a-z0-9+.-]*:[^>\s]+|[^>\s@]+@[^>\s]+)>/gi, '$1')
            // raw HTML in a source is dropped by the page: `a<br>b` reads `ab`
            .replace(/<\/?[a-z][^>\n]*>/gi, '')
            .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
            .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, '$1')
            .replace(/[*_`~|]/g, (mark) => (mark === '|' ? ' ' : '')),
        )
  return flat.replace(/\s+/g, ' ').trim()
}
