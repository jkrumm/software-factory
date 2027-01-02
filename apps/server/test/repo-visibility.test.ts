import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { repoPrivacy } from '../src/adapters/github/privacy.ts'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { slateOf } from '../src/app/planning-slate.ts'
import { type BriefInput, buildBrief } from '../src/domains/leads/brief.ts'
import { issueId } from '../src/kernel/ids.ts'
import { packetLines, readThreadState, renderPacket } from '../src/read/thread-state.ts'
import { startMigratedCluster } from './support/migrated-cluster.ts'

const NOW = new Date('2026-12-25T10:00:00Z')
const SENTENCE = 'A public repo is read by anyone'

let db: TestCluster

beforeAll(async () => {
  db = await startMigratedCluster()
  for (const [name, work] of [
    ['open', false],
    ['closed', false],
    ['silent', false],
    ['day-job', true],
  ] as const) {
    await postgresPlanningStore(db.sql).saveProject({
      name,
      repo: `/src/${name}`,
      source: 'file',
      project: { ...defaultProject(name), work },
      projectSha: null,
      projectError: null,
      projectWarnings: [],
      plan: null,
      planSha: null,
      planError: null,
      planWarnings: [],
      branch: null,
      syncedAt: NOW,
    })
  }
})
afterAll(async () => {
  await db.stop()
})

const pageWith = async (
  isPrivate: (repo: string) => boolean | undefined,
  inProducts: (product: string) => boolean = () => true,
) => {
  const facts = await readThreadState(db.sql, {
    now: NOW,
    inProducts,
    held: [],
    productsFile: undefined,
    slate: slateOf,
    queue: new Map(),
    order: null,
    isPrivate,
  })
  return renderPacket({ head: ['head'], notes: null, lines: packetLines({ facts, chats: [], settled: [], files: [] }) })
}

describe('who reads a repo', () => {
  test('a mixed product prints both lists, a work repo of it as private', async () => {
    const page = await pageWith((repo) => repo !== '/src/open')
    expect(page).toContain('- Public repos here: open. Private: closed, day-job, silent.')
  })

  test('a chat that is not for a work repo is not told its name', async () => {
    const page = await pageWith(
      () => false,
      (product) => product !== 'day-job',
    )
    expect(page).not.toContain('day-job')
  })

  test('no answer counts as public', async () => {
    const page = await pageWith((repo) => (repo === '/src/closed' ? true : undefined))
    expect(page).toContain('- Public repos here: open, silent. Private: closed, day-job.')
  })

  test('a failed refresh keeps the last answer that could be read, so the take still names it private', async () => {
    let now = 0
    let failing = false
    const privacy = repoPrivacy(
      async (path) => {
        if (failing) throw new Error('unreachable')
        return path === '/src/closed'
      },
      () => now,
    )
    expect(await privacy.read('/src/closed')).toBe(true)
    now = 25 * 60 * 60_000
    failing = true
    expect(await privacy.read('/src/closed')).toBe(true)
    expect(await pageWith(privacy.cached)).toContain('Private: closed, day-job.')
  })

  test('the cache never waits, asks once a day and keeps a failed lookup unknown', async () => {
    let now = 0
    let asked = 0
    const privacy = repoPrivacy(
      async (path) => {
        asked++
        if (path === '/src/silent') throw new Error('unreachable')
        return true
      },
      () => now,
    )
    expect(privacy.cached('/src/closed')).toBeUndefined()
    expect(await privacy.read('/src/closed')).toBe(true)
    expect(privacy.cached('/src/closed')).toBe(true)
    expect(asked).toBe(1)
    now = 25 * 60 * 60_000
    await privacy.read('/src/closed')
    expect(asked).toBe(2)
    expect(await privacy.read('/src/silent')).toBeUndefined()
  })

  test("a public repo's brief has the sentence, a private one's has not", () => {
    const input: BriefInput = {
      issue: { id: issueId(1), number: 1, repo: 'open', title: 't', kind: 'bug', origin: 'owner' },
      attempt: 1,
      worktree: { path: '/src/open', branch: 'factory/1-1' },
      verbs: '',
      notes: [],
      notesMore: 0,
    }
    expect(buildBrief({ ...input, publicRepo: true })).toContain(SENTENCE)
    expect(buildBrief(input)).not.toContain(SENTENCE)
  })
})
