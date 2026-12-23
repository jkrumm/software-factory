import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  belowOpening,
  checkReadme,
  OPENING_LIMIT,
  openingFigureProblems,
  openingOf,
  README_PICTURES,
  ROOT,
  WORD_LIMIT,
  wordCount,
} from '../readme-check.ts'
import { checkResults, RESULT_PAGES, type Results, renderResults } from '../readme-results.ts'

const README = readFileSync(join(ROOT, 'README.md'), 'utf8')
const exists = (path: string) => existsSync(join(ROOT, path))
const check = (text: string, has: (path: string) => boolean = exists) => checkReadme(text, has).join('\n')

describe('the README of this checkout', () => {
  test('holds its shape', () => {
    expect(checkReadme(README, exists)).toEqual([])
  })

  test('shows six pictures and keeps its opening and the rest within the word limits', () => {
    expect(README.match(/<picture>/g)?.length).toBe(README_PICTURES.length)
    expect(README_PICTURES.length).toBe(6)
    expect(wordCount(openingOf(README))).toBeLessThanOrEqual(OPENING_LIMIT)
    expect(wordCount(belowOpening(README))).toBeLessThanOrEqual(WORD_LIMIT)
  })
})

describe('what the check catches', () => {
  test('a fenced block', () => {
    expect(check(`${README}\n\`\`\`sh\nmake check\n\`\`\`\n`)).toContain('fenced block')
    expect(check(`${README}\n~~~\nx\n~~~\n`)).toContain('fenced block')
  })

  test('a README over the word limit below its opening, and an opening over its own', () => {
    expect(check(`${README}\n${'word '.repeat(WORD_LIMIT)}`)).toContain(`the limit is ${WORD_LIMIT}`)
    const opening = openingOf(README)
    expect(check(README.replace(opening, `${opening}\n${'word '.repeat(OPENING_LIMIT)}\n`))).toContain(
      `the opening has`,
    )
  })

  test('the opening leaves out the about block, tags and images', () => {
    const text =
      '<!-- about:start -->\n# T\n<!-- about:end -->\n\n<img src="a" alt="b">\n![x](y)\nthree plain words\n\n## H\nrest'
    expect(openingOf(text).trim()).toBe('three plain words')
    expect(belowOpening(text)).toBe('## H\nrest')
  })

  test('a picture left out, one shown in the wrong order, one without its dark file', () => {
    const states = README.match(/<picture>(?:(?!<\/picture>)[\s\S])*states\.light\.svg[\s\S]*?<\/picture>/)?.[0] ?? ''
    expect(states).not.toBe('')
    expect(check(README.replace(states, ''))).toContain(
      'shows the pictures where-you-come-in, parts, plan-to-work, limits, loops',
    )
    expect(check(README.replace(states, '') + states)).toContain('limits, loops, states')
    expect(
      check(README.replace('srcset="docs/pictures/states.dark.svg"', 'srcset="docs/pictures/states.light.svg"')),
    ).toContain('the picture states has no <source')
  })

  test('a picture with no alt text, a missing picture file and a broken link', () => {
    expect(check(README.replace(/(states\.light\.svg" alt=")[^"]*"/, '$1"'))).toContain(
      'the picture states has no alt text',
    )
    expect(check(README, (path) => path !== 'docs/pictures/loops.dark.svg' && exists(path))).toContain(
      'docs/pictures/loops.dark.svg does not exist',
    )
    expect(check(`${README}\n[gone](docs/nowhere.md#top)\n`)).toContain(
      'links to docs/nowhere.md, which does not exist',
    )
  })
})

test('words are counted as wc -w counts them', () => {
  expect(wordCount('  <picture>\n  <img src="a" alt="two words">\n')).toBe(5)
})

describe('the result numbers', () => {
  const results = JSON.parse(readFileSync(join(ROOT, 'docs/results.json'), 'utf8')) as Results
  const page = (path: string) => readFileSync(join(ROOT, path), 'utf8')

  test('the opening states the figures of docs/results.json, and a refreshed snapshot fails it', () => {
    expect(openingFigureProblems(README, results)).toEqual([])
    expect(openingFigureProblems(README, { ...results, filed: results.filed + 1 }).join('\n')).toContain('Issues filed')
    const later = { from: '2027-01-02T00:00:00Z', to: '2027-02-01T00:00:00Z' }
    expect(openingFigureProblems(README, { ...results, window: later }).join('\n')).toContain(
      '2 January to 1 February 2027',
    )
    const cycle = results.kpis.cycle_p50
    if (!cycle) throw new Error('docs/results.json has no cycle_p50')
    const withCycle = (value: number | null) => ({
      ...results,
      kpis: { ...results.kpis, cycle_p50: { ...cycle, value } },
    })
    expect(openingFigureProblems(README, withCycle(4 * 3_600_000)).join('\n')).toContain('median 4.0 h')
    expect(openingFigureProblems(README, withCycle(null)).join('\n')).toContain('not measured')
    // a figure that is the tail of a longer number in the opening is not that figure
    expect(openingFigureProblems(README, { ...results, closed: 83 }).join('\n')).toContain('83 closed')
    expect(openingFigureProblems(README, { ...results, filed: 77 }).join('\n')).toContain('77 Issues filed')
  })

  test('the README and the guide start page carry docs/results.json', () => {
    for (const path of RESULT_PAGES) expect(checkResults(path, page(path), results)).toEqual([])
  })

  test('a number edited by hand, a deleted block and a KPI with no figure fail', () => {
    const readme = page('README.md')
    expect(
      checkResults('README.md', readme.replace(/Issues closed \| [\d,]+/, 'Issues closed | 1'), results).join('\n'),
    ).toContain('not docs/results.json')
    expect(checkResults('README.md', readme.replace('<!-- results:start -->', ''), results).join('\n')).toContain(
      'no result block',
    )
    const week = { from: '2026-11-22T00:00:00Z', to: '2026-11-29T00:00:00Z' }
    expect(checkResults('README.md', readme, { ...results, window: week }).join('\n')).toContain('a window of 7 days')
    const { cycle_p50: _dropped, ...rest } = results.kpis
    expect(checkResults('README.md', readme, { ...results, kpis: rest }).join('\n')).toContain(
      'no figure for the KPI cycle_p50',
    )
  })

  test('the block says the window it was read over', () => {
    expect(renderResults(results)).toContain(results.window.from.slice(0, 10))
  })
})
