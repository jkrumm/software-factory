import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { ArtifactSearch } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { createApp } from '../../src/api/app.ts'
import { fillArtifactTexts, searchArtifacts } from '../../src/app/artifact-search.ts'
import { readArtifact, setArtifactRetired } from '../../src/app/artifact-new.ts'
import { checkpointUses } from '../../src/app/checkpoints-uses.ts'
import type { CheckpointLoopDeps } from '../../src/app/checkpoints-loop.ts'
import type { PageDeps } from '../../src/app/checkpoints-pages.ts'
import { annotateArtifact, replyAnnotation, reviseArtifact, submitArtifact } from '../../src/app/checkpoints.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import type { ArtifactId } from '../../src/domains/checkpoints/artifact.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { passageOf, searchTerms } from '../../src/domains/checkpoints/search.ts'
import { healthOf } from '../../src/read/health.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import type { Result } from '../../src/kernel/result.ts'
import { fakeAgw } from '../support/agw.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

let db: TestCluster
let blobDir: string
let deps: CheckpointLoopDeps & PageDeps
const clock = fixedClock('2026-03-01T12:00:00Z')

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
  clock.set(new Date('2026-03-01T12:00:00Z'))
  deps = {
    uow: postgresUnitOfWork(db.sql, (tx) => ({
      work: postgresWorkStore(tx),
      checkpoints: postgresCheckpointStore(tx),
    })) as CheckpointLoopDeps['uow'],
    clock,
    ids: sequentialIds(),
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'https://console.example.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    agw: fakeAgw({}),
    recheckAfterMs: 0,
    notifier: {
      send: async () => ({ ok: true, value: undefined }),
      clear: async () => ({ ok: true, value: undefined }),
    },
  }
})

/** `artifact read` and `retire` take the planning stores' unit of work; they touch the checkpoints store alone. */
const standalone = () => deps as unknown as Parameters<typeof readArtifact>[0]

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

let issue: IssueId
async function workingIssue(): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', 'search'),
      event: { kind: 'filed', payload: { repo: 'example', title: 't', kind: 'bug', origin: 'you' }, actor: 'factory' },
    }),
  )
  const id = filed.issue.id
  const events: AnyIssueEvent[] = [
    { kind: 'settled', payload: {}, actor: 'factory' },
    { kind: 'admitted', payload: {}, actor: 'factory' },
    { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' },
  ]
  for (const event of events)
    value(await recordIssueEvent(deps, { issueId: id, key: key('test', id, event.kind), event }))
  return id
}

async function report(title: string, content: string, contentFormat: 'markdown' | 'html' = 'markdown') {
  const submitted = value(
    await submitArtifact(deps, {
      issueId: issue,
      attempt: 1,
      raw: { kind: 'report', title, content, contentFormat },
    }),
  )
  clock.set(new Date(clock.now().getTime() + 1000))
  return submitted.artifact.id
}

const search = async (query: string, retired = false) =>
  value(await searchArtifacts(deps, { query, retired, limit: 50 }))
const ids = async (query: string, retired = false) => (await search(query, retired)).map((hit) => hit.id)
const fill = async () => value(await fillArtifactTexts(deps))

beforeEach(async () => {
  issue = await workingIssue()
})

