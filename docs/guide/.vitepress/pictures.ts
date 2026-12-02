// A picture of docs/pictures on the site: a page writes the `<picture>` pair github.com shows, and this markdown rule puts
// the source SVG in its place, so it follows the site's own light and dark switch (theme/pictures.css, written by
// scripts/pictures.ts) and a box marked `data-to` is a link into its part. The generated pair is not used here.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MarkdownRenderer } from 'vitepress'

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

export function pictures(md: MarkdownRenderer): void {
  const html = md.renderer.rules.html_block
  md.renderer.rules.html_block = (tokens, index, options, env, self) => {
    const content = tokens[index]?.content ?? ''
    const name = PICTURE.exec(content)?.[1]
    if (name !== undefined) return inlined(name, readFileSync(join(SOURCES, `${name}.svg`), 'utf8'))
    return html ? html(tokens, index, options, env, self) : content
  }
}
