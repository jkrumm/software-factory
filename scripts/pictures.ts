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
 *                                     a marked label the code does not have, and a Mermaid fence in tracked Markdown
 *
 * A label that names a state, an outcome, a count, a reason or a loop carries a marker attribute (`data-state`, `data-outcome`,
 * `data-count`, `data-reason`, `data-loop`), and `--check` holds it against the contract's list: the value is in the list and the
 * text is what a screen shows. `data-in="<path>"` names a part that is no loop: the file exists and holds the text. A picture in
 * `COVERS` must also draw every item of its lists, `limits` in the order the queue chain and then admission check them, and `loops` puts a loop in the
 * band `Ask a model` exactly when it asks an agw workflow (the loops table).
 *
 * A box that leads into its part is wrapped in `<a data-to="page#section">`: the guide's site inlines the source and makes
 * that a link (`docs/guide/.vitepress/pictures.ts`), and `--check` holds that the page of `docs/guide` has the heading.
 * The site styles an inlined picture by `docs/guide/.vitepress/theme/pictures.css`, written here from the same classes with
 * the token variables, so it follows the site's own light and dark switch.
 *
 * Token values are never typed here: they are read from `docs/guide/.vitepress/theme/tokens.css`, which `basalt-ui` (pinned in
 * docs/guide/package.json) generates and `make guide-check` holds current.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ADMISSION_ORDER } from '../apps/server/src/domains/capacity/admission.ts'
import { QUEUE_REASON_MEANS, QUEUE_REASONS } from '../packages/contract/src/capacity.ts'
import { LOOP_NAMES } from '../packages/contract/src/loops.ts'
import { REASON_COUNT_WORDS, REASON_COUNTS, REASONS } from '../packages/contract/src/reasons.ts'
import { ISSUE_OUTCOMES, ISSUE_STATES } from '../packages/contract/src/vocab.ts'
import { render as loopsTable } from './loops-table.ts'

const ROOT = resolve(import.meta.dir, '..')
const PICTURES = join(ROOT, 'docs/pictures')
const TOKENS = join(ROOT, 'docs/guide/.vitepress/theme/tokens.css')
const SITE_CSS = join(ROOT, 'docs/guide/.vitepress/theme/pictures.css')
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
const THEMES = { base: ':root', light: ":root,\n:root[data-theme='light']", dark: ":root[data-theme='dark']" } as const
type Block = keyof typeof THEMES

/** The class vocabulary of a source: each rule's declarations name a token (`$ink`) or a literal. */
const RULES: Record<string, string> = {
  text: `font-family: ${FONT}`,
  '.title': 'font-size: $text-md; font-weight: 600; fill: $ink',
  '.sub': 'font-size: $text-sm; fill: $ink-muted',
  '.name': 'font-size: $text-sm; font-weight: 600; fill: $ink',
  '.cap': 'font-size: $text-sm; font-weight: 600; fill: $ink-faint',
  '.on-accent': 'fill: $on-brand',
  '.step': 'fill: $raised; stroke: $hairline',
  '.card': 'fill: $card; stroke: $hairline',
  '.zone': 'fill: $canvas; stroke: $line; stroke-dasharray: 5 4',
  '.edge': 'fill: $brand-fill',
  '.bar': 'fill: $brand',
  '.flow': 'fill: none; stroke: $line; stroke-width: 1.5',
  '.head': 'fill: $line',
  '.heavy': 'fill: none; stroke: $line; stroke-width: 4',
  '.dashed': 'fill: none; stroke: $line; stroke-width: 1.5; stroke-dasharray: 3 4',
  '.path': 'fill: none; stroke: $brand-fill; stroke-width: 14; stroke-linejoin: round; opacity: 0.35',
  '.loop': 'fill: none; stroke: $brand; stroke-width: 1.5; stroke-dasharray: 6 4',
  '.loop-head': 'fill: $brand',
}

function tokenValues(theme: Block): Map<string, string> {
  const css = readFileSync(TOKENS, 'utf8')
  const start = css.indexOf(`\n${THEMES[theme]} {`) + 1 || css.indexOf(`${THEMES[theme]} {`)
  if (start === -1) throw new Error(`pictures: no ${theme} block in ${TOKENS}`)
  const body = css.slice(start, css.indexOf('}', start))
  return new Map(
    [...body.matchAll(/--basalt-([\w-]+):\s*([^;]+);/g)].map((m): [string, string] => [
      m[1] ?? '',
      (m[2] ?? '').trim(),
    ]),
  )
}

