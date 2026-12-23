import { describe, expect, test } from 'bun:test'
import { evaluate, type GuardPorts } from '../merge-guard.ts'

/** `MERGE_GUARD_PROVEN_TREE` (NL83, NL88): the head's CI is not read for the tree `factory land` proved, and for no other. */
const ports: GuardPorts = {
  git: (args) => (args.join(' ') === 'rev-parse HEAD^{tree}' ? 'proven' : args[0] === 'rev-parse' ? 'sha' : ''),
  ciRuns: () => [],
  headRuns: () => [{ status: 'queued', conclusion: '', url: 'https://ci/queued' }],
  jobs: () => null,
}

describe('the merge guard on a proven tree', () => {
  test('a queued head passes on its proven tree alone', () => {
    expect(evaluate(ports, { provenTree: 'proven' }).refusals).toEqual([])
    expect(evaluate(ports, { provenTree: 'another' }).refusals).toEqual([expect.stringContaining('still running')])
    expect(evaluate(ports, { provenTree: '' }).refusals).toHaveLength(1)
    expect(evaluate(ports).refusals).toHaveLength(1)
  })

  test('a proven tree still refuses a migration number master uses', () => {
    const clashing: GuardPorts = {
      ...ports,
      git: (args) => {
        if (args[0] === 'diff') return 'apps/server/migrations/0007_mine.sql'
        if (args[0] === 'ls-tree') return 'apps/server/migrations/0007_theirs.sql'
        return ports.git(args)
      },
    }
    expect(evaluate(clashing, { provenTree: 'proven' }).refusals).toEqual([
      expect.stringContaining('takes 0007, which master already uses'),
    ])
  })
})
