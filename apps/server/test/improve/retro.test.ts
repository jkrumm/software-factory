import { expect, test } from 'bun:test'
import { retroText } from '../../src/domains/improve/retro.ts'

const textTo = (to: string): string => retroText({ to, days: 7 })

test('part 3b corrects the CI patterns page in every retro', () => {
  for (const to of ['2026-12-03T00:00:00.000Z', '2026-12-24T00:00:00.000Z']) {
    expect(textTo(to)).toContain('3b. The throughput loop')
    expect(textTo(to)).toContain('docs/ci-patterns.md')
  }
})

test('part 3c reads the release notes in the first week of a month', () => {
  for (const to of ['2026-12-01T00:00:00.000Z', '2026-12-07T00:00:00.000Z']) {
    const text = textTo(to)
    expect(text).toContain('3c. The first retro of the month')
    expect(text).toContain('Sources to watch')
    expect(text).toContain('at most two ideas')
  }
})

test('part 3c is absent outside the first week of a month', () => {
  for (const to of ['2026-12-08T00:00:00.000Z', '2026-12-24T00:00:00.000Z']) {
    const text = textTo(to)
    expect(text).not.toContain('3c.')
    expect(text).not.toContain('at most two ideas')
  }
})
