import { type ARTIFACT_FORMATS, decodeEntities } from '@software-factory/contract'

/** Tags that sit inside a line of text: a browser shows `<code>make</code>,` as `make,`, so they leave no space behind. */
const INLINE_TAGS =
  'a|abbr|b|bdi|bdo|cite|code|data|dfn|em|i|kbd|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|del|ins'

/** A tag or comment written into a Markdown source arrives as one piece of text; a literal `<` arrives alone. */
const RAW_TAG = /^<(?:\/?[a-z][^<>]*|!--[\s\S]*?--)>$/i
/** Around a raw tag until it is known whether it stands in code, where the page shows it. */
const RAW = '\u0001'
/** A space on both sides: a nested list follows its parent item's words with nothing between. */
const block = (children: string): string => ` ${children} `
const inline = (children: string): string => children
const shown = (children: string): string => children.replaceAll(RAW, '')
/** The page drops a block of raw HTML, but for `details` and `summary`, whose words it shows. */
const detailsWords = (html: string): string =>
  /<\/?(?:details|summary)\b/i.test(html) ? block(html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, ' ')) : ' '

/**
 * A Markdown source as the page shows it, by the CommonMark renderer: what it shows as written (code, an unpaired mark, an
 * underscore inside a word) stays as written, so a passage cut from here is found on the page. Raw HTML is dropped, as the
 * page drops it.
 */
function markdownText(content: string): string {
  return Bun.markdown
    .render(
      content,
      {
        heading: block,
        paragraph: block,
        blockquote: block,
        code: (children: string) => block(shown(children)),
        codespan: shown,
        list: block,
        listItem: block,
        table: block,
        thead: block,
        tbody: block,
        tr: block,
        th: block,
        td: block,
        hr: () => ' ',
        strong: inline,
        emphasis: inline,
        strikethrough: inline,
        link: inline,
        image: () => '',
        html: detailsWords,
        text: (piece: string) => (RAW_TAG.test(piece) ? `${RAW}${piece}${RAW}` : piece),
      },
      { tables: true, strikethrough: true, tasklists: true, autolinks: true },
    )
    .replace(new RegExp(`${RAW}[^${RAW}]*${RAW}`, 'g'), '')
}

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
      : markdownText(content)
  return flat.replace(/\s+/g, ' ').trim()
}
