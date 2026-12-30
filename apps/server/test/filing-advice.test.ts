import { describe, expect, test } from 'bun:test'
import { FACTS_EXAMPLE, filingAdvice, textFacts } from '@software-factory/contract'
import { parsePlan, planAdvice } from '@software-factory/contract/plan'
import { createApp } from '../src/api/app.ts'
import { type IntakeApi, unwiredIntake } from '../src/api/intake.ts'
import { ok } from '../src/kernel/result.ts'

const good = { what: 'src/export/stream.ts', acceptance: '`make check` passes', not: 'The import path.' }

/** The advice without the light-seat line, which has its own test. */
const core = (advice: readonly string[] | undefined) =>
  advice?.filter((line) => !line.startsWith('one edit from the light seat'))

describe('filingAdvice', () => {
  test('says nothing about the example, or a directory as the scope', () => {
    expect(filingAdvice(FACTS_EXAMPLE)).toEqual([])
    expect(core(filingAdvice({ ...good, what: 'The Console under apps/console.' }))).toEqual([])
    expect(core(filingAdvice({ ...good, what: ['Makefile'] }))).toEqual([])
  })

  test('names a missing acceptance and a what with no path', () => {
    expect(core(filingAdvice({ what: good.what }))).toEqual([expect.stringContaining('acceptance is missing')])
    for (const what of ['the export button and/or the n/a case', 'see https://example.com/a/b.ts', '', undefined])
      expect(core(filingAdvice({ ...good, what }))).toEqual([expect.stringContaining('what names no path')])
    expect(core(filingAdvice({}))).toHaveLength(2)
    for (const acceptance of [null, '  ', [], {}])
      expect(core(filingAdvice({ ...good, acceptance }))).toEqual([expect.stringContaining('acceptance is missing')])
  })

  test('advises a split above ten files, counting a file once and nothing under not', () => {
    const files = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.ts:12`).join(', ')
    expect(
      core(filingAdvice({ ...good, what: files(10), change: 'src/f1.ts#L3-L9 and f2.ts.', not: 'src/other.ts' })),
    ).toEqual([])
    expect(core(filingAdvice({ ...good, what: files(11).replaceAll(':12', ':12-30') }))).toHaveLength(1)
    expect(core(filingAdvice({ ...good, what: files(11) }))).toEqual([expect.stringContaining('11 files: split it')])
  })

  test('adds one line when one or two light-checklist items miss, and none otherwise', () => {
    expect(filingAdvice({ ...good, change: 'Write it in src/export/stream.ts.' })).toEqual([])
    expect(filingAdvice({ ...good, not: '' })).toEqual([
      'one edit from the light seat: say in not what is out of scope',
    ])
    expect(filingAdvice({ ...good, not: '', acceptance: 'passes', why: 'needs a migration' })).toEqual([])
  })
})

describe('POST /signals', () => {
  const file = async (body: object, outcome = 'filed') => {
    const intake = {
      ...unwiredIntake,
      file: async () => ok({ outcome, detail: 'new', issue: 'issue_1', signal: '1', reason: null }),
    } as unknown as IntakeApi
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      intake,
      log: () => {},
    })
    const answer = await app.handle(
      new Request('http://localhost/signals', {
        method: 'POST',
        headers: { authorization: 'Bearer owner-token-0123456789', 'content-type': 'application/json' },
        body: JSON.stringify({ from: 'agent:app', title: 't', ...body }),
      }),
    )
    return (await answer.json()) as { advice?: string[] }
  }

  test("advises on an agent's text, and not on feedback, a probe or a drop", async () => {
    expect(core((await file({ text: 'what: src/a.ts' })).advice)).toEqual([
      expect.stringContaining('acceptance is missing'),
    ])
    expect(core((await file({ text: 'what: src/a.ts\nacceptance: passes' })).advice)).toEqual([])
    expect((await file({ from: 'feedback:app' })).advice).toBeUndefined()
    expect((await file({ probe: true })).advice).toBeUndefined()
    expect((await file({}, 'dropped')).advice).toBeUndefined()
  })
})

test("plan check's advice names the row, and the server's own warnings carry none", () => {
  const raw = {
    version: 1,
    rows: [
      { key: 'thin', title: 't', facts: { why: 'w' } },
      { key: 'old', issue: 1 },
    ],
  }
  const parsed = parsePlan(raw)
  if (!parsed.ok) throw new Error(parsed.message)
  expect(parsed.warnings).toEqual([])
  expect(planAdvice(parsed.plan, 'app')).toEqual([
    expect.stringContaining('row thin: what names no path'),
    expect.stringContaining('row thin: acceptance is missing'),
  ])
})

test('plan check warns on facts with no why and on facts over 3,000 characters', () => {
  const base = { what: 'src/a.ts', acceptance: 'passes' } // 14 characters
  const row = (key: string, facts: Record<string, unknown>) => ({ key, title: 't', facts })
  const parsed = parsePlan({
    version: 1,
    rows: [
      row('nowhy', base),
      row('blank', { ...base, why: '  ' }),
      row('null', { ...base, why: null }),
      row('empty', { ...base, why: [] }),
      row('blanks', { ...base, why: ['  ', ''] }),
      row('nested', { ...base, why: [null, {}] }),
      row('full', { ...base, why: 'w', change: 'x'.repeat(3000 - 15) }),
      row('over', { ...base, why: 'w', change: 'x'.repeat(3001 - 15) }),
      row('both', { ...base, change: 'x'.repeat(3000) }),
    ],
  })
  if (!parsed.ok) throw new Error(parsed.message)
  const advice = planAdvice(parsed.plan, 'app').filter((line) => !line.includes('one edit from the light seat'))
  expect(advice).toEqual([
    "row nowhy: facts.why is missing: say why in the owner's words and the evidence",
    "row blank: facts.why is missing: say why in the owner's words and the evidence",
    "row null: facts.why is missing: say why in the owner's words and the evidence",
    "row empty: facts.why is missing: say why in the owner's words and the evidence",
    "row blanks: facts.why is missing: say why in the owner's words and the evidence",
    "row nested: facts.why is missing: say why in the owner's words and the evidence",
    'row over: the facts hold 3001 characters (over 3000): cut to the outcome and the check',
    "row both: facts.why is missing: say why in the owner's words and the evidence",
    'row both: the facts hold 3014 characters (over 3000): cut to the outcome and the check',
  ])
})

describe('the large-change warning', () => {
  const warned = (change: unknown, project = 'software-factory', repo?: string) => {
    const facts = { why: 'w', what: 'src/a.ts', acceptance: 'passes', not: 'n', change }
    const parsed = parsePlan({ version: 1, rows: [{ key: 'big', title: 't', facts, repo }] })
    if (!parsed.ok) throw new Error(parsed.message)
    return planAdvice(parsed.plan, project).filter((line) => line.includes('800 changed lines'))
  }
  const steps = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. s`).join('\n')

  test('warns from 1,200 characters or six numbered steps, and on a list by its items', () => {
    expect(warned('x'.repeat(1200))).toEqual([
      'row big: likely over 800 changed lines (1200 characters, 0 steps in change; 8 of 10 such steps were): split it if a part can ship alone',
    ])
    expect(warned('x'.repeat(1199))).toEqual([])
    expect(warned(steps(6))).toHaveLength(1)
    expect(warned(steps(5))).toEqual([])
    expect(warned(['a', 'b', 'c', 'd', 'e', 'f'])).toHaveLength(1)
    expect(warned(['a', 'b', 'c', 'd', 'e'])).toEqual([])
  })

  test("is this repo's alone, by the row's repo before the plan's project", () => {
    expect(warned(steps(6), 'app')).toEqual([])
    expect(warned(steps(6), 'software-factory', 'app')).toEqual([])
    expect(warned(steps(6), 'app', 'software-factory')).toHaveLength(1)
  })
})

describe('textFacts', () => {
  test('reads key lines with what follows each, and ignores the prose before the first', () => {
    const text = 'Seen today.\nwhy: it fails\nwhat: src/a.ts\nchange:\n1. one\n2. two\nNote: kept\nacceptance: passes'
    expect(textFacts(text)).toEqual({
      why: 'it fails',
      what: 'src/a.ts',
      change: '1. one\n2. two\nNote: kept',
      acceptance: 'passes',
    })
    expect(textFacts('what: src/a.ts\r\nacceptance: passes')).toEqual({ what: 'src/a.ts', acceptance: 'passes' })
    expect(textFacts('nothing: here')).toEqual({})
  })
})
