import { describe, expect, test } from 'bun:test'
import { defaultProject } from '@software-factory/contract/project'
import { deployNow } from '../../src/app/deploy-now.ts'
import { releaseUrgencyOf } from '../../src/app/release-urgency.ts'
import type { Issue } from '../../src/domains/work/issue.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { err, portError } from '../../src/kernel/result.ts'

const uowOf = (stores: unknown) => ({ run: async (work: (s: never) => unknown) => work(stores as never) }) as never

describe('why a release may not wait for the timer', () => {
  const issue = (kind: string) => ({ id: 'issue_7', kind }) as Issue
  const stores = (found: { security?: string[]; back?: string[]; shipped?: string[] }) =>
    uowOf({
      reads: { securityFixIssues: async () => found.security ?? [] },
      verdicts: { askedBack: async () => new Map((found.back ?? []).map((sha) => [sha, {}])) },
      quality: {
        view: async () => ({
          ships: [{ evidence: [{ kind: 'commits', payload: { commits: found.shipped ?? [], mergedSha: null } }] }],
        }),
      },
    })

  test.each([
    ['an incident', 'incident', {}, 'incident'],
    ['a fix the scanner calls security', 'bug', { security: ['issue_7'] }, 'security'],
    ['the repair of its own change a red batch sent back', 'feature', { back: ['a'], shipped: ['a'] }, 'taken_back'],
    ['another Issue’s change sent back', 'feature', { back: ['b'], shipped: ['a'] }, null],
    ['anything else', 'feature', {}, null],
  ] as const)('%s', async (_, kind, found, why) => {
    expect(await releaseUrgencyOf(stores(found as never), { issue: issue(kind), repo: 'app' })).toBe(why)
  })

  test('a read that fails is no urgency', async () => {
    const down = { run: async () => err(portError('unreadable', 'down')) } as never
    expect(await releaseUrgencyOf(down, { issue: issue('bug'), repo: 'app' })).toBeNull()
  })
})

describe('`factory deploy now` of a project the factory does not release', () => {
  const project = (name: string, source: string, deploy = {}) => ({
    name,
    source,
    project: { ...defaultProject(name), deploy: { ...defaultProject(name).deploy, ...deploy } },
  })
  const projects = [project('plain', 'file'), project('team', 'local', { mode: 'make', cadence: '2h' })]
  const asks = deployNow({
    uow: uowOf({ planning: { projects: async () => projects }, releases: {} }),
    clock: fixedClock('2027-01-02T08:00:00Z'),
  })

  test.each([
    ['unknown', 'unknown_project'],
    ['plain', 'no_cadence'],
    ['team', 'no_cadence'],
  ])('%s: %s', async (name, kind) => {
    const asked = await asks.ask({ project: name, by: 'owner' })
    expect(asked.ok ? null : asked.error.kind).toBe(kind as never)
  })
})
