import { describe, expect, test } from 'bun:test'
import { parseRoadmapMd } from '../src/roadmap-file.ts'

const plans = (n: number): string[] => Array.from({ length: n }, (_, i) => `software-factory/p${i}`)

const file = (refs: readonly string[], extra: readonly string[] = []): string =>
  [
    '---',
    'name: Own roadmap',
    'outcome: It runs',
    ...extra,
    'plans:',
    ...refs.map((r) => `  - ${r}`),
    '---',
    'Why.',
  ].join('\n')

describe('parseRoadmapMd', () => {
  test('reads the frontmatter and the body', () => {
    const parsed = parseRoadmapMd(file(plans(2), ["window: {from: '2027-01', to: '2027-03'}"]))
    expect(parsed).toEqual({
      ok: true,
      body: 'Why.',
      front: {
        name: 'Own roadmap',
        outcome: 'It runs',
        window: { from: '2027-01', to: '2027-03' },
        plans: plans(2),
      },
    })
    expect(parseRoadmapMd(file(plans(12))).ok).toBe(true)
  })

  test('refuses 1 and 201 plans, a repeat, an unknown key and a missing frontmatter', () => {
    for (const text of [
      file(plans(1)),
      file(plans(201)),
      file([...plans(1), ...plans(1)]),
      file(plans(2), ['status: open']),
      'no frontmatter',
    ])
      expect(parseRoadmapMd(text).ok).toBe(false)
  })
})
