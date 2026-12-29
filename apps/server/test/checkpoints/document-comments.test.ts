import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresThreadStore } from '../../src/adapters/postgres/thread-store.ts'
import {
  annotateArtifact,
  type CheckpointDeps,
  deleteAnnotation,
  editAnnotation,
  giveVerdict,
  replyAnnotation,
  showArtifact,
  submitArtifact,
} from '../../src/app/checkpoints.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { threads } from '../../src/app/threads.ts'
import { composeUow } from '../../src/compose-store.ts'
import type { ArtifactId } from '../../src/domains/checkpoints/artifact.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import type { Result } from '../../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { CHAT_MODEL } from '../support/chat-model.ts'

const NOW = new Date('2026-12-25T10:00:00Z')
const clock = fixedClock(NOW.toISOString())

let db: TestCluster
let blobDir: string
let deps: CheckpointDeps
let listed: string[]
let kicks: number

beforeAll(async () => {
  db = await startMigratedCluster()
  blobDir = await mkdtemp('/tmp/factory-blobs-')
})
afterAll(async () => {
  await db.stop()
  await rm(blobDir, { recursive: true, force: true })
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock.set(NOW)
  for (const [name, work] of [
    ['poker', false],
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
  listed = ['planning-poker']
  kicks = 0
  wire()
})

function wire() {
  const uow = composeUow(db.sql)
  const chats = threads({
    model: CHAT_MODEL,
    uow,
    clock,
    listed,
    productsFile: async () => ({
      products: [
        { name: 'Planning Poker', repos: ['poker'] },
        { name: 'Day', repos: ['day-job'] },
      ],
    }),
    log: () => {},
    kick: () => void kicks++,
  })
  deps = {
    uow,
    clock,
    ids: sequentialIds(),
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'https://console.example.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    chats: chats.documents,
  }
}

const nth = <T>(list: readonly T[], at = 0): T => {
  const found = list[at]
  if (found === undefined) throw new Error(`nothing at ${at}`)
  return found
}
const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const store = () => postgresThreadStore(db.sql)

/** A Report no Issue owns. */
async function report(repo = 'poker', title = 'The plan page'): Promise<ArtifactId> {
  const id = deps.ids.next('artifact')
  const blob = value(await deps.blobs.put('# Plan\n\nThe first row.\n'))
  value(
    await deps.uow.run(async ({ checkpoints }) => {
      await checkpoints.insertArtifact({
        id,
        key: key('artifact-new', id),
        issueId: null,
        repo,
        kind: 'report',
        title,
        format: 'markdown',
        author: 'lead',
        createdAt: clock.now(),
        retiredAt: null,
      })
      await checkpoints.insertRevision({
        artifactId: id,
        n: 1,
        key: key('revise', id, 1),
        blob: blob.path,
        sha256: blob.sha256,
        bytes: blob.bytes,
        note: null,
        createdAt: clock.now(),
        filer: null,
      })
      return { ok: true as const, value: null }
    }),
  )
  return id
}

const comment = async (artifactId: ArtifactId, text = 'Why this row first?', his = true) =>
  value(
    await annotateArtifact(deps, {
      artifactId,
      revision: null,
      author: 'owner',
      his,
      raw: { quote: 'The first row.', comment: text },
    }),
  )

const messages = async () => {
  const chats = await store().threads()
  const pages = await Promise.all(chats.map((chat) => store().page(chat.thread, { limit: 50 })))
  return pages.flat().toSorted((a, b) => a.n - b.n)
}
const annotationsOf = async (artifactId: ArtifactId) =>
  value(await showArtifact(deps, { artifactId, revision: null })).annotations
const only = async (artifactId: ArtifactId) => nth(await annotationsOf(artifactId))

const seat = (madeId: string) =>
  store()
    .open({ madeId, product: 'planning-poker', products: ['planning-poker'], at: NOW })
    .then((n) => Number(n))

describe('which chat a comment reaches', () => {
  test('a new chat of the product, named after the document; the same comment again is one message', async () => {
    const id = await report()
    await comment(id)
    await comment(id)
    const [chat, ...others] = await store().threads()
    expect(others).toEqual([])
    expect(chat).toMatchObject({ title: 'The plan page', product: 'planning-poker' })
    const sent = await messages()
    expect(sent).toMatchObject([{ kind: 'comment', author: 'owner', thread: chat?.thread }])
    expect(nth(sent).id).toStartWith('annotation:')
    expect(nth(sent).text).toStartWith('Why this row first?\n\n--- from the page, not his words ---\n')
    expect(nth(sent).text).toContain(`artifact: ${id}, revision 1`)
    expect(nth(sent).text).toContain('quoted: The first row.')
    expect(kicks).toBeGreaterThan(0)
    await comment(id, 'And the second?')
    expect(await store().threads()).toHaveLength(1)
    expect(await messages()).toHaveLength(2)
  })

  test('the chat whose agent wrote the document, before the one that holds its plan', async () => {
    const [holder, writer] = [await seat('holder'), await seat('writer')]
    const id = await report()
    await db.sql`INSERT INTO factory.artifact_plans (artifact_id, plan, how, at) VALUES (${id}, 'poker/next', 'stated', ${NOW})`
    await store().holdPlan({ thread: holder, project: 'poker', plan: 'next', at: NOW })
    await comment(id)
    expect((await messages()).map((m) => m.thread)).toEqual([holder])
    await store().act(writer, { act: 'artifact.new', target: id, message: null, wrong: null, detail: {}, at: NOW })
    await comment(id, 'And now?')
    expect((await messages()).map((m) => m.thread)).toEqual([holder, writer])
  })

  test('a comment from any caller but the Console is not his', async () => {
    await comment(await report(), 'from the host', false)
    expect(await messages()).toMatchObject([{ author: 'host' }])
  })

  test('chats off, or a work repo: the comment is stored and nothing is sent', async () => {
    const work = await report('day-job')
    await comment(work)
    listed = []
    wire()
    const id = await report()
    await comment(id)
    expect(await messages()).toEqual([])
    expect(await only(id)).toMatchObject({ state: null, annotation: { comment: 'Why this row first?' } })
  })

  test("a comment on an open Issue's Spec is a note to its lead and no message", async () => {
    const filed = value(
      await fileIssue(deps, {
        key: key('filed', 'one'),
        event: {
          kind: 'filed',
          payload: { repo: 'poker', title: 'the probe fails', kind: 'bug', origin: 'you' },
          actor: 'factory',
        },
      }),
    )
    const issueId: IssueId = filed.issue.id
    const events: AnyIssueEvent[] = [
      { kind: 'settled', payload: {}, actor: 'factory' },
      { kind: 'admitted', payload: {}, actor: 'factory' },
      { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' },
    ]
    for (const event of events) {
      value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, event.kind), event }))
    }
    const spec = value(
      await submitArtifact(deps, {
        issueId,
        attempt: 1,
        raw: { kind: 'spec', title: 'The spec', content: '# Spec\n\n## Build\n\nIt.\n\n## Decided\n\nIt: why.\n' },
      }),
    )
    await comment(spec.artifact.id, 'Use the other library.')
    expect(await messages()).toEqual([])
    const [row] = await db.sql`SELECT count(*)::int AS n FROM factory.issue_events
      WHERE issue_id = ${issueId} AND kind = 'noted' AND result = 'applied'`
    expect(row.n).toBe(1)
  })
})

