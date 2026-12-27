import {
  type ARTIFACT_FORMATS,
  blockList,
  decodeEntities,
  htmlBlocks,
  type TextBlock,
} from '@software-factory/contract'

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

/** Marks of one block, one picture and the parts of their data in the rendered string; no text of a document holds them. */
const OPEN = '\u0002'
const CLOSE = '\u0003'
const PART = '\u0004'
const BLOCK_MARK = new RegExp(`([${OPEN}${CLOSE}])`)

const marked = (...parts: string[]): string => `${OPEN}${parts.join(PART)}${CLOSE}`

/** A Markdown source as the page shows it, block by block: the same renderer and the same words as `readableText`. */
function markdownBlocks(content: string): TextBlock[] {
  const as = (kind: TextBlock['kind']) => (children: string) => marked(kind, '0', shown(children))
  const rendered = Bun.markdown
    .render(
      content.replace(new RegExp(`[${RAW}${OPEN}${CLOSE}${PART}]`, 'g'), ''),
      {
        heading: (children: string, { level }: { level: number }) => marked('heading', String(level), shown(children)),
        paragraph: as('paragraph'),
        blockquote: (children: string) => children,
        code: as('code'),
        codespan: shown,
        list: (children: string) => children,
        listItem: as('item'),
        table: (children: string) => children,
        thead: (children: string) => children,
        tbody: (children: string) => children,
        tr: as('row'),
        th: (children: string) => ` ${children} `,
        td: (children: string) => ` ${children} `,
        hr: () => ' ',
        strong: inline,
        emphasis: inline,
        strikethrough: inline,
        link: inline,
        image: (alt: string, { src }: { src: string }) => marked('picture', src, alt),
        html: detailsWords,
        text: (piece: string) => (RAW_TAG.test(piece) ? `${RAW}${piece}${RAW}` : piece),
      },
      { tables: true, strikethrough: true, tasklists: true, autolinks: true },
    )
    .replace(new RegExp(`${RAW}[^${RAW}]*${RAW}`, 'g'), '')

  const list = blockList()
  /** the blocks open around the text: a parent's words before a child are a block of their own, in order */
  const open: { kind: TextBlock['kind']; data: string; text: string }[] = []
  let loose = ''
  const flush = () => {
    const at = open.at(-1)
    if (!at) {
      list.text('paragraph', loose)
      loose = ''
    } else if (at.kind !== 'picture') {
      // a paragraph in a list item is the item's line
      const kind = at.kind === 'paragraph' && open.at(-2)?.kind === 'item' ? 'item' : at.kind
      list.text(kind, at.text, Number(at.data))
      at.text = ''
    }
  }
  for (const piece of rendered.split(BLOCK_MARK)) {
    if (piece === OPEN) {
      flush()
      open.push({ kind: 'paragraph', data: '', text: '' })
    } else if (piece === CLOSE) {
      const at = open.at(-1)
      if (at?.kind === 'picture') list.picture(at.data, at.text)
      else flush()
      open.pop()
    } else {
      const at = open.at(-1)
      if (!at) loose += piece
      else if (at.data === '' && piece.includes(PART)) {
        const [kind = '', data = '', ...rest] = piece.split(PART)
        at.kind = kind as TextBlock['kind']
        at.data = data
        at.text = rest.join(' ')
      } else at.text += piece
    }
  }
  flush()
  return list.blocks
}

/** The blocks of a document's text, in the order they show. */
export function readableBlocks(content: string, format: (typeof ARTIFACT_FORMATS)[number]): TextBlock[] {
  return format === 'html' ? htmlBlocks(content) : markdownBlocks(content)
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
