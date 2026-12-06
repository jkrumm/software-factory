import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { issueShowPlain } from '../src/plain-forms.ts'

// Recorded `issue show` answers (the live server, 6 Dec 2026); the home directory is redacted.
const recorded = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/issue-show/${name}.json`, import.meta.url), 'utf8'))

describe('issue show --format plain', () => {
  test('every recorded Issue stays under 1,500 bytes and ends with the pointer to the JSON', () => {
    for (const name of ['queued-5248', 'held-5110', 'shipped-5153']) {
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

  test('a held Issue names its owner wait and each open Errand by id', () => {
    const text = issueShowPlain(recorded('held-5110'))
    expect(text.split('\n')[0]).toBe('issue_5110\tin work\ton you\tdotfiles\tsonnet high (lead)')
    expect(text).toContain('waits:\tthe owner; errand')
    expect(text).toContain('errand:\terrand_01a24b1b-c6b6-7624-a4ee-795ea310daf6\t')
    expect(text).not.toContain('errand_01a248ec')
    expect(text.split('\n')[3]).toMatch(/^2026-12-06 11:27\terrand_raised\t/)
  })

  test('a shipped Issue has no wait and states its accepted ship in one line', () => {
    const lines = issueShowPlain(recorded('shipped-5153')).split('\n')
    expect(lines[0]).toBe('issue_5153\tclosed\tdone\tsoftware-factory\thaiku high (light)')
    expect(lines.some((line) => line.startsWith('waits:'))).toBe(false)
    expect(lines).toContain('ship:\tattempt 1; 3 of 4 met; 2 commits; review covered; watch passed')
    expect(lines[1]).toMatch(/\twatch_passed\tThe watch passed\.$/)
  })
})
