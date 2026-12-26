import { afterAll, beforeAll, expect, test } from 'bun:test'
import { addressedToOwner, OpenForYouModel } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { createApp } from '../../src/api/app.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

/** `GET /v1/open-for-you`: what is addressed to the owner and open, never a lead's evidence. */
const TOKENS = {
  owner: 'owner-token-0123456789',
  agent: 'agent-token-0123456789',
  machine: 'door-token-0123456789',
  read: 'read-token-0123456789',
}
const NOW = new Date('2026-12-06T12:00:00Z')
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * 3_600_000)

let db: TestCluster
let app: ReturnType<typeof createApp>

const open = async (token = TOKENS.owner) => {
  const response = await app.handle(
    new Request('http://localhost/v1/open-for-you', { headers: { authorization: `Bearer ${token}` } }),
  )
  expect(response.status).toBe(200)
  return OpenForYouModel.parse(await response.json())
}

interface ArtifactRow {
  id: string
  title?: string
  issue?: string | null
  repo?: string | null
  collection?: string | null
  kind?: string
  author?: string
  createdHoursAgo?: number
  retired?: boolean
  /** handed over with `--comments-within`; on by default, so a row is for him unless a test says otherwise */
  asks?: boolean
  /** the owner looked at it this many hours ago, at its first revision */
  seenHoursAgo?: number
}

