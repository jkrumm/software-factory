import { describe, expect, test } from 'bun:test'
import { duplicateChainsOf, pathsOf, type PlanRowIn } from '../../src/read/plan-overlaps.ts'

const row = (plan: string, key: string, what: string, over: Partial<PlanRowIn['row']> = {}): PlanRowIn => ({
  plan,
  row: {
    key,
    title: key,
    short: key,
    kind: 'feature',
    state: 'waiting',
    issue: null,
    reason: null,
    outcome: null,
    closed: null,
    target: 'lib',
    after: [],
    what,
    plan: null,
    path: 'docs/plan.yaml',
    error: null,
    ...over,
  },
})

const standard = row('notes', 'be-effect-standard', 'packages/server: new src/effect/; packages/server/versions.json.')
const entry = row(
  'factory',
  'ag-eff-entry',
  'packages/server/src/effect/index.ts (new), packages/server/AGENTS.md, packages/server/package.json.',
)

describe('likely duplicate chains', () => {
  test('two chains that name the same paths of one repo are one overlap, seen from either plan and from the repo', () => {
    for (const project of ['notes', 'factory', 'lib'])
      expect(duplicateChainsOf([standard, entry], project)).toEqual([
        {
          repo: 'lib',
          left: ['factory:ag-eff-entry'],
          right: ['notes:be-effect-standard'],
          paths: ['packages/server/src/effect/index.ts'],
        },
      ])
    expect(duplicateChainsOf([standard, entry], 'other')).toEqual([])
  })

  test('the rows of two chains are gathered into one overlap', () => {
    const second = row('notes', 'be-server-template', 'packages/server/src/effect/')
    const [overlap, ...rest] = duplicateChainsOf([standard, second, entry], 'lib')
    expect(rest).toEqual([])
    expect(overlap?.right.toSorted()).toEqual(['notes:be-effect-standard', 'notes:be-server-template'])
  })

  test('no overlap: one chain, a done row, another repo, a masked work repo, or one row waiting for the other', () => {
    const quiet = (other: PlanRowIn, extra: PlanRowIn[] = []) =>
      expect(duplicateChainsOf([standard, other, ...extra], 'notes')).toEqual([])
    quiet(row('notes', 'be-other', 'packages/server/src/effect/'))
    quiet({ ...entry, row: { ...entry.row, state: 'done' } })
    quiet({ ...entry, row: { ...entry.row, target: 'elsewhere' } })
    expect(
      duplicateChainsOf(
        [
          { ...standard, row: { ...standard.row, target: 'private' } },
          { ...entry, row: { ...entry.row, target: 'private' } },
        ],
        'notes',
      ),
    ).toEqual([])
    // through a row in between, across plans
    const between = row('factory', 'mid-step', 'docs/x.md', { after: ['notes:be-effect-standard'], state: 'done' })
    quiet({ ...entry, row: { ...entry.row, after: ['mid-step'] } }, [between])
  })

  test('a sweep over many paths does not overlap a row that names a few files inside one of them', () => {
    const sweep = row('notes', 'pg-move', 'apps/api/src, apps/web/src, scripts/test, tests/e2e, packages/client/src')
    const small = row('factory', 'ch-one', 'apps/api/src/one.ts')
    expect(duplicateChainsOf([sweep, small], 'lib')).toEqual([])
  })

  test('a label or an anchor joined to a path ends it', () => {
    expect(pathsOf('packages/server:src/effect/index.ts#run and https://example.com/a/b.ts', 'lib')).toEqual([
      'packages/server',
      'src/effect/index.ts',
    ])
  })

  test('the paths of what: no reading list, no common file, no npm scope, a glob cut to its directory', () => {
    expect(
      pathsOf(
        'In lib: lib/apps/api/package.json (@elysiajs/cors), apps/api/src/{a,b}.ts, apps/api/test/*.ts, docs/x.md.\nRead first: src/other.ts',
        'lib',
      ),
    ).toEqual(['apps/api/src', 'apps/api/test', 'docs/x.md'])
  })
})
