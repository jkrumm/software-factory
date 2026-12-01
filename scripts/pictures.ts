#!/usr/bin/env bun
/**
 * The docs' pictures. `docs/pictures/<name>.svg` is the hand-written source: shapes and text on class names, no colour, no
 * embedded font. This writes `<name>.light.svg` and `<name>.dark.svg` beside it: the source with a `<style>` of the Basalt
 * token values for that theme and a system font. A page shows the pair as
 *
 *   <picture>
 *     <source media="(prefers-color-scheme: dark)" srcset="<name>.dark.svg">
 *     <img src="<name>.light.svg" alt="what the picture shows">
 *   </picture>
 *
 *   bun scripts/pictures.ts           write every pair
 *   bun scripts/pictures.ts --check   fail on a stale file, a source without both files, a source with a colour or a font,
 *                                     and a Mermaid fence in tracked Markdown (README.md and docs/language.md until their
 *                                     rows land; docs/archive is history)
 *
 * Token values are never typed here: they are read from `docs/guide/.vitepress/theme/tokens.css`, which `basalt-ui` (pinned in
 * docs/guide/package.json) generates and `make guide-check` holds current.
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const PICTURES = join(ROOT, 'docs/pictures')
const TOKENS = join(ROOT, 'docs/guide/.vitepress/theme/tokens.css')
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
const THEMES = { base: ':root', light: ':root,\n:root.light', dark: ':root.dark' } as const
type Block = keyof typeof THEMES

/** The class vocabulary of a source: each rule's declarations name a token (`$ink`) or a literal. */
const RULES: Record<string, string> = {
  text: `font-family: ${FONT}`,
  '.title': 'font-size: $text-md; font-weight: 600; fill: $ink',
  '.sub': 'font-size: $text-sm; fill: $muted',
  '.cap': 'font-size: $text-sm; font-weight: 600; fill: $faint',
  '.on-accent': 'fill: $on-accent',
  '.step': 'fill: $surface-elevated; stroke: $surface-border',
  '.card': 'fill: $surface-panel; stroke: $surface-border',
  '.zone': 'fill: $surface-subtle; stroke: $line2; stroke-dasharray: 5 4',
  '.edge': 'fill: $accent-fill',
  '.bar': 'fill: $accent',
  '.flow': 'fill: none; stroke: $line2; stroke-width: 1.5',
  '.head': 'fill: $line2',
  '.loop': 'fill: none; stroke: $accent; stroke-width: 1.5; stroke-dasharray: 6 4',
  '.loop-head': 'fill: $accent',
}

function tokenValues(theme: Block): Map<string, string> {
  const css = readFileSync(TOKENS, 'utf8')
  const start = css.indexOf(`\n${THEMES[theme]} {`) + 1 || css.indexOf(`${THEMES[theme]} {`)
  if (start === -1) throw new Error(`pictures: no ${theme} block in ${TOKENS}`)
  const body = css.slice(start, css.indexOf('}', start))
  return new Map(
    [...body.matchAll(/--vx-([\w-]+):\s*([^;]+);/g)].map((m): [string, string] => [m[1] ?? '', (m[2] ?? '').trim()]),
  )
}

function styleOf(theme: 'light' | 'dark'): string {
  const light = new Map([...tokenValues('base'), ...tokenValues('light')])
  const tokens = theme === 'light' ? light : new Map([...light, ...tokenValues('dark')])
  const resolve = (declarations: string) =>
    declarations.replace(/\$([\w-]+)/g, (_, name: string) => {
      const value = tokens.get(name)
      if (value === undefined || /var\(|color-mix\(/.test(value))
        throw new Error(`pictures: token --vx-${name} has no plain value`)
      return value
    })
  return Object.entries(RULES)
    .map(([selector, declarations]) => `${selector} { ${resolve(declarations)} }`)
    .join('\n')
}

/** What a source must not hold: it is styled by class, in the generated sheet only. */
function sourceProblems(name: string, source: string): string[] {
  const rules: [RegExp, string][] = [
    [/<style|style="/, 'a style'],
    [/#[0-9a-fA-F]{3,8}(?![\w-])|\b(rgb|hsl)a?\(/, 'a colour'],
    [/\b(fill|stroke|stop-color|flood-color|lighting-color|color)="(?!none")/, 'a colour attribute (use a class)'],
    [/font-family|@font-face|data:font/, 'a font'],
  ]
  const known = new Set(
    Object.keys(RULES)
      .filter((selector) => selector.startsWith('.'))
      .map((selector) => selector.slice(1)),
  )
  const unknown = [...source.matchAll(/\bclass="([^"]*)"/g)]
    .flatMap((m) => (m[1] ?? '').split(/\s+/))
    .filter((cls) => cls !== '' && !known.has(cls))
  return [
    ...rules.filter(([pattern]) => pattern.test(source)).map(([, what]) => `${name}.svg holds ${what}`),
    ...[...new Set(unknown)].map((cls) => `${name}.svg uses class "${cls}", which pictures.ts does not style`),
  ]
}

function themed(source: string, theme: 'light' | 'dark'): string {
  const open = /<svg\b[^>]*>/.exec(source)
  if (!open) throw new Error('pictures: a source has no <svg> element')
  const at = open.index + open[0].length
  return `${source.slice(0, at)}\n<style>\n${styleOf(theme)}\n</style>${source.slice(at)}`
}

/** Fenced `mermaid` blocks are for the pages whose rows have not landed; GitHub shows pictures. */
function mermaidFences(): string[] {
  const files = spawnSync('git', ['ls-files', '*.md'], { cwd: ROOT, encoding: 'utf8' })
    .stdout.split('\n')
    .filter(Boolean)
  const allowed = (file: string) =>
    file === 'README.md' || file === 'docs/language.md' || file.startsWith('docs/archive/')
  return files
    .filter((file) => !allowed(file) && /^\s*(`{3,}|~{3,})\s*mermaid/m.test(readFileSync(join(ROOT, file), 'utf8')))
    .map((file) => `${file} holds a Mermaid fence: draw it as a picture in docs/pictures`)
}

const check = process.argv.includes('--check')
const files = readdirSync(PICTURES)
const names = files
  .filter((file) => /^[\w-]+\.svg$/.test(file) && !/\.(light|dark)\.svg$/.test(file))
  .map((file) => file.slice(0, -4))
const problems = check ? mermaidFences() : []
for (const name of names) {
  const source = readFileSync(join(PICTURES, `${name}.svg`), 'utf8')
  problems.push(...sourceProblems(name, source))
  for (const theme of ['light', 'dark'] as const) {
    const file = `${name}.${theme}.svg`
    const wanted = themed(source, theme)
    if (!check) writeFileSync(join(PICTURES, file), wanted)
    else if (!files.includes(file)) problems.push(`${file} is missing: run bun scripts/pictures.ts`)
    else if (readFileSync(join(PICTURES, file), 'utf8') !== wanted)
      problems.push(`${file} is stale: run bun scripts/pictures.ts`)
  }
}
if (check) {
  const known = new Set(names.flatMap((name) => [`${name}.light.svg`, `${name}.dark.svg`]))
  for (const file of files) {
    if (/\.(light|dark)\.svg$/.test(file) && !known.has(file))
      problems.push(`${file} has no source ${file.replace(/\.(light|dark)\.svg$/, '.svg')}`)
  }
}
if (problems.length > 0) {
  for (const problem of problems) console.error(`pictures: ${problem}`)
  process.exit(1)
}
console.log(check ? `pictures: ${names.length} picture(s) current` : `pictures: wrote ${names.length * 2} file(s)`)
