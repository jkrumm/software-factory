import type { SQL } from 'bun'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { LibraryModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { libraryPlain } from '../../../cli/src/plain-forms.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresCollectionStore } from '../../src/adapters/postgres/collection-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import type { ArtifactId, CollectionId } from '../../src/domains/checkpoints/artifact.ts'
import { defaultProject } from '@software-factory/contract/project'
import * as shelf from '../../src/domains/checkpoints/shelf.ts'
import type { Key } from '../../src/kernel/keys.ts'
import { readDocumentProducts, readLibrary } from '../../src/read/library.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

let cluster: TestCluster
let sql: SQL

beforeAll(async () => {
  cluster = await startMigratedCluster()
  sql = cluster.sql
})
afterAll(async () => {
  await cluster.stop()
})

const NOW = new Date('2026-12-25T12:00:00Z')
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000)
const id = (name: string) => `artifact_${name}` as ArtifactId

const project = (name: string, work: boolean) =>
  postgresPlanningStore(sql).saveProject({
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

const step = (plan: string, key: string, open: boolean, done = !open) =>
  postgresPlanningStore(sql).savePlanRow({
    project: 'app',
    key,
    plan,
    path: `docs/plan/${plan}/${done ? 'done/' : ''}${key}.yaml`,
    open,
    blob: 'b',
    commit: 'c',
    head: { title: key },
    facts: null,
    paths: [],
    parseError: null,
    syncedAt: NOW,
  })

interface Filed {
  repo?: string
  title?: string
  days?: number
  plans?: string[]
  collection?: string
  asks?: boolean
}

const file = async (name: string, filed: Filed = {}) => {
  const store = postgresCheckpointStore(sql)
  const { repo = 'app', title = `Study ${name}`, days = 3 } = filed
  const at = daysAgo(days)
  await store.insertArtifact({
    id: id(name),
    key: `k-${name}` as Key,
    issueId: null,
    repo,
    kind: 'report',
    title,
    format: 'markdown',
    author: 'lead',
    createdAt: at,
    ...(filed.asks ? { commentsBy: daysAgo(-1) } : {}),
  })
  await store.insertRevision({
    artifactId: id(name),
    n: 1,
    key: `r-${name}` as Key,
    blob: 'blob',
    sha256: 'sha',
    bytes: 1,
    note: null,
    createdAt: at,
    filer: null,
  })
  await store.saveArtifactText({
    artifactId: id(name),
    revision: 1,
    title,
    body: 'words',
    failed: null,
    sentence: `About ${name}.`,
    words: 660,
  })
  await store.addArtifactPlans(
    id(name),
    (filed.plans ?? []).map((plan) => ({ plan, how: 'stated' as const })),
    at,
  )
  if (filed.collection)
    await postgresCollectionStore(sql).setArtifactCollection(id(name), filed.collection as CollectionId, null)
}

const read = async (options: { product?: string; past?: boolean } = {}) =>
  LibraryModel.parse(await readLibrary(sql, { now: NOW, productsFile: { products: [] }, shelf, ...options }))

const ids = (documents: readonly { id: string }[]) => documents.map((one) => one.id.slice('artifact_'.length))

beforeEach(async () => {
  await resetMigrated(sql)
  await project('app', false)
  await project('client', true)
})

describe('the library', () => {
  test('current by plan with its state and steps, two plans, no plan and past', async () => {
    await step('see', 'see-a', false)
    await step('see', 'see-b', true)
    await step('gone', 'gone-a', false)
    // a removed open row: neither open nor done, so no step
    await step('see', 'see-pruned', false, false)
    await file('both', { plans: ['app/see', 'app/other'] })
    await file('over', { plans: ['app/gone'], days: 30 })
    await file('loose')
    await file('stale', { days: 20 })
    await step('other', 'other-a', true)

    const model = await read({ past: true })

    expect(model.current.map((group) => [group.plan, ids(group.documents)])).toEqual([
      ['app/other', ['both']],
      ['app/see', ['both']],
      [null, ['loose']],
    ])
    expect(model.current[1]).toMatchObject({ built: 1, total: 2, state: 'waiting', product: 'app' })
    expect(model.current[1]?.documents[0]).toMatchObject({ sentence: 'About both.', minutes: 3, mark: 'new' })
    expect(model.past.count).toBe(2)
    expect(model.past.months?.map((month) => [month.month, ids(month.documents)])).toEqual([
      ['2026-12', ['stale']],
      ['2026-11', ['over']],
    ])
    expect((await read()).past.months).toBeUndefined()
  })

  test('a question, an unanswered comment and a pin hold a document in current', async () => {
    const store = postgresCheckpointStore(sql)
    await file('asked', { days: 40, asks: true })
    await file('said', { days: 40 })
    await store.insertAnnotation({
      id: 'annotation_1',
      key: 'a-1' as Key,
      artifactId: id('said'),
      revision: 1,
      quote: 'words',
      path: null,
      occurrence: null,
      prefix: null,
      suffix: null,
      image: null,
      comment: 'why?',
      author: 'owner',
      at: daysAgo(30),
      editedAt: null,
      disposition: null,
      dispositionNote: null,
      disposedAt: null,
      place: null,
    })
    await postgresCollectionStore(sql).insertCollection({
      id: 'collection_pinned' as CollectionId,
      key: 'c-1' as Key,
      title: 'Pinned',
      repo: 'app',
      leadArtifactId: null,
      pinnedAt: daysAgo(30),
      createdAt: daysAgo(40),
    })
    await file('pinned', { days: 40, collection: 'collection_pinned' })

    const model = await read()

    expect(ids(model.current[0]?.documents ?? []).sort()).toEqual(['asked', 'pinned', 'said'])
    expect(ids(model.asks)).toEqual(['asked'])
    expect(model.comments).toEqual([
      {
        id: id('said'),
        title: 'Study said',
        count: 1,
        applied: 0,
        deferred: 0,
        declined: 0,
        since: daysAgo(30).toISOString(),
      },
    ])
    expect(model.past.count).toBe(0)
  })

  test('the answered comments counted are those of the last 14 days', async () => {
    const store = postgresCheckpointStore(sql)
    await file('answered', { days: 40 })
    // one written and answered long ago, one written as long ago and answered yesterday
    for (const [n, answered] of [
      [1, 30],
      [2, 1],
    ] as const) {
      await store.insertAnnotation({
        id: `annotation_${n}`,
        key: `a-${n}` as Key,
        artifactId: id('answered'),
        revision: 1,
        quote: 'words',
        path: null,
        occurrence: null,
        prefix: null,
        suffix: null,
        image: null,
        comment: 'why?',
        author: 'owner',
        at: daysAgo(30),
        editedAt: null,
        disposition: null,
        dispositionNote: null,
        disposedAt: null,
        place: null,
      })
      await store.disposeAnnotation(`annotation_${n}`, 'applied', '', daysAgo(answered))
    }

    expect((await read()).comments[0]).toMatchObject({ count: 0, applied: 1, since: daysAgo(1).toISOString() })
  })

  test('a collection of six is one document, shown as its lead page', async () => {
    await postgresCollectionStore(sql).insertCollection({
      id: 'collection_six' as CollectionId,
      key: 'c-6' as Key,
      title: 'Six',
      repo: 'app',
      leadArtifactId: null,
      pinnedAt: null,
      createdAt: daysAgo(3),
    })
    for (const n of [1, 2, 3, 4, 5, 6]) await file(`page${n}`, { collection: 'collection_six' })
    await sql`UPDATE factory.artifact_collections SET lead_artifact_id = ${id('page2')} WHERE id = 'collection_six'`

    const model = await read()

    expect(model.current.map((group) => ids(group.documents))).toEqual([['page2']])
    expect(model.current[0]?.documents[0]?.pages).toBe(6)
  })

  test('a page added to a collection after his look marks it changed', async () => {
    await postgresCollectionStore(sql).insertCollection({
      id: 'collection_grown' as CollectionId,
      key: 'c-g' as Key,
      title: 'Grown',
      repo: 'app',
      leadArtifactId: null,
      pinnedAt: null,
      createdAt: daysAgo(5),
    })
    await file('first', { days: 5, collection: 'collection_grown' })
    await sql`UPDATE factory.artifact_collections SET lead_artifact_id = ${id('first')} WHERE id = 'collection_grown'`
    await postgresCheckpointStore(sql).markArtifactSeen(id('first'), 1, daysAgo(4), undefined, true)
    expect((await read()).current[0]?.documents[0]?.mark).toBeNull()

    await file('added', { days: 1, collection: 'collection_grown' })

    expect((await read()).current[0]?.documents[0]?.mark).toBe('changed')
  })

  test('a plan reads building while a row is watched, later until released, over when its rows shipped elsewhere', async () => {
    const planning = postgresPlanningStore(sql)
    for (const [plan, later] of [
      ['see', null],
      ['next', { after: ['app/see'] }],
    ] as const) {
      await planning.savePlan({
        id: `app/${plan}`,
        project: 'app',
        plan,
        product: 'app',
        title: plan,
        name: null,
        about: ['app'],
        outcome: null,
        appetite: null,
        decided: null,
        chunks: null,
        notLookedAt: null,
        release: null,
        later: later ? { after: [...later.after] } : null,
        documents: [],
        blob: 'blob',
        commit: 'commit',
        parseError: null,
        syncedAt: NOW,
      })
    }
    await step('see', 'see-a', true)
    await step('next', 'next-a', true)
    await sql`INSERT INTO factory.issues (id, repo, state, title, kind, origin, filed_at, updated_at, version, seat, size, checkpoint, attempt)
      VALUES ('issue_1', 'app', 'watching', 't', 'feature', 'factory', ${NOW}, ${NOW}, 1, '"lead"', 'm', 'none', 1)`
    await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('app', 'see-a', 'issue_1', ${NOW})`
    await file('one', { plans: ['app/see'] })
    await file('two', { plans: ['app/next'] })
    const stateOf = async () => Object.fromEntries((await read()).current.map((group) => [group.plan, group.state]))

    expect(await stateOf()).toEqual({ 'app/see': 'building', 'app/next': 'later' })

    await sql`UPDATE factory.issues SET state = 'closed', outcome = 'cancelled', closed_at = ${NOW} WHERE id = 'issue_1'`
    await sql`INSERT INTO factory.issue_events (id, issue_id, version, kind, result, to_state, payload, at, key, actor)
      VALUES (1, 'issue_1', 1, 'cancelled', 'applied', 'closed', '{"shippedElsewhere": true}'::jsonb, ${NOW}, 'e-1', 'owner')`

    expect(await stateOf()).toEqual({ 'app/see': 'over', 'app/next': 'waiting' })
  })

  test('a Concept asks him while the review wait holds it and no verdict is given', async () => {
    await sql`INSERT INTO factory.issues (id, repo, state, wait_reason, title, kind, origin, filed_at, updated_at, version, seat, size, checkpoint, attempt)
      VALUES ('issue_2', 'app', 'waiting', 'review', 't', 'feature', 'factory', ${NOW}, ${NOW}, 1, '"lead"', 'm', 'none', 1)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, version, kind, result, to_state, wait, payload, at, key, actor)
      VALUES (2, 'issue_2', 1, 'spec_submitted', 'applied', 'waiting', '{"holds": {"id": "artifact_concept"}}'::jsonb,
        '{}'::jsonb, ${NOW}, 'e-2', 'lead')`
    await file('concept', { days: 40 })
    await sql`UPDATE factory.artifacts SET kind = 'concept', issue_id = 'issue_2' WHERE id = ${id('concept')}`

    expect(ids((await read()).asks)).toEqual(['concept'])

    await sql`UPDATE factory.issue_events SET wait = jsonb_set(wait, '{verdictGiven}', '"changes"') WHERE id = '2'`
    expect(ids((await read()).asks)).toEqual([])
  })

  test('a collection without a lead is a shelf: each page is its own document at its own plan', async () => {
    await postgresCollectionStore(sql).insertCollection({
      id: 'collection_plans' as CollectionId,
      key: 'c-p' as Key,
      title: 'plans',
      repo: 'app',
      leadArtifactId: null,
      pinnedAt: null,
      createdAt: daysAgo(5),
    })
    await step('one', 'one-a', true)
    await step('two', 'two-a', true)
    await file('first', { days: 2, plans: ['app/one'], collection: 'collection_plans' })
    await file('second', { days: 1, plans: ['app/two'], collection: 'collection_plans' })
    // a page of a shelf stays a document though its Issue is a row that reads a figure
    await sql`UPDATE factory.plan_rows SET head = head || '{"measures": "a figure"}'::jsonb WHERE key = 'two-a'`
    await sql`INSERT INTO factory.issues (id, repo, state, title, kind, origin, filed_at, updated_at, version, seat, size, checkpoint, attempt)
      VALUES ('issue_3', 'app', 'queued', 't', 'feature', 'factory', ${NOW}, ${NOW}, 1, '"lead"', 'm', 'none', 1)`
    await sql`INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('app', 'two-a', 'issue_3', ${NOW})`
    await sql`UPDATE factory.artifacts SET issue_id = 'issue_3' WHERE id = ${id('second')}`

    expect((await read()).current.map((group) => [group.plan, ids(group.documents)])).toEqual([
      ['app/two', ['second']],
      ['app/one', ['first']],
    ])
  })

  test('open again, and a revision after his last look is changed', async () => {
    const store = postgresCheckpointStore(sql)
    for (const n of [1, 2, 3, 4, 5]) await file(`seen${n}`)
    for (const n of [1, 2, 3, 4, 5])
      await store.markArtifactSeen(id(`seen${n}`), 1, daysAgo(3 - n / 10), undefined, true)
    await store.insertRevision({
      artifactId: id('seen5'),
      n: 2,
      key: 'r2' as Key,
      blob: 'blob',
      sha256: 'sha2',
      bytes: 1,
      note: null,
      createdAt: daysAgo(1),
      filer: null,
    })

    const model = await read()

    expect(ids(model.again)).toEqual(['seen5', 'seen4', 'seen3', 'seen2'])
    expect(model.again.map((one) => one.mark)).toEqual(['changed', null, null, null])
  })

  test("a work repo's document is listed with its plan, and --product narrows the list", async () => {
    await file('theirs', { repo: 'client', plans: ['client/job'] })
    await file('ours')

    expect((await read()).current.flatMap((group) => ids(group.documents)).sort()).toEqual(['ours', 'theirs'])
    expect((await read({ product: 'client' })).current.flatMap((group) => ids(group.documents))).toEqual(['theirs'])
    // the search narrows by the same mapping
    const under = await readDocumentProducts(sql, { now: NOW, productsFile: { products: [] } })
    expect(under.get(id('theirs'))).toEqual(['client'])
  })

  test("the agents' own documents are a number, listed on request and never new", async () => {
    await file('mine')
    // a spec and a lead's evidence report are written for agents
    await file('spec', { title: 'Spec of the change' })
    await sql`UPDATE factory.artifacts SET kind = 'spec' WHERE id = ${id('spec')}`
    await sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_9', 'app', 'queued', 1)`
    await file('evidence', { title: 'Findings', days: 2 })
    await sql`UPDATE factory.artifacts SET issue_id = 'issue_9' WHERE id = ${id('evidence')}`

    const closed = await read()
    expect(closed.agents).toEqual({ count: 2 })
    expect(closed.current.flatMap((group) => ids(group.documents))).toEqual(['mine'])

    const { agents, current } = LibraryModel.parse(
      await readLibrary(sql, { now: NOW, productsFile: { products: [] }, shelf, agents: true }),
    )
    expect(ids(agents.documents ?? [])).toEqual(['evidence', 'spec'])
    expect(agents.count).toBe(agents.documents?.length ?? -1)
    expect(agents.documents?.map((one) => one.mark)).toEqual([null, null])
    expect(current.flatMap((group) => ids(group.documents))).toEqual(['mine'])
    expect(libraryPlain({ ...closed, agents })).toContain(`agents\t${id('spec')}\t`)
    expect((await read({ product: 'other' })).agents.count).toBe(0)

    // a plan only a spec links measures the Issue of a study: the study stays his
    await file('study', { title: 'Research on speed' })
    await sql`UPDATE factory.artifacts SET issue_id = 'issue_9' WHERE id = ${id('study')}`
    await postgresPlanningStore(sql).savePlanRow({
      project: 'app',
      key: 'perf-read',
      plan: 'perf',
      path: 'docs/plan/perf/perf-read.yaml',
      open: true,
      blob: 'b',
      commit: 'c',
      head: { title: 'read', issue: 9, measures: 'speed' },
      facts: null,
      paths: [],
      parseError: null,
      syncedAt: NOW,
    })
    await postgresCheckpointStore(sql).addArtifactPlans(id('spec'), [{ plan: 'app/perf', how: 'stated' }], NOW)
    expect((await read()).current.flatMap((group) => ids(group.documents)).sort()).toEqual(['mine', 'study'])
  })

  test('written for the steps the plan had when a fresh revision was stored; unknown for an old one', async () => {
    await step('see', 'see-a', true)
    await step('see', 'see-b', true)
    const store = postgresCheckpointStore(sql)
    await file('old', { plans: ['app/see'], title: 'Plan: old' })
    await file('fresh', { plans: ['app/see'] })
    await sql`UPDATE factory.artifact_revisions SET created_at = now() WHERE artifact_id = ${id('fresh')}`
    await sql`DELETE FROM factory.artifact_texts WHERE artifact_id = ${id('fresh')}`
    await store.saveArtifactText({
      artifactId: id('fresh'),
      revision: 1,
      title: 'Study fresh',
      body: 'words',
      failed: null,
      sentence: '',
      words: 1,
    })

    const documents = (await read()).current[0]?.documents ?? []

    expect(Object.fromEntries(documents.map((one) => [one.title, one.writtenFor]))).toEqual({
      'Study fresh': 2,
      'Plan: old': null,
    })
  })
})

describe('mark as new', () => {
  const at = NOW
  const mark = async (name: string) =>
    (await read()).current.flatMap((group) => group.documents).find((one) => one.id === id(name))?.mark

  test('a read document is new again, and Undo puts the mark he had back', async () => {
    await file('one', { plans: [] })
    const store = postgresCheckpointStore(sql)
    await store.markArtifactSeen(id('one'), null, at, undefined, true)
    expect(await mark('one')).toBeNull()
    expect(await store.markArtifactUnread(id('one'), at)).toBe(true)
    expect(await mark('one')).toBe('new')
    expect((await store.seenMarks([id('one')])).size).toBe(0)
    expect(await store.unmarkArtifactUnread(id('one'))).toBe(true)
    expect(await mark('one')).toBeNull()
    expect(await store.markArtifactUnread(id('none'), at)).toBe(false)
  })

  test('a page or a whole collection he read is new again, and Undo takes that back', async () => {
    const shelfId = 'collection_shelf' as CollectionId
    await postgresCollectionStore(sql).insertCollection({
      id: shelfId,
      key: 'k-shelf' as Key,
      title: 'Shelf',
      repo: 'app',
      leadArtifactId: null,
      pinnedAt: null,
      createdAt: at,
    })
    await file('one', { plans: [], collection: shelfId })
    await file('two', { plans: [], collection: shelfId })
    const collections = postgresCollectionStore(sql)
    await collections.markCollectionSeen(shelfId, at)
    const store = postgresCheckpointStore(sql)
    await store.markArtifactUnread(id('one'), at)
    expect([await mark('one'), await mark('two')]).toEqual(['new', null])
    await store.unmarkArtifactUnread(id('one'))
    expect(await mark('one')).toBeNull()
    await collections.markCollectionUnread(shelfId, at)
    expect([await mark('one'), await mark('two')]).toEqual(['new', 'new'])
    await collections.unmarkCollectionUnread(shelfId)
    expect([await mark('one'), await mark('two')]).toEqual([null, null])
    // a page he marked on its own stays marked when the collection's mark is taken back
    await store.markArtifactUnread(id('one'), at)
    await collections.markCollectionUnread(shelfId, at)
    await collections.unmarkCollectionUnread(shelfId)
    expect([await mark('one'), await mark('two')]).toEqual(['new', null])
  })

  test('a page read through its collection alone can be marked new', async () => {
    const shelfId = 'collection_shelf' as CollectionId
    const collections = postgresCollectionStore(sql)
    await collections.insertCollection({
      id: shelfId,
      key: 'k-shelf' as Key,
      title: 'Shelf',
      repo: 'app',
      leadArtifactId: null,
      pinnedAt: null,
      createdAt: at,
    })
    // it asks for comments and he never opened it: the collection's read gives it no row of its own
    await file('asks', { plans: [], collection: shelfId, asks: true })
    await collections.markCollectionSeen(shelfId, at)
    const store = postgresCheckpointStore(sql)
    expect(await mark('asks')).not.toBe('new')
    await store.markArtifactUnread(id('asks'), at)
    expect(await mark('asks')).toBe('new')
    await store.unmarkArtifactUnread(id('asks'))
    expect(await mark('asks')).not.toBe('new')
  })

  test('reading a lead page ends the mark it put on its collection', async () => {
    const shelfId = 'collection_led' as CollectionId
    const collections = postgresCollectionStore(sql)
    await collections.insertCollection({
      id: shelfId,
      key: 'k-led' as Key,
      title: 'Led',
      repo: 'app',
      leadArtifactId: null,
      pinnedAt: null,
      createdAt: at,
    })
    await file('lead', { plans: [], collection: shelfId })
    await collections.updateCollection(shelfId, { leadArtifactId: id('lead') })
    await collections.markCollectionSeen(shelfId, at)
    const store = postgresCheckpointStore(sql)
    await store.markArtifactUnread(id('lead'), at)
    await store.markArtifactSeen(id('lead'), null, at, undefined, false)
    const left = await sql`SELECT subject_id FROM factory.marked_new`
    expect(left).toHaveLength(0)
  })

  test('reading it again takes the mark back too', async () => {
    await file('one', { plans: [] })
    const store = postgresCheckpointStore(sql)
    await store.markArtifactSeen(id('one'), null, at, undefined, false)
    await store.markArtifactUnread(id('one'), at)
    await store.markArtifactSeen(id('one'), null, at, undefined, false)
    expect(await mark('one')).toBeNull()
  })
})
