import { describe, expect, test } from 'bun:test'
import { seatsPlain } from '../src/plain-forms.ts'

describe('read seats --format plain', () => {
  test('prints the mix as a table over the windows and by size, then the rest as lines', () => {
    const text = seatsPlain({
      days: 7,
      window: { from: '2026-11-22T00:00:00.000Z', to: '2026-11-29T00:00:00.000Z' },
      mix: {
        tiers: [
          { tier: 'sonnet', issues: 3, share: 0.75 },
          { tier: 'haiku', issues: 1, share: 0.25 },
        ],
        lightBySize: [{ size: 'small', issues: 2, movedUp: 1, movedUpShare: 0.5 }],
      },
      history: [
        {
          window: { from: '2026-11-15T00:00:00.000Z', to: '2026-11-22T00:00:00.000Z' },
          tiers: [],
          light: { issues: 0, movedUp: 0, movedUpShare: null },
          seats: [],
        },
      ],
    })
    expect(text.split('\n').slice(0, 7)).toEqual([
      'from\tto\tissues\thaiku\tsonnet\tlight-moved-up',
      '2026-11-15\t2026-11-22\t0\t-\t-\t-',
      '2026-11-22\t2026-11-29\t4\t25%\t75%\t50%',
      '',
      'size\tlight\tmoved-up\tshare',
      'small\t2\t1\t50%',
      '',
    ])
    expect(text).toContain('days\t7')
    expect(text).not.toContain('mix.')
  })
})