async function artifact(row: ArtifactRow) {
  const issue = row.issue ?? null
  const repo = issue ? null : (row.repo ?? 'app')
  const created = ago(row.createdHoursAgo ?? 48)
  await db.sql`INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at, repo, collection_id, retired_at, comments_by)
    VALUES (${row.id}, ${`key-${row.id}`}, ${issue}, ${row.kind ?? 'report'}, ${row.title ?? `Title of ${row.id}`}, 'markdown',
      ${row.author ?? 'factory'}, ${created}, ${repo}, ${row.collection ?? null}, ${row.retired ? ago(1) : null},
      ${row.asks === false ? null : NOW})`
  await db.sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, note, created_at)
    VALUES (${row.id}, 1, ${`rev-${row.id}`}, 'blob', 'sha', 1, null, ${created})`
  if (row.seenHoursAgo !== undefined) {
    await db.sql`INSERT INTO factory.artifact_seen (subject_id, kind, revision_seen, seen_at)
      VALUES (${row.id}, 'artifact', 1, ${ago(row.seenHoursAgo)})`
  }
}

let notes = 0
async function comments(artifactId: string, count: number, answered: number, answeredHoursAgo: number) {
  for (let i = 0; i < count; i++) {
    const n = ++notes
    const reply = i < answered
    await db.sql`INSERT INTO factory.annotations
      (id, key, artifact_id, revision, quote, path, comment, author, at, disposition, disposition_note, disposed_at)
      VALUES (${`annotation_${n}`}, ${`k-a${n}`}, ${artifactId}, 1, ${`quote ${n}`}, null, 'widen it', 'owner', ${ago(60)},
        ${reply ? 'applied' : null}, null, ${reply ? ago(answeredHoursAgo) : null})`
  }
}

beforeAll(async () => {
  db = await startMigratedCluster()
  app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    readModels: { sql: db.sql, now: () => NOW },
  })
  await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}')`
  // 8 pieces of a lead's evidence, owned by Issues (two of them finished Specs of closed Issues)
  for (let i = 1; i <= 8; i++) {
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${`issue_${i}`}, 'app', ${i <= 2 ? 'closed' : 'working'}, ${i <= 2 ? 'done' : null}, 1)`
    await artifact({
      id: `artifact_evidence_${i}`,
      issue: `issue_${i}`,
      kind: i <= 2 ? 'spec' : 'report',
      author: 'lead',
    })
  }
  // one collection of 6 pages, none read, one of them asking
  await db.sql`INSERT INTO factory.artifact_collections (id, key, title, repo, lead_artifact_id, pinned_at, created_at)
    VALUES ('collection_1', 'k-c1', 'Lens round 3', 'app', NULL, NULL, ${ago(40)})`
  for (let i = 1; i <= 6; i++) await artifact({ id: `artifact_page_${i}`, collection: 'collection_1', asks: i === 1 })
  await db.sql`UPDATE factory.artifact_collections SET lead_artifact_id = 'artifact_page_1' WHERE id = 'collection_1'`
  // 5 standalone Reports: two read, three not; one of the unread has 10 comments, all answered
  await artifact({ id: 'artifact_read_1', seenHoursAgo: 1, createdHoursAgo: 30 })
  await artifact({ id: 'artifact_read_2', seenHoursAgo: 1, createdHoursAgo: 31 })
  await artifact({ id: 'artifact_new_1', createdHoursAgo: 5 })
  await artifact({ id: 'artifact_new_2', createdHoursAgo: 6 })
  await artifact({ id: 'artifact_new_3', title: 'The plan page', createdHoursAgo: 7 })
  await comments('artifact_new_3', 10, 10, 2)
})
afterAll(() => db.stop())

test('19 artifacts: the collection and the 3 unread Reports are open, the evidence and the read Reports are not', async () => {
  const model = await open()
  expect(model.items.map((item) => [item.kind, item.id, item.state])).toEqual([
    ['artifact', 'artifact_new_1', 'unread'],
    ['artifact', 'artifact_new_2', 'unread'],
    ['artifact', 'artifact_new_3', 'unread'],
    ['collection', 'collection_1', 'unread'],
  ])
  const collection = model.items.find((item) => item.id === 'collection_1')
  expect(collection).toMatchObject({
    progress: { read: 0, total: 6 },
    words: 'Lens round 3, 0 of 6 read',
    project: 'app',
  })
})

test('a Report with 10 owner comments and 10 dispositions reads "10 answered"', async () => {
  const model = await open()
  const item = model.items.find((entry) => entry.id === 'artifact_new_3')
  expect(item?.comments).toEqual({ owner: 10, answered: 10 })
  expect(item?.words).toBe('10 comments on The plan page, 10 answered')
})

test('comments open come after unread and before changed; a read, unchanged Report leaves the list', async () => {
  // a read Report the lead has not answered, one revised since he looked, one replied to since, and one read as it stands
  await artifact({ id: 'artifact_open', seenHoursAgo: 3, createdHoursAgo: 20 })
  await comments('artifact_open', 3, 1, 1)
  await artifact({ id: 'artifact_revised', seenHoursAgo: 10, createdHoursAgo: 25 })
  await db.sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, note, created_at)
    VALUES ('artifact_revised', 2, 'rev-2', 'blob', 'sha', 1, 'sharper', ${ago(4)})`
  await artifact({ id: 'artifact_replied', seenHoursAgo: 10, createdHoursAgo: 26 })
  await comments('artifact_replied', 2, 2, 4)
  // read after its replies: nothing is newer than his look
  await artifact({ id: 'artifact_settled', seenHoursAgo: 1, createdHoursAgo: 27 })
  await comments('artifact_settled', 2, 2, 5)

  const model = await open()
  expect(model.items.map((item) => [item.id, item.state])).toEqual([
    ['artifact_new_1', 'unread'],
    ['artifact_new_2', 'unread'],
    ['artifact_new_3', 'unread'],
    ['collection_1', 'unread'],
    ['artifact_open', 'comments-open'],
    ['artifact_revised', 'changed'],
    ['artifact_replied', 'changed'],
  ])
  expect(model.items.find((item) => item.id === 'artifact_open')?.words).toBe(
    '3 comments on Title of artifact_open, 1 answered',
  )
  expect(model.items.find((item) => item.id === 'artifact_revised')?.words).toBe(
    'Revision 2 of Title of artifact_revised since you read it',
  )
})

test('a collection read as far as it goes shows its progress; once every page is read and unchanged it leaves', async () => {
  for (const i of [1, 2, 3]) {
    await db.sql`INSERT INTO factory.artifact_seen (subject_id, kind, revision_seen, seen_at) VALUES (${`artifact_page_${i}`}, 'artifact', 1, ${ago(2)})`
  }
  const partial = (await open()).items.find((item) => item.id === 'collection_1')
  expect(partial).toMatchObject({
    state: 'changed',
    progress: { read: 3, total: 6 },
    words: 'Lens round 3, 3 of 6 read',
  })

  for (const i of [4, 5, 6]) {
    await db.sql`INSERT INTO factory.artifact_seen (subject_id, kind, revision_seen, seen_at) VALUES (${`artifact_page_${i}`}, 'artifact', 1, ${ago(2)})`
  }
  await db.sql`INSERT INTO factory.artifact_seen (subject_id, kind, revision_seen, seen_at) VALUES ('collection_1', 'collection', NULL, ${ago(2)})`
  expect((await open()).items.some((item) => item.id === 'collection_1')).toBe(false)
})

