import { describe, expect, test } from 'bun:test'
import type { ShipAnswer } from '@software-factory/contract'
import { shipNotice, syncNotice } from '../src/plain-forms.ts'

const SHA = 'a'.repeat(40)
const BASE = 'b'.repeat(40)

const shipped = (review: Extract<ShipAnswer['evidence'][number], { kind: 'review' }>): ShipAnswer => ({
  result: 'applied',
  issue: { id: 'issue_1', state: 'working', waitReason: null, outcome: null, version: 1 },
  evidence: [{ kind: 'commits', commits: [SHA], landedAt: SHA, mergedAt: null, deploys: true, paths: [] }, review],
})

const review = (patch: Partial<Parameters<typeof shipped>[0]>): Parameters<typeof shipped>[0] => ({
  kind: 'review',
  status: 'covered',
  tier: 'standard',
  ranges: [{ base: BASE, head: SHA }],
  uncovered: [],
  reason: null,
  ...patch,
})

describe('shipNotice', () => {
  test('a covered or not required review says nothing', () => {
    expect(shipNotice(shipped(review({})))).toBe('')
    expect(shipNotice(shipped(review({ status: 'not_required', tier: 'none' })))).toBe('')
  })

  test('an uncovered review names the commits and the ranges to /review', () => {
    const notice = shipNotice(
      shipped(
        review({
          status: 'uncovered',
          uncovered: [{ sha: SHA, subject: 'feat: x', required: 'deep' }],
          reason: 'agw does not cover the range',
        }),
      ),
    )
    expect(notice).toContain(`${SHA.slice(0, 12)} needs deep`)
    expect(notice).toContain(`Run /review on ${BASE.slice(0, 12)}..${SHA.slice(0, 12)} --min standard`)
  })

  test('an unread review names why, and an answer with no review line says nothing', () => {
    expect(shipNotice(shipped(review({ status: 'unknown', tier: null, reason: 'agw review covered exited 1' })))).toBe(
      'review: not read (agw review covered exited 1)',
    )
    expect(shipNotice({ ...shipped(review({})), evidence: [] })).toBe('')
  })
})

describe('shipNotice of the acceptance', () => {
  const stated = (unstated?: number[]): ShipAnswer => ({
    ...shipped(review({})),
    evidence: [
      ...shipped(review({})).evidence,
      { kind: 'acceptance', statements: [{ status: 'not_met', text: 'x' }], ...(unstated ? { unstated } : {}) },
    ],
  })

  test('a line that stated neither status is named by number', () => {
    expect(shipNotice(stated([2]))).toBe('line 2 stated neither met nor not met: stored as not met')
    expect(shipNotice(stated([2, 3]))).toBe('lines 2, 3 stated neither met nor not met: stored as not met')
    expect(shipNotice(stated())).toBe('')
  })

  test('a met line on a workflow with no successful run is named by number, with what to read in it', () => {
    const answer = stated()
    const notice = shipNotice({
      ...answer,
      evidence: answer.evidence.map((line) => (line.kind === 'acceptance' ? { ...line, unproven: [1] } : line)),
    })
    expect(notice).toStartWith(
      'line 1 stated met on a workflow with no successful run on the shipped head: stored as not met',
    )
    expect(notice).toContain('that has not finished is no proof yet')
  })

  test('a ship that states no line says so and how to add them', () => {
    const silent = shipped(review({}))
    const notice = shipNotice({
      ...silent,
      result: 'replayed',
      evidence: [...silent.evidence, { kind: 'acceptance', statements: [] }],
    })
    expect(notice).toStartWith('acceptance: this ship states no line.')
    expect(notice).toContain('the same --call')
  })

  test('a repeat that keeps the stored lines says so', () => {
    expect(shipNotice({ ...stated(), acceptanceKept: true })).toStartWith(
      'acceptance: this repeat of the call states other lines',
    )
    expect(shipNotice({ ...stated(), acceptanceKept: undefined })).toBe('')
  })

  test('a repeat that states other Decided lines than the stored ones says so', () => {
    expect(shipNotice({ ...stated(), decidedKept: true })).toStartWith('decided: this repeat of the call states other')
    expect(shipNotice({ ...stated(), decidedKept: undefined })).toBe('')
  })

  test('it comes before the review notice', () => {
    const answer = stated([1])
    const notice = shipNotice({
      ...answer,
      evidence: answer.evidence.map((line) =>
        line.kind === 'review' ? { ...line, status: 'unknown' as const, tier: null, reason: 'x' } : line,
      ),
    })
    expect(notice).toBe('line 1 stated neither met nor not met: stored as not met\nreview: not read (x)')
  })
})

describe('syncNotice', () => {
  const answer = (broken: { project: string; file: 'project.yaml' | 'docs/plan.yaml'; message: string }[]) => ({
    synced: 3,
    broken: broken.map((b) => ({ ...b, issue: null })),
    retired: [],
    errors: [],
  })

  test('a clean sync says nothing', () => {
    expect(syncNotice(answer([]))).toBe('')
  })

  test('each file that does not parse is one line with its project and message', () => {
    const notice = syncNotice(
      answer([
        { project: 'basalt-ui', file: 'docs/plan.yaml', message: 'rows.4.after: at most 20' },
        { project: 'lib', file: 'project.yaml', message: 'leads: expected number' },
      ]),
    )
    expect(notice).toBe(
      'broken: basalt-ui docs/plan.yaml: rows.4.after: at most 20\nbroken: lib project.yaml: leads: expected number',
    )
  })
})
