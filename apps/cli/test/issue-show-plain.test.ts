import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { OPERATION_EXTENSIONS } from '../src/filing.ts'
import { issueShowPlain } from '../src/plain-forms.ts'

// Recorded `issue show` answers (the live server, 6 Dec 2026); the home directory is redacted.
const recorded = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/issue-show/${name}.json`, import.meta.url), 'utf8'))

describe('issue show --format plain', () => {
  test('the factory registers the form as the plain of issue show', () => {
    expect(OPERATION_EXTENSIONS['issue.show']?.plain).toBe(issueShowPlain)
  })

  test('every recorded Issue stays under 1,500 bytes and ends with the pointer to the JSON', () => {
    for (const name of ['queued-5248', 'held-4783', 'shipped-5153']) {
      const text = issueShowPlain(recorded(name))
      expect(Buffer.byteLength(text)).toBeLessThan(1500)
      expect(text.split('\n').at(-1)).toBe('more:\tsessions, triage, notes and artifacts: --format json')
    }
  })

  test('a queued Issue shows its state, what it waits on and its newest event', () => {
    const lines = issueShowPlain(recorded('queued-5248')).split('\n')
    expect(lines[0]).toBe('issue_5248\tnot started\tthe host\tfinances\thaiku high (light)')
    expect(lines).toContain('waits:\tthe host')
    expect(lines[2]).toMatch(/^2026-12-06 15:37\tsettled\tSettled; not started yet\.$/)
  })

  test('a held Issue shows its timer wait and its newest event', () => {
    const lines = issueShowPlain(recorded('held-4783')).split('\n')
    expect(lines[0]).toBe('issue_4783\tin work\ton a timer\tlinewatch\tsonnet high (lead)')
    expect(lines[1]).toBe('waits:\ttimer')
    expect(lines.some((line) => line.startsWith('errand:'))).toBe(false)
    expect(lines[2]).toMatch(/^2026-12-04 03:31\tdeferred\tDeferred: Gate unmet/)
  })

  test('an accepted ship that stated no acceptance says so', () => {
    const shipped = recorded('shipped-5153') as { shipping: { acceptance: unknown }[] }
    const unstated = { ...shipped, shipping: shipped.shipping.map((ship) => ({ ...ship, acceptance: [] })) }
    expect(issueShowPlain(unstated)).toContain(
      'ship:\tattempt 1; no acceptance stated; 2 commits; review covered; watch passed',
    )
  })

  test('the stored Decided and Idea lines of the accepted ship are printed, one line each', () => {
    const shipped = recorded('shipped-5153') as { shipping: object[] }
    const withLines = {
      ...shipped,
      shipping: shipped.shipping.map((ship) => ({
        ...ship,
        decided: ['Took A. Revert: git revert it', 'Took B. Revert: drop the flag'],
        idea: ['Cache it. Why: slow'],
      })),
    }
    const lines = issueShowPlain(withLines).split('\n')
    expect(lines).toContain('decided:\tTook A. Revert: git revert it')
    expect(lines).toContain('decided:\tTook B. Revert: drop the flag')
    expect(lines).toContain('idea:\tCache it. Why: slow')
    expect(lines.at(-1)).toBe('more:\tsessions, triage, notes and artifacts: --format json')
  })

  test('a shipped Issue has no wait and states its accepted ship in one line', () => {
    const lines = issueShowPlain(recorded('shipped-5153')).split('\n')
    expect(lines[0]).toBe('issue_5153\tclosed\tdone\tsoftware-factory\thaiku high (light)')
    expect(lines.some((line) => line.startsWith('waits:'))).toBe(false)
    expect(lines).toContain('ship:\tattempt 1; 3 of 4 met; 2 commits; review covered; watch passed')
    expect(lines[1]).toMatch(/\twatch_passed\tThe watch passed\.$/)
  })
})
