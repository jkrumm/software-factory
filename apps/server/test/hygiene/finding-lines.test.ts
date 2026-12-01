import { expect, test } from 'bun:test'
import {
  FINDING_PREFIX,
  hasFindingLines,
  meetsFixed,
  parseFindingLines,
} from '../../src/domains/hygiene/finding-lines.ts'
import { resolveOwners } from '../../src/domains/hygiene/hygiene.ts'
import type { ProbeFinding } from '../../src/domains/hygiene/hygiene-model.ts'

const line = (over: Record<string, unknown> = {}) =>
  `${FINDING_PREFIX}${JSON.stringify({
    key: 'slow-a',
    repo: 'alpha',
    figure: { value: 812, unit: 'ms' },
    fixed: { op: '<=', value: 200 },
    evidence: 'mean 812 ms over 4311 calls',
    ...over,
  })}`

test('a finding line is the prefix at the first column and one JSON object; other output is not read', () => {
  const parsed = parseFindingLines(['make: entering', line(), `note: ${line()}`, line({ key: 'slow-b', repo: 'beta' })])
  expect(parsed).toEqual({
    ok: true,
    lines: [
      {
        key: 'slow-a',
        repo: 'alpha',
        figure: { value: 812, unit: 'ms' },
        fixed: { op: '<=', value: 200 },
        evidence: 'mean 812 ms over 4311 calls',
      },
      {
        key: 'slow-b',
        repo: 'beta',
        figure: { value: 812, unit: 'ms' },
        fixed: { op: '<=', value: 200 },
        evidence: 'mean 812 ms over 4311 calls',
      },
    ],
  })
  expect(hasFindingLines([`note: ${line()}`])).toBe(false)
  expect(hasFindingLines([line()])).toBe(true)
})

test('a line that does not parse fails the whole output and names the line', () => {
  const bad = (lines: string[]) => {
    const parsed = parseFindingLines(lines)
    return parsed.ok ? 'ok' : parsed.error
  }
  expect(bad(['x', `${FINDING_PREFIX}{nope`])).toBe('output line 2: not JSON after the FACTORY-FINDING prefix')
  expect(bad([line({ key: 'has:colon' })])).toContain('key')
  expect(bad([line({ key: 'UPPER' })])).toContain('key')
  expect(bad([line({ figure: { value: 'x', unit: 'ms' } })])).toContain('figure.value')
  expect(bad([line({ fixed: { op: '==', value: 1 } })])).toContain('fixed.op')
  expect(bad([line({ extra: 1 })])).toContain('extra')
  expect(bad([line({ evidence: '' })])).toContain('evidence')
  expect(bad([line(), line()])).toBe('output line 2: repeats the key slow-a')
  // the key of a filed finding has no owner in it: the same key for another repo is the same finding
  expect(bad([line(), line({ repo: 'beta' })])).toBe('output line 2: repeats the key slow-a')
})

test('a figure meets the fixed value by the comparison the line names', () => {
  const at = (op: string, value: number) =>
    meetsFixed({ figure: { value: 200, unit: 'ms' }, fixed: { op: op as '<', value } })
  expect([at('<', 200), at('<=', 200), at('>', 200), at('>=', 200)]).toEqual([false, true, false, true])
  expect([at('<', 201), at('>', 199), at('<=', 199), at('>=', 201)]).toEqual([true, true, false, false])
})

const owned = (key: string, owner: string): ProbeFinding => ({
  probe: 'probe',
  key: `probe:demo:${key}`,
  title: 't',
  lines: [`evidence of ${key}`],
  count: 1,
  owner,
})

test('an owner is resolved to its repo text; the swept project itself and plain findings keep none; an unknown one is a finding of the swept project', () => {
  const owners = new Map([
    ['alpha', { repoText: 'alpha', name: 'alpha' }],
    ['lab', { repoText: 'lab', name: 'lab' }],
  ])
  const plain: ProbeFinding = { probe: 'links', key: 'links:a.md', title: 't', lines: ['x'], count: 1 }
  const resolved = resolveOwners({
    findings: [plain, owned('a', 'alpha'), owned('b', 'lab'), owned('c', 'Private Repo'), owned('d', 'private repo')],
    owners,
    self: 'lab',
  })
  expect(resolved.map((f) => [f.key, f.owner])).toEqual([
    ['links:a.md', undefined],
    ['probe:demo:a', 'alpha'],
    ['probe:demo:b', undefined],
    ['probe:demo:unknown-owner:private-repo', undefined],
  ])
  expect(resolved.at(-1)).toMatchObject({ probe: 'probe', count: 2 })
  expect(resolved.at(-1)?.lines[0]).toContain('no project the factory knows')
})
