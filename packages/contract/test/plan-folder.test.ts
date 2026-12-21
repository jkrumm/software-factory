import { describe, expect, test } from 'bun:test'
import { stringify } from 'yaml'
import type { PlanRow } from '../src/plan-file.ts'
import {
  folderOk,
  fromLegacyRow,
  isReadRow,
  PlanRowFile,
  parsePlanFolder,
  parsePlanMd,
  ROW_FIELD_ORDER,
  toLegacyRow,
} from '../src/plan-folder.ts'
import { PLAN_LIMITS } from '../src/planning.ts'

const FIELDS = [
  'title',
  'kind',
  'seat',
  'lane',
  'repo',
  'prio',
  'after',
  'after_needs',
  'not_before',
  'after_days',
  'checkpoint',
  'facts',
] as const

const row = (extra: Record<string, unknown> = {}) => stringify({ title: 'A row', facts: { why: 'x' }, ...extra })

/** One row of each shape a legacy plan writes. */
const SAMPLES: PlanRow[] = [
  { key: 'read', title: 'A read', facts: { why: 'x' }, kind: 'chore', after: ['build'], after_days: 7 },
  { key: 'dated', title: 'A dated row', facts: { why: 'x' }, not_before: '2027-01-05', prio: 1 },
]

describe('the legacy plan through the row file', () => {
  test('a legacy row converts and back with 0 mismatches', () => {
    const mismatches: string[] = []
    for (const legacy of SAMPLES) {
      const from = fromLegacyRow({ row: legacy })
      if (!from.ok) {
        mismatches.push(from.message)
        continue
      }
      const back = toLegacyRow(from.value)
      if (!back.ok) {
        mismatches.push(back.message)
        continue
      }
      expect(back.value.key).toBe(legacy.key)
      for (const field of FIELDS)
        if (JSON.stringify(back.value[field]) !== JSON.stringify(legacy[field]))
          mismatches.push(`${legacy.key}.${field}`)
    }
    expect(mismatches).toEqual([])
  })

  test('adopted rows have no row file', () => {
    expect(fromLegacyRow({ row: { key: 'old', issue: 1 } }).ok).toBe(false)
  })

  test('every converted row is a valid row file and the folder of them parses without an error', () => {
    const files: Record<string, string> = {}
    for (const legacy of SAMPLES) {
      const from = fromLegacyRow({ row: legacy })
      if (from.ok) files[`${from.value.key}.yaml`] = stringify(from.value.file)
    }
    const folder = parsePlanFolder({ files })
    expect(folder.problems.filter((p) => p.level === 'error')).toEqual([])
    expect(folder.rows.length).toBe(SAMPLES.length)
  })

  test('a written row file keeps the field order', () => {
    const from = fromLegacyRow({ row: SAMPLES[0] as PlanRow })
    if (!from.ok) throw new Error(from.message)
    const names = Object.keys(from.value.file)
    expect(names).toEqual(ROW_FIELD_ORDER.filter((name) => names.includes(name)))
    expect(names.at(-1)).toBe('facts')
  })
})

describe('the legacy form of a row file', () => {
  const file = (extra: Record<string, unknown>) => PlanRowFile.parse({ title: 'A', facts: { why: 'x' }, ...extra })

  test('needs with days is after, shipped and after_days', () => {
    const out = toLegacyRow({
      key: 'a',
      file: file({
        needs: [
          { row: 'b', days: 7 },
          { row: 'c', days: 7 },
        ],
      }),
    })
    expect(out.ok && out.value).toMatchObject({ after: ['b', 'c'], after_needs: 'shipped', after_days: 7 })
  })

  test('a date gate is not_before; the latest wins', () => {
    const out = toLegacyRow({ key: 'a', file: file({ gates: [{ date: '2026-12-01' }, { date: '2026-12-09' }] }) })
    expect(out.ok && out.value.not_before).toBe('2026-12-09')
  })

  test.each([
    ['an Issue need', { needs: ['#5156'] }],
    ['an owner gate', { gates: [{ owner: 'which one?' }] }],
    ['after beside needs', { after: ['b'], needs: ['c'] }],
    ['needs of different days', { needs: ['b', { row: 'c', days: 3 }] }],
  ])('%s has no legacy form', (_name, extra) => {
    expect(toLegacyRow({ key: 'a', file: file(extra) }).ok).toBe(false)
  })
})

