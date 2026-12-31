import { describe, expect, test } from 'bun:test'
import { ProjectFile } from '@software-factory/contract/project'
import { createSaid } from '../../src/app/loops/runner.ts'
import { filableProjects, ledgerRepos, projectBudgets } from '../../src/app/loops/throughput.ts'
import type { PlanningStore } from '../../src/domains/planning/ports.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'

describe('a said problem', () => {
  test('is one line per level and code, and each is said again only when its own text changes', () => {
    const lines: [string, string][] = []
    const said = createSaid((line, level) => lines.push([level, line]))
    const stall = { level: 'error', code: 'claim_stall', line: 'stall' } as const
    const wait = { level: 'warn', code: 'shift_waiting', line: 'waits' } as const
    said('steward', [stall, 'broken', wait])
    said('steward', [stall, 'broken again', wait])
    expect(lines).toEqual([
      ['error', 'steward loop: stall'],
      ['error', 'steward loop: broken'],
      ['warn', 'steward loop: waits'],
      ['error', 'steward loop: broken again'],
    ])
  })
})

const stored = (name: string, file: Record<string, unknown>, source: StoredProject['source'] = 'file') =>
  ({
    name,
    repo: `/repos/${name}`,
    source,
    project: ProjectFile.parse({ apiVersion: 'factory/v2', name, ...file }),
  }) as StoredProject

test('the CI ledger leaves out work: true alone; the throughput packets also leave out a repo with no project.yaml', async () => {
  const projects = [stored('work', { work: true }), stored('plain', {}, 'defaults'), stored('own', { work: false })]
  const planning = { projects: async () => projects } as unknown as PlanningStore
  const budgets = await projectBudgets({ run: (work) => work({ planning }), inTransaction: () => false })
  const names = (repos: readonly string[]) => repos.map((repo) => repo.split('/').at(-1))
  expect(names(ledgerRepos(budgets))).toEqual(['plain', 'own'])
  expect(filableProjects(budgets).map((p) => p.project)).toEqual(['own'])
  // a repo with no `via: pr` rule is judged by its push runs
  expect(filableProjects(budgets)[0]?.ci).toEqual({ push: true, workflow: 'ci.yml' })
  const shipsByPr = await projectBudgets({
    run: (work) =>
      work({
        planning: { projects: async () => [stored('pr', { ship: [{ via: 'pr' }] })] } as unknown as PlanningStore,
      }),
    inTransaction: () => false,
  })
  expect(shipsByPr[0]?.ci).toEqual({ push: false, workflow: 'ci.yml' })
  expect(budgets).toHaveLength(3)
})
