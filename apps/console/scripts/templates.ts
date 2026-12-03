#!/usr/bin/env bun
/**
 * Keeps the token block of `templates/artifact.html` in step with `src/styles/tokens.css`. The template is hand-written
 * around two markers (oxfmt may re-indent them; the block follows); what sits between them is generated: the Basalt tokens the template uses, the light values as the
 * default and the dark values under `prefers-color-scheme: dark` and under `data-theme='dark'`. The Console's frame sets `data-theme` on the artifact, so its toggle wins over the system: `data-theme='light'` holds the light values on a dark system.
 *
 *   bun scripts/templates.ts            rewrite the block
 *   bun scripts/templates.ts --check    exit 1 when the file is stale
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const TOKENS = join(root, 'src/styles/tokens.css')
const TEMPLATE = join(root, 'templates/artifact.html')

const BEGIN = '/* tokens:begin - generated from src/styles/tokens.css by scripts/templates.ts; do not edit */'
const END = '/* tokens:end */'

/** The tokens the template's rules use. A name missing from tokens.css fails the script. */
export const USED = [
  '--basalt-canvas',
  '--basalt-card',
  '--basalt-hairline',
  '--basalt-ink',
  '--basalt-ink-muted',
  '--basalt-ink-faint',
  '--basalt-brand',
  '--basalt-brand-fill',
  '--basalt-on-brand',
  '--basalt-good',
  '--basalt-warn',
  '--basalt-bad',
  '--basalt-radius-card',
  '--basalt-radius-ctrl',
  '--basalt-radius-chip',
  '--basalt-measure',
] as const

/** The template's own derived values: the soft tints of a callout and the vertical rhythm. They hold in both schemes. */
const EXTRA = [
  '--soft-good: color-mix(in srgb, var(--basalt-good) 8%, transparent);',
  '--soft-warn: color-mix(in srgb, var(--basalt-warn) 8%, transparent);',
  '--soft-bad: color-mix(in srgb, var(--basalt-bad) 18%, transparent);',
  '--space-stack-sm: 8px;',
  '--space-stack-md: 12px;',
  '--space-stack-lg: 16px;',
  '--space-stack-xl: 24px;',
]

/** The declarations of the first rule that starts with `selector {`. */
function declarations(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`)
  if (start === -1) throw new Error(`tokens.css has no rule ${selector}: run \`bun run tokens\``)
  const body = css.slice(start, css.indexOf('\n}', start))
  return new Map([...body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1] ?? '', (m[2] ?? '').trim()]))
}

const pick = (from: Map<string, string>): string[] => [...USED.map((name) => `${name}: ${from.get(name)};`), ...EXTRA]

export function tokenBlock(css: string): string {
  const base = declarations(css, ':root')
  const light = new Map([...base, ...declarations(css, ":root,\n:root[data-theme='light']")])
  const dark = new Map([...light, ...declarations(css, ":root[data-theme='dark']")])
  const missing = USED.filter((name) => !light.has(name) || !dark.has(name))
  if (missing.length > 0) throw new Error(`tokens.css lacks ${missing.join(', ')}`)
  const indent = (lines: string[], by: string) => lines.map((line) => `${by}${line}`).join('\n')
  return [
    BEGIN,
    ':root {',
    indent(pick(light), '  '),
    '  color-scheme: light dark;',
    '}',
    '@media (prefers-color-scheme: dark) {',
    "  :root:not([data-theme='light']) {",
    indent(pick(dark), '    '),
    '  }',
    '}',
    ":root[data-theme='dark'] {",
    indent(pick(dark), '  '),
    '}',
    END,
  ].join('\n')
}

/** The template with its block replaced, indented as the markers are (oxfmt indents the contents of `<style>`). */
export function withBlock(template: string, block: string): string {
  const from = template.indexOf(BEGIN)
  const to = template.indexOf(END)
  if (from === -1 || to === -1 || to < from) throw new Error('artifact.html lost its tokens:begin / tokens:end markers')
  const indent = /[ \t]*$/.exec(template.slice(0, from))?.[0] ?? ''
  const lines = block.split('\n').map((line, i) => (i === 0 ? line : `${indent}${line}`))
  return template.slice(0, from) + lines.join('\n') + template.slice(to + END.length)
}

if (import.meta.main) {
  const current = readFileSync(TEMPLATE, 'utf8')
  const next = withBlock(current, tokenBlock(readFileSync(TOKENS, 'utf8')))
  if (process.argv.includes('--check')) {
    if (next !== current) {
      console.error('templates/artifact.html is stale: run `bun run --cwd apps/console templates`')
      process.exit(1)
    }
  } else {
    writeFileSync(TEMPLATE, next)
  }
}
