import { describe, expect, test } from 'bun:test'
import { VERB_CALLERS, VERB_DOCS, verbIndex } from '@software-factory/contract'
import { buildBrief } from '../../src/domains/leads/brief.ts'
import { issueId } from '../../src/kernel/ids.ts'

// The line that says how a project ships (plan row ld-ways-brief): one line above the checks, built from the project's way.

const input = {
  issue: { id: issueId(7), number: 7, repo: 'example', title: 'a filed Issue', kind: 'feature', origin: 'you' },
  attempt: 1,
  worktree: { path: '/w/factory-7-1', branch: 'factory/7-1' },
  notes: [],
  notesMore: 0,
  verbs: verbIndex({ caller: 'agent', docs: VERB_DOCS, callers: VERB_CALLERS }).join('\n'),
  checks: { fast: 'make check-fast', full: 'make check', ci: true },
  mergeGuard: true,
}

/** The brief of a project with a cadence and checks at master, for this input: the line may not make it longer. */
const BRIEF_WITH_CADENCE_BEFORE_THE_LINE = 12185

const batchAndTimer = { tests: 'together', releases: 'together' } as const
const neither = { tests: 'each', releases: 'each' } as const

describe('the line on how a project ships', () => {
  test('a project with a batch and a timer says so, above the checks, and is no longer than at master', () => {
    const brief = buildBrief({ ...input, shipping: batchAndTimer, cadence: '2h' })
    expect(brief).toContain(
      '## How it ships\n\nIts tests run in a batch and its releases on a timer. No extra full suite or deploy by hand.',
    )
    expect(brief.indexOf('## How it ships')).toBeLessThan(brief.indexOf('## Checks in this repo'))
    expect(brief).toContain('## Releases in this project')
    expect(Buffer.byteLength(brief)).toBeLessThanOrEqual(BRIEF_WITH_CADENCE_BEFORE_THE_LINE)
  })

  test('a project with neither says each change is tested and released by itself, with no release section', () => {
    const brief = buildBrief({ ...input, shipping: neither })
    expect(brief).toContain(
      'Its tests run before every change and its releases by each change. No extra full suite or deploy by hand.',
    )
    expect(brief).not.toContain('## Releases in this project')
  })

  test('a project the factory does not deploy is not said to release nothing at all', () => {
    const brief = buildBrief({ ...input, shipping: { tests: 'together', releases: 'none' } })
    expect(brief).toContain(
      'Its tests run in a batch, and the factory releases nothing of it: a workflow of the repo may. No extra full suite',
    )
    expect(brief).not.toContain('not at all')
  })

  test('a work repo, which has no way, gets the brief of today', () => {
    expect(buildBrief({ ...input, shipping: null })).toBe(buildBrief(input))
  })

  test('only the factory repo names its page', () => {
    expect(buildBrief({ ...input, shipping: neither, shippingPage: true })).toContain('docs/shipping.md')
    expect(buildBrief({ ...input, shipping: neither })).not.toContain('docs/shipping.md')
  })
})
