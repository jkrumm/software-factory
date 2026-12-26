import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { offersProbe } from '../../src/adapters/hygiene/probes/offers.ts'

const base = mkdtempSync(join(tmpdir(), 'factory-hygiene-offers-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

const repo = (text?: string) => {
  const dir = mkdtempSync(join(base, 'repo-'))
  if (text !== undefined) {
    mkdirSync(join(dir, 'packages/accounts/src'), { recursive: true })
    writeFileSync(join(dir, 'packages/accounts/src/offers.json'), text)
  }
  return dir
}
const list = JSON.stringify({ checkedAt: '2026-12-01', offers: [] })

describe('offers probe', () => {
  test('a repo with no list is skipped, a list read this week is clean', async () => {
    expect((await offersProbe(repo(), new Date('2026-12-25T00:00:00Z'))).outcome).toBe('skipped')
    expect((await offersProbe(repo(list), new Date('2026-12-08T23:00:00Z'))).outcome).toBe('clean')
  })

  test('a running offer with no words for a person is named, one with words is not', async () => {
    const offer = { id: 'gift', kind: 'price', from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z' }
    const text = (words?: string) =>
      JSON.stringify({
        checkedAt: '2026-12-08',
        offers: [{ ...offer, accounts: 'all', note: 'n', source: 's', words }],
      })
    const now = new Date('2026-12-09T00:00:00Z')
    expect((await offersProbe(repo(text('Half price')), now)).outcome).toBe('clean')
    expect((await offersProbe(repo(text()), now)).findings.map((f) => f.key)).toEqual(['offers:words'])
  })

  test.each([
    ['older than seven days', list],
    ['that does not read', '{'],
  ])('a list %s is one finding', async (_, text) => {
    const out = await offersProbe(repo(text), new Date('2026-12-09T00:00:00Z'))
    expect(out.findings.map((f) => f.key)).toEqual(['offers:stale'])
  })
})
