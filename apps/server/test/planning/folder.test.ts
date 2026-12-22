import { describe, expect, test } from 'bun:test'
import { syncedFolder } from '../../src/domains/planning/folder.ts'
import type { PlanRecord } from '../../src/domains/planning/plan-tables.ts'

const FACTS = ['facts:', '  why: a', '  what: src/a.ts', '  acceptance: make check passes', '  not: nothing']

/** One row file of plan `one`, waiting on `after`, synced under a storage name and a project.yaml name. */
const syncRow = (refProject: string, after: string) =>
  syncedFolder({
    project: 'x~1a2b3c4d',
    refProject,
    folder: {
      commit: 'c1',
      files: [
        {
          path: 'docs/plan/one/a.yaml',
          blob: 'b1',
          state: 'text',
          text: ['title: a', ...FACTS, `after: [${after}]`, ''].join('\n'),
        },
      ],
    },
    plans: [],
    rows: [],
    branchKeys: null,
    heldKeys: new Set(),
    now: new Date('2026-12-07T10:00:00Z'),
  })

describe('syncedFolder', () => {
  test('a row that waits on its own project name is refused, whatever the storage name', () => {
    const found = syncRow('x', 'x:a')
    expect(found.rows).toEqual([
      expect.objectContaining({ key: 'a', parseError: expect.stringContaining('waits for itself') }),
    ])
  })

  test('a row moved into done/ keeps the row and its Issue: no amend, no cancel', () => {
    const before = syncRow('x', 'b').rows
    const found = syncedFolder({
      project: 'x~1a2b3c4d',
      refProject: 'x',
      folder: {
        commit: 'c2',
        files: [
          {
            path: 'docs/plan/one/done/a.yaml',
            blob: 'b2',
            state: 'text',
            text: ['title: a', 'after: [b]', 'issue: 7', 'outcome: done', ...FACTS, ''].join('\n'),
          },
        ],
      },
      plans: [],
      rows: before,
      branchKeys: null,
      heldKeys: new Set(),
      now: new Date('2026-12-07T11:00:00Z'),
    })
    expect(found.rows).toEqual([
      expect.objectContaining({
        key: 'a',
        open: false,
        parseError: null,
        head: expect.objectContaining({ issue: 7 }),
      }),
    ])
    expect(found.edited).toEqual([])
    expect(found.deleted).toEqual([])
    expect(found.removedRows).toEqual([])
  })

  test('a later block is stored, and a broken plan.md keeps the last one', () => {
    const syncPlan = (blob: string, text: string, plans: PlanRecord[]) =>
      syncedFolder({
        project: 'x',
        refProject: 'x',
        folder: { commit: blob, files: [{ path: 'docs/plan/one/plan.md', blob, state: 'text', text }] },
        plans,
        rows: [],
        branchKeys: null,
        heldKeys: new Set(),
        now: new Date('2026-12-07T10:00:00Z'),
      }).plans
    const stored = syncPlan('b1', '---\nproduct: p\ntitle: T\nlater:\n  when: unboxed\n---\nWhy.\n', [])
    expect(stored).toEqual([expect.objectContaining({ later: { when: 'unboxed' }, parseError: null })])
    expect(syncPlan('b2', 'no frontmatter\n', stored)).toEqual([
      expect.objectContaining({ later: { when: 'unboxed' }, parseError: expect.any(String) }),
    ])
  })

  test('a prefix that is not the project name is no self-wait', () => {
    const found = syncRow('x', 'q:a')
    expect(found.rows).toEqual([expect.objectContaining({ key: 'a', parseError: null })])
  })
})
