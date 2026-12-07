import { expect, test } from 'bun:test'
import { syncedFolder } from '../../src/domains/planning/folder.ts'

test('a done stub that holds only its Issue syncs as a closed row with no facts', () => {
  const synced = syncedFolder({
    project: 'sample',
    refProject: 'sample',
    folder: {
      commit: 'c1',
      files: [{ path: 'docs/plan/change/done/old.yaml', blob: 'b1', state: 'text', text: 'issue: 3\n' }],
    },
    plans: [],
    rows: [],
    branchKeys: new Set(),
    heldKeys: new Set(),
    now: new Date('2026-12-07T00:00:00Z'),
  })
  expect(synced.rows).toMatchObject([
    { key: 'old', plan: 'change', open: false, head: { issue: 3 }, facts: null, paths: [], parseError: null },
  ])
})