/** Basalt's translucent roles are a mix of one token with transparent: an SVG shown as an image gets them as plain rgba. */
function plain(value: string, tokens: Map<string, string>): string {
  const mix = /^color-mix\(in srgb, var\(--basalt-([\w-]+)\) ([\d.]+)%, transparent\)$/.exec(value)
  if (!mix) return value
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(tokens.get(mix[1] ?? '') ?? '')
  if (!hex) return value
  return `rgba(${hex
    .slice(1)
    .map((part) => Number.parseInt(part, 16))
    .join(', ')}, ${Number(mix[2]) / 100})`
}

function styleOf(theme: 'light' | 'dark'): string {
  const light = new Map([...tokenValues('base'), ...tokenValues('light')])
  const tokens = theme === 'light' ? light : new Map([...light, ...tokenValues('dark')])
  const resolve = (declarations: string) =>
    declarations.replace(/\$([\w-]+)/g, (_, name: string) => {
      const found = tokens.get(name)
      const value = found === undefined ? undefined : plain(found, tokens)
      if (value === undefined || /var\(|color-mix\(/.test(value))
        throw new Error(`pictures: token --basalt-${name} has no plain value`)
      return value
    })
  return Object.entries(RULES)
    .map(([selector, declarations]) => `${selector} { ${resolve(declarations)} }`)
    .join('\n')
}

/** The same classes for a picture inlined in the site: scoped to its wrapper, every token left a variable. */
export function siteCss(): string {
  const rules = Object.entries(RULES).map(([selector, declarations]) => {
    const body = declarations
      .replace(/\$([\w-]+)/g, 'var(--basalt-$1)')
      .split(';')
      .map((declaration) => `  ${declaration.trim()};`)
      .join('\n')
    return `.sf-picture ${selector} {\n${body}\n}`
  })
  return `/* Generated by scripts/pictures.ts from the classes of docs/pictures: do not edit. */\n\n${rules.join('\n\n')}\n`
}

/** A heading's anchor as VitePress and github.com name it, for the plain headings of a picture page. */
export const slug = (heading: string): string =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')

/** Every box that leads somewhere the guide does not have: `page` returns a guide page's text, null when it has none. */
export function targetProblems(name: string, source: string, page: (name: string) => string | null): string[] {
  return [...source.matchAll(/\bdata-to="([^"]*)"/g)].flatMap(([, target = '']) => {
    const [file = '', anchor] = target.split('#')
    const text = page(file)
    if (text === null) return [`${name}.svg leads to "${target}", but docs/guide/${file}.md does not exist`]
    const headings = [...text.matchAll(/^#{2,3} (.+)$/gm)].map((m) => slug(m[1] ?? ''))
    if (anchor === undefined || headings.includes(anchor)) return []
    return [`${name}.svg leads to "${target}", but docs/guide/${file}.md has no such section`]
  })
}

/** What a source must not hold: it is styled by class, in the generated sheet only. */
export function sourceProblems(name: string, source: string): string[] {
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

/** A label of a source that a marker attribute ties to the code: what it marks, its value, its text, and the band it sits in. */
interface Mark {
  marker: string
  value: string
  text: string
  band: string | null
}

const MARKERS = ['data-state', 'data-outcome', 'data-count', 'data-reason', 'data-loop', 'data-in'] as const

/** The marked `<text>` labels of a source, in document order; `<g data-band="...">` groups name the band a label sits in. */
export function marksOf(source: string): Mark[] {
  const bands: (string | null)[] = []
  const marks: Mark[] = []
  for (const m of source.matchAll(/<g\b([^>]*)>|<\/g>|<text\b([^>]*)>([^<]*)<\/text>/g)) {
    if (m[0] === '</g>') bands.pop()
    else if (m[1] !== undefined) bands.push(/\bdata-band="([^"]*)"/.exec(m[1])?.[1] ?? bands.at(-1) ?? null)
    else {
      const attrs = m[2] ?? ''
      for (const marker of MARKERS) {
        const value = new RegExp(`\\b${marker}="([^"]*)"`).exec(attrs)?.[1]
        if (value !== undefined) marks.push({ marker, value, text: (m[3] ?? '').trim(), band: bands.at(-1) ?? null })
      }
    }
  }
  return marks
}

/** The reasons a picture of limits draws: all of the queue's but the ones the contract calls history or retired. */
const LIVE_REASONS = QUEUE_REASONS.filter((kind) => !/^(history|retired)/.test(QUEUE_REASON_MEANS[kind]))

/** What a picture has to draw of each list (a marker that is not here is only checked, not required). */
const COVERS: Record<string, Record<string, readonly string[]>> = {
  states: { 'data-state': ISSUE_STATES, 'data-outcome': ISSUE_OUTCOMES, 'data-count': REASON_COUNTS },
  limits: { 'data-reason': LIVE_REASONS },
  loops: { 'data-loop': LOOP_NAMES },
}

/** The loops whose code asks an agw workflow, read from the loops table of docs/architecture.md. */
function askingLoops(): Set<string> {
  const rows = loopsTable().split('\n').slice(2)
  return new Set(rows.filter((row) => !row.endsWith('| none |')).map((row) => /^\| `([\w-]+)`/.exec(row)?.[1] ?? ''))
}

/** The queue-chain reasons in the order `reasonOf` of `domains/planning/queue.ts` answers them, read from its source. */
function chainOrder(): string[] {
  const src = readFileSync(join(ROOT, 'apps/server/src/domains/planning/queue.ts'), 'utf8')
  const kinds = [...src.slice(src.indexOf('function reasonOf(')).matchAll(/kind: '([a-z_]+)'/g)].map((m) => m[1] ?? '')
  return [...new Set(kinds)].filter((kind) => (QUEUE_REASONS as readonly string[]).includes(kind))
}

/** What a marked label says the code does not: a value outside its list, a text that is not what a screen shows, a part a picture leaves out. */
export function markerProblems(name: string, source: string): string[] {
  const marks = marksOf(source)
  const problems: string[] = []
  const wrong = (what: string) => problems.push(`${name}.svg ${what}`)
  for (const [, attr] of source.matchAll(/\s(data-[\w-]+)=/g)) {
    if (attr !== 'data-band' && attr !== 'data-to' && !(MARKERS as readonly string[]).includes(attr ?? ''))
      wrong(`uses the attribute ${attr}, which pictures.ts does not know`)
  }
  const asking = marks.some((mark) => mark.marker === 'data-loop') ? askingLoops() : new Set<string>()
  for (const { marker, value, text, band } of marks) {
    const shown = (expected: string) =>
      text !== expected && wrong(`labels ${marker} "${value}" "${text}", not "${expected}"`)
    const known = (list: readonly string[], what: string) => {
      if (list.includes(value)) return true
      wrong(`marks ${marker} "${value}", which is no ${what} of the contract`)
      return false
    }
    if (marker === 'data-state' && known(ISSUE_STATES, 'state')) shown(value)
    if (marker === 'data-outcome' && known(ISSUE_OUTCOMES, 'outcome')) shown(value)
    if (marker === 'data-count' && known(REASON_COUNTS, 'count')) {
      if (text.toLowerCase() !== REASON_COUNT_WORDS[value as keyof typeof REASON_COUNT_WORDS])
        wrong(
          `labels count "${value}" "${text}", not "${REASON_COUNT_WORDS[value as keyof typeof REASON_COUNT_WORDS]}"`,
        )
    }
    if (marker === 'data-reason' && known(LIVE_REASONS, 'queue reason'))
      shown(REASONS[value as keyof typeof REASONS].word)
    if (marker === 'data-loop' && known(LOOP_NAMES, 'loop')) {
      shown(value)
      if (band === null) wrong(`draws loop "${value}" outside a data-band group`)
      else if ((band === 'ask') !== asking.has(value))
        wrong(
          `draws loop "${value}" in the band "${band}", but ${asking.has(value) ? 'it asks an agw workflow' : 'it asks none'}`,
        )
    }
    if (marker === 'data-in') {
      const path = join(ROOT, value)
      if (!existsSync(path)) wrong(`names the file ${value} for "${text}", which does not exist`)
      else if (!readFileSync(path, 'utf8').includes(text)) wrong(`labels "${text}", which ${value} does not hold`)
    }
  }
  for (const [marker, list] of Object.entries(COVERS[name] ?? {})) {
    const drawn = marks.filter((mark) => mark.marker === marker).map((mark) => mark.value)
    for (const item of list) if (!drawn.includes(item)) wrong(`leaves out ${marker} "${item}"`)
    for (const item of new Set(drawn))
      if (drawn.filter((d) => d === item).length > 1) wrong(`draws ${marker} "${item}" twice`)
  }
  if (name === 'limits') {
    const drawn = marks.filter((mark) => mark.marker === 'data-reason').map((mark) => mark.value)
    const admission = drawn.filter((kind) => (ADMISSION_ORDER as readonly string[]).includes(kind))
    const first = drawn.findIndex((kind) => (ADMISSION_ORDER as readonly string[]).includes(kind))
    if (admission.join() !== ADMISSION_ORDER.filter((kind) => drawn.includes(kind)).join())
      wrong(`draws the admission rules as ${admission.join(', ')}, but admission checks ${ADMISSION_ORDER.join(', ')}`)
    const chain = drawn.filter((kind) => !(ADMISSION_ORDER as readonly string[]).includes(kind))
    if (
      chain.join() !==
      chainOrder()
        .filter((kind) => drawn.includes(kind))
        .join()
    )
      wrong(`draws the queue chain as ${chain.join(', ')}, but the queue looks at ${chainOrder().join(', ')}`)
    if (drawn.slice(first).some((kind) => !(ADMISSION_ORDER as readonly string[]).includes(kind)))
      wrong('draws a reason of the queue chain after the first rule of admission')
  }
  return problems
}

function themed(source: string, theme: 'light' | 'dark'): string {
  const open = /<svg\b[^>]*>/.exec(source)
  if (!open) throw new Error('pictures: a source has no <svg> element')
  const at = open.index + open[0].length
  return `${source.slice(0, at)}\n<style>\n${styleOf(theme)}\n</style>${source.slice(at)}`
}

/** A fenced `mermaid` block in any tracked Markdown: GitHub shows pictures. */
function mermaidFences(): string[] {
  const files = spawnSync('git', ['ls-files', '*.md'], { cwd: ROOT, encoding: 'utf8' })
    .stdout.split('\n')
    .filter(Boolean)
  return files
    .filter((file) => /^\s*(`{3,}|~{3,})\s*mermaid/m.test(readFileSync(join(ROOT, file), 'utf8')))
    .map((file) => `${file} holds a Mermaid fence: draw it as a picture in docs/pictures`)
}

const guidePage = (name: string): string | null => {
  const path = join(ROOT, 'docs/guide', `${name}.md`)
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

function main(): void {
  const check = process.argv.includes('--check')
  const files = readdirSync(PICTURES)
  const names = files
    .filter((file) => /^[\w-]+\.svg$/.test(file) && !/\.(light|dark)\.svg$/.test(file))
    .map((file) => file.slice(0, -4))
  const problems = check ? mermaidFences() : []
  for (const name of names) {
    const source = readFileSync(join(PICTURES, `${name}.svg`), 'utf8')
    problems.push(...sourceProblems(name, source), ...markerProblems(name, source))
    if (check) problems.push(...targetProblems(name, source, guidePage))
    for (const theme of ['light', 'dark'] as const) {
      const file = `${name}.${theme}.svg`
      const wanted = themed(source, theme)
      if (!check) writeFileSync(join(PICTURES, file), wanted)
      else if (!files.includes(file)) problems.push(`${file} is missing: run bun scripts/pictures.ts`)
      else if (readFileSync(join(PICTURES, file), 'utf8') !== wanted)
        problems.push(`${file} is stale: run bun scripts/pictures.ts`)
    }
  }
  if (!check) writeFileSync(SITE_CSS, siteCss())
  else if (!existsSync(SITE_CSS) || readFileSync(SITE_CSS, 'utf8') !== siteCss())
    problems.push('docs/guide/.vitepress/theme/pictures.css is stale: run bun scripts/pictures.ts')
  if (check) {
    for (const name of Object.keys(COVERS))
      if (!names.includes(name))
        problems.push(`${name}.svg is missing: picture "${name}" is drawn from the contract's lists`)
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
  console.log(
    check
      ? `pictures: ${names.length} picture(s) current`
      : `pictures: wrote ${names.length * 2} file(s) and pictures.css`,
  )
}

if (import.meta.main) main()
