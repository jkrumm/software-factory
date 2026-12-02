// A picture of docs/pictures on the site: a page writes the `<picture>` pair github.com shows, and this markdown rule puts
// the source SVG in its place, so it follows the site's own light and dark switch (theme/pictures.css, written by
// scripts/pictures.ts) and a box marked `data-to` is a link into its part. The generated pair is not used here.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SOURCES = join(import.meta.dirname, '../../pictures')

/** A page's block for one picture, naming it. */
const PICTURE = /^\s*<picture>\s*<source\b[^>]*srcset="(?:\.\.\/)+pictures\/([\w-]+)\.dark\.svg"[\s\S]*<\/picture>\s*$/

/** The source as part of a page: ids of its own (a page shows several pictures), and links where it names targets. */
export function inlined(name: string, source: string): string {
  const svg = source
    .trim()
    .replace(/\bid="([\w-]+)"/g, `id="${name}-$1"`)
    .replace(/url\(#([\w-]+)\)/g, `url(#${name}-$1)`)
    .replace(/aria-labelledby="t d"/, `aria-labelledby="${name}-t ${name}-d"`)
    // role="img" hides what is inside from a screen reader, links too
    .replace(/ role="img"/, source.includes('data-to=') ? ' role="group"' : ' role="img"')
    .replace(/<a data-to="([\w-]+(?:#[\w-]+)?)">/g, '<a href="/$1">')
    .replace(/\n\s*\n/g, '\n')
  return `<div class="sf-picture" v-pre>\n${svg}\n</div>\n`
}

/** What this rule needs of VitePress's markdown-it. Typed here: a test imports this file, where vitepress is not installed. */
interface Markdown {
  renderer: { rules: { html_block?: Rule } }
}
// oxlint-disable-next-line typescript/no-explicit-any -- the rest of markdown-it's arguments, passed through unread
type Rule = (tokens: { content: string }[], index: number, ...rest: any[]) => string

export function pictures(md: Markdown): void {
  const html = md.renderer.rules.html_block
  md.renderer.rules.html_block = (tokens, index, ...rest) => {
    const content = tokens[index]?.content ?? ''
    const name = PICTURE.exec(content)?.[1]
    if (name !== undefined) return inlined(name, readFileSync(join(SOURCES, `${name}.svg`), 'utf8'))
    return html ? html(tokens, index, ...rest) : content
  }
}