describe('parsePlanFolder', () => {
  const problem = (files: Record<string, string>, legacyKeys?: string[]) =>
    parsePlanFolder({ files, legacyKeys }).problems

  test('a plain folder parses; done rows carry issue and outcome', () => {
    const folder = parsePlanFolder({
      files: {
        'plan.md':
          '---\nproduct: software-factory\ntitle: Plans\nappetite: {usd: 10, days: 5}\ndecided:\n  - {date: 2026-12-06, words: YAML stays}\n---\nBody\n',
        'a.yaml': row({ needs: ['b', '#12', 'other:x'] }),
        'done/b.yaml': row({ issue: 7, outcome: 'done', closed: '2026-12-01' }),
      },
    })
    expect(folder.problems).toEqual([])
    expect(folder.rows.map((r) => [r.key, r.done])).toEqual([
      ['a', false],
      ['b', true],
    ])
    expect(folder.plan?.front.appetite).toEqual({ usd: 10, days: 5 })
    expect(folder.plan?.body).toBe('Body\n')
  })

  test('a key in both layouts is refused, naming both files', () => {
    const found = problem({ 'a.yaml': row() }, ['a'])
    expect(found).toEqual([
      expect.objectContaining({ file: 'a.yaml', level: 'error', message: expect.stringContaining('docs/plan.yaml') }),
    ])
  })

  test('a key in open and done is refused, naming both files', () => {
    const found = problem({ 'a.yaml': row(), 'done/a.yaml': row({ issue: 1, outcome: 'done' }) })
    expect(found).toHaveLength(1)
    expect(found[0]?.level).toBe('error')
    expect(found[0]?.message).toContain('a.yaml')
    expect(found[0]?.file).toBe('done/a.yaml')
  })

  test('a file name that is not a key is refused', () => {
    const found = problem({ 'Not_A_Key.yaml': row(), 'b.yml': row() })
    expect(found.map((p) => [p.file, p.level]).sort()).toEqual([
      ['Not_A_Key.yaml', 'error'],
      ['b.yml', 'error'],
    ])
  })

  test('an unknown field is refused', () => {
    const found = problem({ 'a.yaml': row({ stable_days: 7 }) })
    expect(found).toEqual([expect.objectContaining({ file: 'a.yaml', level: 'error' })])
    expect(problem({ 'a.yaml': row({ issue: 3 }) })[0]?.level).toBe('error')
    expect(problem({ 'a.yaml': row({ checkpoint: 'spec' }) })[0]?.level).toBe('error')
  })

  test('a cycle across needs and after is refused', () => {
    const found = problem({ 'a.yaml': row({ after: ['b'] }), 'b.yaml': row({ needs: [{ row: 'a', days: 2 }] }) })
    expect(found).toEqual([
      expect.objectContaining({ file: 'a.yaml', level: 'error', message: expect.stringContaining('a -> b -> a') }),
    ])
  })

  test('a file over 64 KiB is refused', () => {
    const big = row({ facts: { why: 'x'.repeat(PLAN_LIMITS.maxRowFileBytes) } })
    expect(problem({ 'a.yaml': big })).toEqual([
      expect.objectContaining({ file: 'a.yaml', level: 'error', message: expect.stringContaining('65536') }),
    ])
  })

  test('an unknown reference is a warning, not an error', () => {
    const folder = parsePlanFolder({ files: { 'a.yaml': row({ after: ['ghost'] }) } })
    expect(folder.problems).toEqual([expect.objectContaining({ file: 'a.yaml', level: 'warning' })])
    expect(folderOk(folder)).toBe(true)
  })

  test('a known legacy key is no unknown reference', () => {
    expect(problem({ 'a.yaml': row({ after: ['old'] }) }, ['old'])).toEqual([])
  })

  test('more than the after limit is refused', () => {
    const many = Array.from({ length: PLAN_LIMITS.maxAfter + 1 }, (_, i) => `r${i}`)
    const found = problem({ 'a.yaml': row({ after: many }) })
    expect(found.some((p) => p.level === 'error' && p.file === 'a.yaml')).toBe(true)
  })

  test('a cycle through the legacy plan is refused', () => {
    const folder = parsePlanFolder({
      files: { 'a.yaml': row({ needs: ['old'] }) },
      legacyKeys: ['old'],
      legacyEdges: new Map([['old', ['a']]]),
    })
    expect(folder.problems).toEqual([
      expect.objectContaining({ file: 'a.yaml', level: 'error', message: expect.stringContaining('cycle') }),
    ])
  })

  test('a row that waits for itself through its own project prefix is refused, only for that project', () => {
    const files = { 'a.yaml': row({ after: ['p:a'] }) }
    expect(parsePlanFolder({ files, project: 'p' }).problems).toEqual([
      expect.objectContaining({ file: 'a.yaml', level: 'error', message: 'row a waits for itself' }),
    ])
    expect(parsePlanFolder({ files, project: 'q' }).problems).toEqual([])
  })

  test('a cycle through a project prefix is refused', () => {
    const folder = parsePlanFolder({
      files: { 'a.yaml': row({ after: ['p:b'] }), 'b.yaml': row({ after: ['a'] }) },
      project: 'p',
    })
    expect(folder.problems).toEqual([
      expect.objectContaining({ file: 'a.yaml', level: 'error', message: 'after and needs form a cycle: a -> b -> a' }),
    ])
  })

  test('a second plan.md is refused, naming the first', () => {
    const md = '---\nproduct: p\ntitle: T\n---\n'
    const found = problem({ 'x/plan.md': md, 'y/plan.md': md })
    expect(found).toEqual([
      expect.objectContaining({ file: 'y/plan.md', level: 'error', message: expect.stringContaining('x/plan.md') }),
    ])
  })

  test('a done outcome is any Issue outcome or shipped_elsewhere', () => {
    for (const outcome of ['done', 'dropped', 'healed', 'cancelled', 'shipped_elsewhere'])
      expect(problem({ 'done/a.yaml': row({ issue: 1, outcome }) })).toEqual([])
    expect(problem({ 'done/a.yaml': row({ issue: 1, outcome: 'lost' }) })[0]?.level).toBe('error')
  })

  test('a plan.md over 64 KiB is refused', () => {
    const big = `---\nproduct: p\ntitle: T\n---\n${'x'.repeat(PLAN_LIMITS.maxRowFileBytes)}`
    expect(problem({ 'plan.md': big })).toEqual([expect.objectContaining({ file: 'plan.md', level: 'error' })])
  })

  test('chunks: absent, written, or refused when a segment is in two chunks or a name has none', () => {
    const md = (chunks: string) => `---\nproduct: p\ntitle: T\n${chunks}---\n`
    const ok = parsePlanMd(md(''))
    expect(ok.ok && ok.front.chunks).toBeUndefined()
    const named = parsePlanMd(md('chunks:\n  Launch: [v1, cutover]\n  Budgets: [budgets]\n'))
    expect(named.ok && named.front.chunks).toEqual({ Launch: ['v1', 'cutover'], Budgets: ['budgets'] })
    const twice = parsePlanMd(md('chunks:\n  Launch: [v1, cutover]\n  Early: [v1]\n'))
    expect(twice).toEqual({ ok: false, message: expect.stringContaining('segment v1 is in chunks Launch and Early') })
    expect(parsePlanMd(md('chunks:\n  Launch: []\n')).ok).toBe(false)
    expect(problem({ 'x/plan.md': md('chunks:\n  A: [v1]\n  B: [v1]\n') })).toEqual([
      expect.objectContaining({ file: 'x/plan.md', level: 'error', unread: true }),
    ])
  })

  test('name, about and outcome: written whole, or refused past their limits', () => {
    const md = (front: string) => `---\nproduct: p\ntitle: T\n${front}---\n`
    const named = parsePlanMd(md('name: Plan names\nabout: [software-factory, dotfiles]\noutcome: A plan says it.\n'))
    expect(named.ok && named.front).toMatchObject({
      name: 'Plan names',
      about: ['software-factory', 'dotfiles'],
      outcome: 'A plan says it.',
    })
    for (const bad of [
      'name: one two three four\n',
      'about: []\n',
      'about: [Not A Project]\n',
      'about: [a, a]\n',
      `outcome: ${'x'.repeat(201)}\n`,
    ])
      expect(parsePlanMd(md(bad)).ok).toBe(false)
  })

  test('later: empty, a window and a full block parse; past their limits they are refused', () => {
    const md = (later: string) => `---\nproduct: p\ntitle: T\nlater: ${later}\n---\n`
    for (const good of [
      '{}',
      '{window: {from: 2027-03}}',
      "{window: {from: 2027-03, to: 2027-03}, when: 'after the launch', after: [software-factory/demo, a/b]}",
    ])
      expect(parsePlanMd(md(good)).ok).toBe(true)
    for (const bad of [
      '{window: {from: 2027-13}}',
      '{window: {from: 2027-03-01}}',
      '{window: {from: 2027-03, to: 2027-02}}',
      '{after: [a/1, a/2, a/3, a/4, a/5, a/6]}',
      '{after: [a/b, a/b]}',
      '{after: []}',
      `{when: ${'x'.repeat(201)}}`,
      '{someday: true}',
    ])
      expect(parsePlanMd(md(bad)).ok).toBe(false)
  })

  test('a row is a read when it measures or came from the read template', () => {
    const read = (extra: Partial<PlanRowFile>) => isReadRow({ title: 'A row', facts: {}, ...extra })
    expect(read({ measures: 'lead time after 7 days' })).toBe(true)
    expect(read({ template: 'read@1a2b3c4' })).toBe(true)
    expect(read({})).toBe(false)
    expect(read({ template: 'build@1a2b3c4' })).toBe(false)
  })

  test('a bad plan.md is refused with its file', () => {
    expect(parsePlanMd('no frontmatter').ok).toBe(false)
    expect(problem({ 'x/plan.md': '---\nproduct: p\n---\n' })).toEqual([
      expect.objectContaining({ file: 'x/plan.md', level: 'error' }),
    ])
  })
})
