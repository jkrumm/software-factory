import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import {
  FACTS_EXAMPLE,
  filingAdvice,
  lightAdvice,
  lightChecklist,
  outOfScope,
  textFacts,
} from '@software-factory/contract'

const good = {
  what: 'src/export/stream.ts and its test',
  change: 'Page the export in src/export/stream.ts.',
  acceptance: '`bun test test/export.test.ts` passes.',
  decided: "Pages of 500 rows: the filer's.",
  not: 'The import path.',
}

describe('lightChecklist', () => {
  test('a filing that meets every item misses none', () => {
    expect(lightChecklist(good)).toEqual([])
    expect(lightChecklist(FACTS_EXAMPLE)).toEqual([])
    expect(lightAdvice(good)).toBeNull()
  })

  test('paths: what and change name no file, or more than five', () => {
    expect(lightChecklist({ ...good, what: 'the export button', change: 'make it faster' })).toEqual(['paths'])
    const six = Array.from({ length: 6 }, (_, i) => `src/f${i}.ts`).join(', ')
    expect(lightChecklist({ ...good, what: six })).toEqual(['paths'])
    expect(
      lightChecklist({ ...good, what: six.replace(', src/f5.ts', ''), change: 'src/f1.ts:12 and src/f2.ts#L3' }),
    ).toEqual([])
  })

  test('check: acceptance holds no code span', () => {
    expect(lightChecklist({ ...good, acceptance: 'make check passes' })).toEqual(['check'])
    for (const acceptance of [undefined, null, '', []])
      expect(lightChecklist({ ...good, acceptance })).toEqual(['check'])
  })

  test('choice: change or decided leaves a choice open', () => {
    for (const word of [
      'either',
      'Whichever',
      'TBD',
      'to be decided',
      'decide whether',
      'choose between',
      'up to the lead',
    ]) {
      expect(lightChecklist({ ...good, change: `Write it, ${word} way.` })).toEqual(['choice'])
      expect(lightChecklist({ ...good, decided: `${word} one` })).toEqual(['choice'])
    }
    expect(lightChecklist({ ...good, why: 'either is fine here' })).toEqual([])
    expect(lightChecklist({ ...good, change: 'neither of them' })).toEqual([])
  })

  test('not: the key is empty', () => {
    for (const not of [undefined, null, '  ', [], {}, 'null']) expect(lightChecklist({ ...good, not })).toEqual(['not'])
  })

  test('scope: a word that keeps a small off the light seat, in any fact', () => {
    for (const word of [
      'a migration',
      'the auth flow',
      'new permissions',
      'policy.ts',
      'a breaking change',
      'the public API',
      'a new route',
      '0001_x.sql',
    ])
      expect(lightChecklist({ ...good, why: `touches ${word}` })).toEqual(['scope'])
    expect(outOfScope('cost tokens per Issue')).toBe(false)
  })
})

describe('lightAdvice', () => {
  test('names one sentence per missed item when one or two miss', () => {
    expect(lightAdvice({ ...good, not: '' })).toBe('one edit from the light seat: say in not what is out of scope')
    expect(lightAdvice({ ...good, not: '', acceptance: 'passes' })).toBe(
      'one edit from the light seat: put a command in acceptance, in backticks; say in not what is out of scope',
    )
  })

  test('says nothing with three misses or a scope word', () => {
    expect(lightAdvice({ ...good, not: '', acceptance: 'passes', what: 'x', change: 'y' })).toBeNull()
    expect(lightAdvice({ ...good, not: '', why: 'a migration' })).toBeNull()
  })

  test('reaches filingAdvice as its last line, and never refuses', () => {
    expect(filingAdvice(good)).toEqual([])
    expect(filingAdvice({ ...good, not: '' })).toEqual([expect.stringContaining('one edit from the light seat')])
  })
})

test('a facts note read back as text gives the same items as the facts it came from', () => {
  // the shape of apps/server/src/kernel/sheet.ts sheetText: the head line, then `name: value` lines, a value that is not a
  // string as its JSON (an empty key as null)
  const text = [
    'Plan row x.',
    ...Object.entries({ ...good, not: null }).map(([k, v]) => `${k}: ${v === null ? 'null' : v}`),
  ].join('\n')
  expect(lightChecklist(textFacts(text))).toEqual(['not'])
  expect(lightChecklist(textFacts(text.replace('not: null', 'not: ')))).toEqual(['not'])
})

describe('five real plan-row Issues', () => {
  const rows = JSON.parse(readFileSync(new URL('./fixtures/plan-row-facts.json', import.meta.url), 'utf8')) as {
    issue: number
    row: string
    facts: Record<string, string>
  }[]

  test('are read as the checklist reads them', () => {
    const result = Object.fromEntries(rows.map((r) => [`issue_${r.issue} ${r.row}`, lightChecklist(r.facts)]))
    console.log(JSON.stringify(result, null, 2))
    expect(result).toEqual({
      'issue_5181 wv-health-rule': ['check'],
      'issue_5161 cli-issue-show-plain': [],
      'issue_5159 cli-error-fix': ['paths'],
      'issue_5180 wv-ship-split': ['paths', 'check', 'scope'],
      'issue_5173 pl-light-checklist': ['paths', 'check', 'choice', 'scope'],
    })
    expect(lightAdvice(rows[0]?.facts ?? {})).toContain('put a command in acceptance')
  })
})