test('a retired Report and a collection of retired pages are not addressed to him', async () => {
  await artifact({ id: 'artifact_retired', retired: true })
  await db.sql`INSERT INTO factory.artifact_collections (id, key, title, repo, created_at) VALUES ('collection_2', 'k-c2', 'Gone', 'app', ${ago(3)})`
  await artifact({ id: 'artifact_gone', collection: 'collection_2', retired: true })
  const ids = (await open()).items.map((item) => item.id)
  expect(ids).not.toContain('artifact_retired')
  expect(ids).not.toContain('collection_2')
})

test("the read token gets a work repo's words replaced, the owner reads them", async () => {
  await artifact({ id: 'artifact_work', repo: 'work-repo-1', title: 'Secret plan', createdHoursAgo: 1 })
  const owner = (await open()).items.find((item) => item.id === 'artifact_work')
  expect(owner).toMatchObject({ title: 'Secret plan', redacted: false })
  const read = (await open(TOKENS.read)).items.find((item) => item.id === 'artifact_work')
  expect(read?.redacted).toBe(true)
  expect(read?.title).not.toContain('Secret')
  expect(read?.words).not.toContain('Secret')
  expect(read?.project).not.toBe('work-repo-1')
})

test('addressedToOwner: standalone Reports and collections of them, never evidence or a Spec an Issue owns', () => {
  const report = { issueId: null, kind: 'report', retiredAt: null, asks: true }
  expect(addressedToOwner(report)).toBe(true)
  expect(addressedToOwner({ ...report, asks: false })).toBe(false)
  expect(addressedToOwner({ ...report, retiredAt: '2026-12-01T00:00:00Z' })).toBe(false)
  expect(addressedToOwner({ ...report, issueId: 'issue_1' })).toBe(false)
  expect(addressedToOwner({ ...report, issueId: 'issue_1', kind: 'spec' })).toBe(false)
  expect(addressedToOwner({ members: [{ ...report, issueId: 'issue_1' }, report] })).toBe(true)
  expect(addressedToOwner({ members: [{ ...report, issueId: 'issue_1' }] })).toBe(false)
  expect(addressedToOwner({ members: [] })).toBe(false)
})

test('a Report that asks nothing is for him only once he has commented on it', async () => {
  await artifact({ id: 'artifact_silent', asks: false, createdHoursAgo: 2 })
  await artifact({ id: 'artifact_commented', asks: false, createdHoursAgo: 2 })
  await comments('artifact_commented', 1, 1, 1)
  await db.sql`INSERT INTO factory.artifact_collections (id, key, title, repo, created_at) VALUES ('collection_3', 'k-c3', 'Quiet', 'app', ${ago(3)})`
  await artifact({ id: 'artifact_quiet_page', collection: 'collection_3', asks: false })

  const ids = (await open()).items.map((item) => item.id)
  expect(ids).toContain('artifact_commented')
  expect(ids).not.toContain('artifact_silent')
  expect(ids).not.toContain('collection_3')
})

test('a lead-less collection folds nothing: its two pages are two items', async () => {
  await db.sql`INSERT INTO factory.artifact_collections (id, key, title, repo, created_at) VALUES ('collection_4', 'k-c4', 'Plans', 'app', ${ago(3)})`
  await artifact({ id: 'artifact_loose_1', collection: 'collection_4', createdHoursAgo: 2 })
  await artifact({ id: 'artifact_loose_2', collection: 'collection_4', createdHoursAgo: 2 })

  const items = (await open()).items
  expect(items.filter((item) => item.id.startsWith('artifact_loose_')).map((item) => item.kind)).toEqual([
    'artifact',
    'artifact',
  ])
  expect(items.map((item) => item.id)).not.toContain('collection_4')
})
