#!/usr/bin/env bun
/**
 * The README's shape (`make docs-check`, a declared hygiene probe of this repo and a step of `make check`). The README is
 * the concept as six pictures with a paragraph each, so this holds what keeps it that: each of the six pictures is shown as a
 * `<picture>` with its dark and its light file, both on disk, in order; no fenced block; the opening between the about block and the
 * first `## ` heading at most 80 words (lines of markup and images left out), and everything from the first `## ` heading on at
 * most 600 words (the figures the opening states are held against `docs/results.json`), as `wc -w` counts them; every local link and image resolves. The result numbers of the README and the guide's start page are held
 * against `docs/results.json` (`scripts/readme-results.ts`).
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkResults, duration, number, RESULT_PAGES, type Results } from './readme-results.ts'

/** The pictures of `docs/pictures` the README shows, in the order of its sections. */
export const README_PICTURES = ['where-you-come-in', 'parts', 'plan-to-work', 'states', 'limits', 'loops'] as const
/** The words from the first `## ` heading to the end, as `wc -w` counts them, must not pass this. */
export const WORD_LIMIT = 600
/** The words of the opening, between the about block and the first `## ` heading, must not pass this. */
export const OPENING_LIMIT = 80

/** Words as `wc -w` counts them: runs of non-space characters, markup included. */
export const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length

/** The opening: the lines after the about block (or from the top) up to the first `## ` heading, without lines that start a tag or an image. */
export function openingOf(readme: string): string {
  const lines = readme.split('\n')
  const marker = lines.findIndex((line) => line.trim() === '<!-- about:end -->')
  const heading = lines.findIndex((line, i) => i > marker && line.startsWith('## '))
  return lines
    .slice(marker + 1, heading === -1 ? undefined : heading)
    .filter((line) => !/^\s*(<|!\[)/.test(line))
    .join('\n')
}

/** Everything from the first `## ` heading to the end. */
export function belowOpening(readme: string): string {
  const at = readme.search(/^## /m)
  return at === -1 ? '' : readme.slice(at)
}

const attribute = (tag: string, name: string): string | undefined => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1]

function pictureProblems(readme: string, exists: (path: string) => boolean): string[] {
  const problems: string[] = []
  const shown: string[] = []
  for (const [element] of readme.matchAll(/<picture>[\s\S]*?<\/picture>/g)) {
    const source = /<source\b[^>]*>/.exec(element)?.[0] ?? ''
    const img = /<img\b[^>]*>/.exec(element)?.[0] ?? ''
    const dark = attribute(source, 'srcset')
    const light = attribute(img, 'src')
    const name = /^docs\/pictures\/([\w-]+)\.light\.svg$/.exec(light ?? '')?.[1]
    if (!name) {
      problems.push(`README.md: a <picture> has no <img src="docs/pictures/<name>.light.svg"> (${light ?? 'none'}).`)
      continue
    }
    shown.push(name)
    if (attribute(source, 'media') !== '(prefers-color-scheme: dark)' || dark !== `docs/pictures/${name}.dark.svg`)
      problems.push(
        `README.md: the picture ${name} has no <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/${name}.dark.svg">.`,
      )
    if (!attribute(img, 'alt')?.trim()) problems.push(`README.md: the picture ${name} has no alt text.`)
    for (const path of [`docs/pictures/${name}.light.svg`, `docs/pictures/${name}.dark.svg`])
      if (!exists(path))
        problems.push(`README.md: the picture file ${path} does not exist: run bun scripts/pictures.ts.`)
  }
  if (shown.join() !== README_PICTURES.join())
    problems.push(
      `README.md: shows the pictures ${shown.join(', ') || 'none'}, the README has ${README_PICTURES.join(', ')}.`,
    )
  return problems
}

/** Local targets of Markdown links and images and of `src`/`srcset` attributes, without their anchor. */
function localTargets(readme: string): string[] {
  const targets = [
    ...[...readme.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? ''),
    ...[...readme.matchAll(/\b(?:src|srcset)="([^"]+)"/g)].map((m) => m[1] ?? ''),
  ]
  return targets
    .filter((target) => !/^[a-z]+:/i.test(target) && !target.startsWith('#'))
    .map((target) => target.split('#')[0] ?? '')
}

/** Every way the README has left its shape, each naming what to fix. */
export function checkReadme(readme: string, exists: (path: string) => boolean): string[] {
  const problems = pictureProblems(readme, exists)
  if (/^\s*(`{3,}|~{3,})/m.test(readme))
    problems.push('README.md: holds a fenced block: say it in words, or link to the page that shows it.')
  const opening = wordCount(openingOf(readme))
  if (opening > OPENING_LIMIT)
    problems.push(
      `README.md: the opening has ${opening} words, the limit is ${OPENING_LIMIT}: move the rest below a heading.`,
    )
  const words = wordCount(belowOpening(readme))
  if (words > WORD_LIMIT)
    problems.push(
      `README.md: ${words} words from the first heading on, the limit is ${WORD_LIMIT}: move the rest to the docs.`,
    )
  for (const target of new Set(localTargets(readme)))
    if (!exists(target)) problems.push(`README.md: links to ${target}, which does not exist.`)
  return problems
}

/** A window as the opening writes it: "22 November to 29 December 2026", with the first year when it differs. */
export function dateRange({ from, to }: Results['window']): string {
  const part = (iso: string, parts: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat('en-GB', { ...parts, timeZone: 'UTC' }).format(new Date(iso))
  const day: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' }
  const sameYear = from.slice(0, 4) === to.slice(0, 4)
  return `${part(from, sameYear ? day : { ...day, year: 'numeric' })} to ${part(to, { ...day, year: 'numeric' })}`
}

/** The figures the opening states by hand (date range, Issues filed, closed, median time) held against `docs/results.json`, so a refresh of the snapshot fails here until the line is edited. */
export function openingFigureProblems(readme: string, results: Results): string[] {
  const opening = openingOf(readme)
  const cycle = results.kpis.cycle_p50?.value ?? null
  const wanted = [
    dateRange(results.window),
    `${number(results.filed)} Issues filed`,
    `${number(results.closed)} closed`,
  ]
  if (cycle !== null) {
    wanted.push(`median ${duration(cycle)}`)
  } else if (/\bmedian\b/.test(opening)) {
    return [
      'README.md: the opening states a median, docs/results.json has none (cycle_p50 is not measured): take it out.',
    ]
  }
  return wanted
    .filter((text) => !new RegExp(`(?<![\\d,])${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(opening))
    .map((text) => `README.md: the opening does not say "${text}", the figure of docs/results.json: edit the line.`)
}

export const ROOT = join(import.meta.dir, '..')

if (import.meta.main) {
  const readmeText = readFileSync(join(ROOT, 'README.md'), 'utf8')
  const problems = checkReadme(readmeText, (p) => existsSync(join(ROOT, p)))
  const results = JSON.parse(readFileSync(join(ROOT, 'docs/results.json'), 'utf8')) as Results
  problems.push(...openingFigureProblems(readmeText, results))
  for (const page of RESULT_PAGES) problems.push(...checkResults(page, readFileSync(join(ROOT, page), 'utf8'), results))
  for (const line of problems) console.error(line)
  if (problems.length) process.exit(1)
  console.log('README holds its shape')
}