describe('what happens to a sent comment', () => {
  const edit = async (artifactId: ArtifactId, text: string) =>
    value(
      await editAnnotation(deps, {
        artifactId,
        annotationId: (await only(artifactId)).annotation.id,
        his: true,
        raw: { comment: text },
      }),
    )
  const drop = async (artifactId: ArtifactId) =>
    value(await deleteAnnotation(deps, { artifactId, annotationId: (await only(artifactId)).annotation.id }))
  const take = async () => {
    const sent = await messages()
    await store().taken(
      sent.map((m) => m.n),
      NOW,
    )
  }

  test('edited before the take: the message changes with it', async () => {
    const id = await report()
    await comment(id)
    await edit(id, 'Why not the second?')
    const sent = await messages()
    expect(sent).toHaveLength(1)
    expect(nth(sent).text).toStartWith('Why not the second?\n')
    expect((await only(id)).state).toBe('sent')
  })

  test('edited after the take: a second message says so', async () => {
    const id = await report()
    await comment(id)
    await take()
    expect((await only(id)).state).toBe('reading')
    await edit(id, 'Why not the second?')
    const sent = await messages()
    expect(sent).toHaveLength(2)
    expect(nth(sent, 1).text).toStartWith('He changed his comment:\nWhy not the second?\n')
    expect((await only(id)).state).toBe('sent')
  })

  test('deleted before or after the take: closed, with nothing left open', async () => {
    const id = await report()
    await comment(id)
    const chat = nth(await messages()).thread
    await drop(id)
    expect(await store().unanswered(chat)).toEqual([])
    expect(nth(await messages()).text).toStartWith('(he withdrew this comment)')
    await comment(id, 'Another.')
    await take()
    await drop(id)
    expect(await store().unanswered(chat)).toEqual([])
  })

  const reply = async (artifactId: ArtifactId, note: string) =>
    value(
      await replyAnnotation(deps, {
        artifactId,
        annotationId: (await only(artifactId)).annotation.id,
        attempt: null,
        raw: { disposition: 'applied', note },
      }),
    )

  test('a reply closes the message and its note is the answer', async () => {
    const id = await report()
    await comment(id)
    await take()
    await reply(id, 'Moved it up.')
    const sent = await messages()
    expect(await store().unanswered(nth(sent).thread)).toEqual([])
    expect(sent.filter((m) => m.kind === 'answer')).toMatchObject([{ text: 'Moved it up.', to: nth(sent).n }])
    expect((await only(id)).state).toBe('answered')
  })

  test('a reply to the old words leaves a change it has not taken open', async () => {
    const id = await report()
    await comment(id)
    await take()
    await edit(id, 'Why not the second?')
    await reply(id, 'Moved it up.')
    const sent = await messages()
    expect((await store().unanswered(nth(sent).thread)).map((m) => m.n)).toEqual([nth(sent, 1).n])
    expect((await only(id)).state).toBe('sent')
  })

  test("his own verdict over his delegate's sends its note as well", async () => {
    const id = await report()
    const verdict = (note: string, by: 'orchestrator' | 'owner') =>
      giveVerdict(deps, { artifactId: id, verdict: 'changes', note, revision: null, by, his: by === 'owner' })
    value(await verdict('Relayed.', 'orchestrator'))
    value(await verdict('My own words.', 'owner'))
    expect(await messages()).toMatchObject([
      { id: `verdict:${id}:1`, author: 'host' },
      { id: `verdict:${id}:1:reopened`, author: 'owner' },
    ])
  })

  test('his verdict with a note is a message too', async () => {
    const id = await report()
    value(await giveVerdict(deps, { artifactId: id, verdict: 'changes', note: 'Shorter.', revision: null, his: true }))
    expect(await messages()).toMatchObject([{ id: `verdict:${id}:1`, kind: 'comment', author: 'owner' }])
  })
})
