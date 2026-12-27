/** A page's named entities: the common ones, and the Latin-1 block a page writes by name. */
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  middot: '\u00b7',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  rarr: '\u2192',
  larr: '\u2190',
  bull: '\u2022',
  copy: '\u00a9',
  laquo: '\u00ab',
  raquo: '\u00bb',
  times: '\u00d7',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  deg: '\u00b0',
  euro: '\u20ac',
  ne: '\u2260',
  le: '\u2264',
  ge: '\u2265',
  check: '\u2713',
  cross: '\u2717',
  trade: '\u2122',
  harr: '\u2194',
  uarr: '\u2191',
  darr: '\u2193',
  rArr: '\u21d2',
  hArr: '\u21d4',
  ...Object.fromEntries(
    // the Latin-1 block, U+00A0 to U+00FF in order: the accented letters and symbols a page writes by name
    (
      'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro ' +
      'para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil ' +
      'Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave ' +
      'Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml ' +
      'igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute ' +
      'thorn yuml'
    )
      .split(' ')
      .map((name, i) => [name, String.fromCharCode(0xa0 + i)])
      // `nbsp` stays the space it is shown as
      .filter(([name]) => name !== 'nbsp'),
  ),
}

/** An entity as the browser shows it: named (the common ones), decimal or hex; anything else stays as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (entity, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? entity
    const code = dec ? Number(dec) : Number.parseInt(hex ?? '', 16)
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity
  })
}

/** One block of a document's readable text, in the order it shows: what "changes since your last look" compares. */
export interface TextBlock {
  kind: 'heading' | 'paragraph' | 'item' | 'row' | 'caption' | 'code' | 'picture'
  /** as the reader selects it, whitespace folded; a picture's alt text */
  text: string
  /** the headings it stands under, "Options > Cost" */
  path: string
  /** a picture's address as written */
  src?: string
}

/** Collects blocks, folding white space and naming each one's headings. Empty text blocks are dropped. */
export function blockList() {
  const blocks: TextBlock[] = []
  const stack: { level: number; text: string }[] = []
  const path = () => stack.map((heading) => heading.text).join(' > ')
  return {
    blocks,
    text(kind: Exclude<TextBlock['kind'], 'picture'>, raw: string, level = 0) {
      const text = raw.replace(/\s+/g, ' ').trim()
      if (text === '') return
      if (kind === 'heading') {
        while (stack.length > 0 && (stack.at(-1)?.level ?? 0) >= level) stack.pop()
        stack.push({ level, text })
      }
      blocks.push({ kind, text, path: path() })
    },
    picture(src: string, alt: string) {
      blocks.push({ kind: 'picture', text: alt.replace(/\s+/g, ' ').trim(), path: path(), src })
    },
  }
}

/** Tags that sit inside a line of text: a browser shows `<code>make</code>,` as `make,`, so they leave no space behind. */
export const INLINE_TAGS =
  'a|abbr|b|bdi|bdo|cite|code|data|dfn|em|font|i|kbd|label|mark|q|s|samp|small|span|strong|sub|sup|time|u|var|del|ins'
const HTML_INLINE = new RegExp(`^(${INLINE_TAGS})$`)
const HTML_KIND: Record<string, Exclude<TextBlock['kind'], 'picture'>> = {
  li: 'item',
  dt: 'item',
  dd: 'item',
  tr: 'row',
  caption: 'caption',
  figcaption: 'caption',
  pre: 'code',
}
/** Tags whose boundary separates words but not blocks: the cells of a row. */
const HTML_CELL = /^(td|th|br)$/

const attribute = (tag: string, name: string): string =>
  decodeEntities(
    new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
      .exec(tag)
      ?.slice(1)
      .find((v) => v !== undefined) ?? '',
  )

/** The text of an HTML document block by block, without its head, comments, scripts and styles. */
export function htmlBlocks(content: string): TextBlock[] {
  const list = blockList()
  const body = content
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, '')
  /** the open tags that name a block's kind, innermost last */
  const open: { tag: string; kind: Exclude<TextBlock['kind'], 'picture'>; level: number }[] = []
  let text = ''
  const flush = () => {
    const at = open.at(-1)
    list.text(at?.kind ?? 'paragraph', decodeEntities(text), at?.level ?? 0)
    text = ''
  }
  for (const piece of body.split(/(<[^>]*>)/)) {
    const tag = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(piece)
    if (!tag) {
      if (!piece.startsWith('<')) text += piece
      continue
    }
    const [, closing, raw = ''] = tag
    const name = raw.toLowerCase()
    if (name === 'img' && !closing) {
      flush()
      list.picture(attribute(piece, 'src'), attribute(piece, 'alt'))
    } else if (HTML_CELL.test(name)) text += ' '
    else if (!HTML_INLINE.test(name)) {
      flush()
      const heading = /^h([1-6])$/.exec(name)
      const kind = heading ? 'heading' : HTML_KIND[name]
      if (!kind) continue
      if (!closing) open.push({ tag: name, kind, level: Number(heading?.[1] ?? 0) })
      else {
        const from = open.findLastIndex((entry) => entry.tag === name)
        if (from !== -1) open.length = from
      }
    }
  }
  flush()
  return list.blocks
}