describe('artifact search', () => {
  test('finds a word of the body, a German word, and nothing that is only in HTML markup', async () => {
    const page = await report('Plain page', '<p class="zebraclass">The queue holds <b>Warteschlange</b></p>', 'html')
    const other = await report('Other', '# Head\n\nÜbergänge are slow')
    expect(await fill()).toBe(2)
    expect(await ids('queue')).toEqual([page])
    expect(await ids('warteschlange')).toEqual([page])
    // as written: the test cluster has no locale and lower-cases ASCII alone, production's folds umlauts
    expect(await ids('Übergänge')).toEqual([other])
    expect(await ids('zebraclass')).toEqual([])
    const [hit] = await search('queue')
    expect(hit?.passage).toContain('The queue holds')
    expect(hit?.product).toBe('example')
    expect(await fill()).toBe(0)
  })

  test('narrows by the product a document is placed under, before the limit', async () => {
    const placed = await report('Placed', 'a shared word')
    const other = await report('Other', 'a shared word')
    await fill()
    const narrowed = async (product: string) =>
      value(
        await searchArtifacts(
          { ...deps, documentProducts: async () => new Map([[placed, ['Basalt', 'Argo']]]) },
          { query: 'shared', retired: false, limit: 1, product },
        ),
      ).map((hit) => [hit.id, hit.product])
    expect(await narrowed('Argo')).toEqual([[placed, 'Basalt']])
    expect(await narrowed('example')).toEqual([[other, 'example']])
  })

  test('finds an identifier with underscores in Markdown', async () => {
    const id = await report('Identifiers', 'The table `artifact_texts` and FACTORY_REPO_ROOTS are _new_.')
    await fill()
    expect(await ids('artifact_texts')).toEqual([id])
    expect(await ids('FACTORY_REPO_ROOTS')).toEqual([id])
    expect(await ids('new')).toEqual([id])
  })

  test('takes quotes and a minus word, and puts title hits first, then an opened document before a plain one', async () => {
    // the opened one is the older: without counting double, the newer plain one would come first
    const opened = await report('First', 'the merge window closes')
    const plain = await report('Second', 'the merge window closes')
    const titled = await report('Merge window rules', 'something else: window of a merge')
    await fill()
    value(await readArtifact(standalone(), { artifactId: opened, opened: true }))
    expect(await ids('merge window')).toEqual([titled, opened, plain])
    expect(await ids('"merge window"')).toEqual([titled, opened, plain])
    expect(await ids('"window closes"')).toEqual([opened, plain])
    expect(await ids('merge -else')).toEqual([opened, plain])
    expect(await ids('window -rules -closes')).toEqual([])
  })

  test('finds a comment and its answer, with its place', async () => {
    const id = await report('Commented', 'The lead writes a plan.')
    value(
      await annotateArtifact(deps, {
        artifactId: id,
        revision: null,
        author: 'owner',
        raw: { quote: 'writes a plan', comment: 'Too slow, use a shortcut' },
      }),
    )
    const [annotation]: { id: string }[] = await db.sql`SELECT id FROM factory.annotations`
    value(
      await replyAnnotation(deps, {
        artifactId: id,
        annotationId: annotation?.id ?? '',
        attempt: 1,
        raw: { disposition: 'declined', note: 'The abbreviation would lose the checkpoint' },
      }),
    )
    await fill()
    const [bySaid] = await search('shortcut')
    expect(bySaid?.id).toBe(id)
    expect(bySaid?.passage).toContain('shortcut')
    expect(bySaid?.comment).toMatchObject({ quote: 'writes a plan', revision: 1, disposition: 'declined' })
    expect(bySaid?.comment?.at).toBeInstanceOf(Date)
    expect(bySaid?.inText).toBe(false)
    const [byAnswer] = await search('checkpoint')
    expect(byAnswer?.comment?.answer).toContain('checkpoint')
  })

  test('shows his comment before a lead’s on the same document', async () => {
    const id = await report('Shared', 'The lead writes a plan.')
    for (const [author, comment] of [
      ['owner', 'the ledger again'],
      ['lead', 'ledger, ledger, ledger'],
    ] as const) {
      value(
        await annotateArtifact(deps, {
          artifactId: id,
          revision: null,
          author,
          raw: { quote: 'writes a plan', comment },
        }),
      )
    }
    await fill()
    const [hit] = await search('ledger')
    expect(hit?.comment).toMatchObject({ author: 'owner', comment: 'the ledger again' })
  })

  test('hides a retired document without --retired', async () => {
    const id = await report('Old', 'obsolete words')
    await fill()
    value(await setArtifactRetired(standalone(), { artifactId: id, retired: true }))
    expect(await ids('obsolete')).toEqual([])
    expect(await ids('obsolete', true)).toEqual([id])
  })

  test('a new revision replaces the old text', async () => {
    const id = await report('Revised', 'the elephant')
    await fill()
    value(await reviseArtifact(deps, { artifactId: id, attempt: null, content: 'the giraffe', note: null }))
    expect(await fill()).toBe(1)
    expect(await ids('giraffe')).toEqual([id])
    expect(await ids('elephant')).toEqual([])
  })

  test('a text Postgres refuses is stored empty with the reason, and the pass goes on', async () => {
    // the real refusal is a tsvector over 1 MB (multi-byte text in a UTF-8 cluster); the test cluster has no locale, so a
    // trigger raises the same class of error for one body
    await db.sql`CREATE FUNCTION public.refuse_text() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.body LIKE '%refuse me%' THEN
          RAISE EXCEPTION 'string is too long for tsvector' USING ERRCODE = 'program_limit_exceeded';
        END IF;
        RETURN NEW;
      END $$`
    await db.sql`CREATE TRIGGER refuse_text BEFORE INSERT ON factory.artifact_texts
      FOR EACH ROW EXECUTE FUNCTION public.refuse_text()`
    try {
      const refused = await report('Huge needle', 'refuse me')
      const fine = await report('Fine', 'haystack')
      expect(await fill()).toBe(2)
      const [row]: { body: string; failed: string | null }[] =
        await db.sql`SELECT body, failed FROM factory.artifact_texts WHERE artifact_id = ${refused}`
      expect(row?.body).toBe('')
      expect(row?.failed).toContain('tsvector')
      expect(await ids('haystack')).toEqual([fine])
      expect(await ids('needle')).toEqual([refused])
      expect(await fill()).toBe(0)
    } finally {
      await db.sql`DROP TRIGGER refuse_text ON factory.artifact_texts`
      await db.sql`DROP FUNCTION public.refuse_text()`
    }
  })

  test('over HTTP the owner and an agent search, a comma too, and the read token gets 403', async () => {
    const id: ArtifactId = await report('Served', 'a searchable, readable sentence')
    await fill()
    const TOKENS = {
      owner: 'owner-token-0123456789',
      agent: 'agent-token-0123456789',
      read: 'read-token-0123456789',
    }
    const app = createApp({
      tokens: TOKENS,
      health: {
        read: async () => healthOf({ version: 'test', databaseFailure: null, tickAt: null, queueMovedAt: null }),
      },
      checkpoints: checkpointUses(deps),
      log: () => {},
    })
    const get = (token: string) =>
      app.handle(
        new Request('http://localhost/v1/artifacts/search?q=searchable', {
          headers: { authorization: `Bearer ${token}` },
        }),
      )
    const comma = await app.handle(
      new Request(`http://localhost/v1/artifacts/search?q=${encodeURIComponent('searchable, readable sentence')}`, {
        headers: { authorization: `Bearer ${TOKENS.owner}` },
      }),
    )
    expect(comma.status).toBe(200)
    expect(ArtifactSearch.parse(await comma.json()).results.map((hit) => hit.id)).toEqual([id])
    for (const token of [TOKENS.owner, TOKENS.agent]) {
      const answer = await get(token)
      expect(answer.status).toBe(200)
      expect(ArtifactSearch.parse(await answer.json()).results.map((hit) => hit.id)).toEqual([id])
    }
    expect((await get(TOKENS.read)).status).toBe(403)
  })
})

describe('the passage of a hit', () => {
  test('leaves out a minus word and or, and takes a phrase first', () => {
    expect(searchTerms('alpha "beta gamma" -delta or -"e f" zeta')).toEqual(['beta gamma', 'alpha', 'zeta'])
  })

  test('is cut around a whole word, never inside another', () => {
    const text = `concatenate ${'x '.repeat(200)}the cat sleeps ${'y '.repeat(200)}`
    expect(passageOf(text, ['cat'])).toContain('the cat sleeps')
    expect(passageOf(text, ['cat'])).toStartWith('…')
  })
})
