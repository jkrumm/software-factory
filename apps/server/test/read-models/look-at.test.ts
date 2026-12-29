import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LookAtModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { filePictures } from '../../src/adapters/blobs/pictures.ts'
import { createApp } from '../../src/api/app.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const pictureDir = mkdtempSync(join(tmpdir(), 'factory-look-'))
const pictures = filePictures(pictureDir)
const NOW = new Date('2026-12-09T12:00:00Z')
const DAY = 86_400_000
const TOKEN = 'owner-token-0123456789'
const READ = 'read-token-0123456789'
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY)
const pictureName = (n: number): string => `${n.toString(16).padStart(64, '0')}.png`

describe('look at', () => {
  let db: TestCluster
  let app: ReturnType<typeof createApp>
  let clock = NOW
  let next = 0

  interface Ship {
    plan?: string
    title?: string
    repo?: string
    at?: Date
    open?: boolean
    seenBy?: string
    /** the ship's sentence of what there is now */
    result?: string
    picture?: boolean
    /** the running page its ship named; null: none */
    look?: string | null
    marks?: ('applied' | 'declined' | null)[]
    measured?: ('met' | 'missed')[]
  }

  const ship = async (input: Ship = {}): Promise<string> => {
    const { sql } = db
    const n = ++next
    const id = `issue_${n}`
    const at = input.at ?? ago(1)
    const repo = input.repo ?? 'app'
    const title = input.title ?? `change ${n}`
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, plan, title, version, closed_at)
      VALUES (${id}, ${repo}, ${input.open ? 'working' : 'closed'}, ${input.open ? null : 'done'}, ${input.plan ?? null},
        ${title}, 2, ${input.open ? null : at})`
    const name = input.picture === false ? undefined : pictureName(n)
    if (name) await Bun.write(join(pictureDir, name), 'png')
    const payload = {
      ...(name ? { picture: name } : {}),
      seenBy: input.seenBy ?? 'him',
      ...(input.result ? { result: input.result } : {}),
      ...(input.look === null ? {} : { look: input.look ?? 'https://example.com/page' }),
      ...(input.measured
        ? {
            measured: input.measured.map((verdict, i) => ({
              figure: `f${i}`,
              before: '4 h',
              target: '1 h',
              now: '1 h',
              verdict,
            })),
          }
        : {}),
    }
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`${id}_2`}, ${id}, ${`${id}_2`}, 'shipped', ${JSON.stringify(payload)}::text::jsonb, 'owner', ${at},
        'applied', 2, 'watching')`
    for (const [i, disposition] of (input.marks ?? []).entries()) {
      await sql`INSERT INTO factory.mark_sessions (id, repo, origin, pathname, url, created_at)
        VALUES (${`s${n}`}, ${repo}, ${`o${n}`}, '/', 'u', ${at}) ON CONFLICT DO NOTHING`
      await sql`INSERT INTO factory.marks (key, session_id, repo, url, pathname, comment, element, element_path, payload,
          issue_id, disposition, answered_at, created_at, sent_at)
        VALUES (${`k${n}-${i}`}, ${`s${n}`}, ${repo}, 'u', '/', 'c', 'e', 'p', '{}'::jsonb, ${id}, ${disposition}, ${disposition ? at : null}, ${at}, ${at})`
    }
    return id
  }

  /** an open Issue keeps a plan from being over */
  const building = (plan: string) => ship({ plan, picture: false, open: true })

  interface Doc {
    plan?: string
    title?: string
    at?: Date
    repo?: string
    issue?: string
    collection?: { id: string; lead: boolean }
    /** a second revision at this time, with this many of his comments answered */
    answered?: { at: Date; comments: number }
    opened?: Date
  }

  const document = async (input: Doc = {}): Promise<string> => {
    const { sql } = db
    const id = `artifact_0199f000-0000-7000-8000-${String(++next).padStart(12, '0')}`
    const title = input.title ?? `Plan: thing ${next}`
    const at = input.at ?? ago(1)
    if (input.collection)
      await sql`INSERT INTO factory.artifact_collections (id, key, title, repo, created_at)
        VALUES (${input.collection.id}, ${input.collection.id}, 'c', 'app', ${at}) ON CONFLICT DO NOTHING`
    await sql`INSERT INTO factory.artifacts (id, key, issue_id, repo, kind, title, format, author, created_at, collection_id)
      VALUES (${id}, ${id}, ${input.issue ?? null}, ${input.repo ?? 'app'}, 'report', ${title}, 'markdown', 'lead', ${at},
        ${input.collection?.id ?? null})`
    if (input.collection?.lead)
      await sql`UPDATE factory.artifact_collections SET lead_artifact_id = ${id} WHERE id = ${input.collection.id}`
    const revision = async (n: number, made: Date) =>
      sql`INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, created_at)
        VALUES (${id}, ${n}, ${`${id}-${n}`}, 'b', 's', 1, ${made})`
    await revision(1, at)
    await sql`INSERT INTO factory.artifact_texts (artifact_id, revision, title, body, tsv, sentence, words)
      VALUES (${id}, 1, ${title}, 'body', ''::tsvector, ${`First sentence of ${title}.`}, 660)`
    if (input.plan)
      await sql`INSERT INTO factory.artifact_plans (artifact_id, plan, how, at) VALUES (${id}, ${input.plan}, 'stated', ${at})`
    if (input.answered) {
      await revision(2, input.answered.at)
      for (let i = 0; i < input.answered.comments; i++)
        await sql`INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, comment, author, at, disposition, disposed_at)
          VALUES (${`${id}-a${i}`}, ${`${id}-a${i}`}, ${id}, 1, 'q', 'c', 'owner', ${at}, 'applied', ${input.answered.at})`
    }
    if (input.opened)
      await sql`INSERT INTO factory.artifact_seen (subject_id, kind, seen_at, revision_seen, opened_at)
        VALUES (${id}, 'artifact', ${input.opened}, 1, ${input.opened})`
    return id
  }

  const call = (path: string, token: string, init?: RequestInit) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      }),
    )
  const look = async (query = '', token = TOKEN): Promise<LookAtModel> => {
    const response = await call(`/v1/look-at${query}`, token)
    expect(response.status).toBe(200)
    return LookAtModel.parse(await response.json())
  }
  const looked = (subject: string) => call('/v1/looked', TOKEN, { method: 'POST', body: JSON.stringify({ subject }) })
  const ids = (model: LookAtModel) => model.entries.map((entry) => entry.id)

  beforeAll(async () => {
    db = await startMigratedCluster()
    app = createApp({
      tokens: { owner: TOKEN, read: READ },
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      lookAt: { sql: db.sql, now: () => clock, keptPicture: (name) => pictures.has(name) },
    })
  }, 120_000)

  beforeEach(async () => {
    await resetMigrated(db.sql)
    clock = NOW
    next = 0
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('app', '/src/app', 'file', '{}'::jsonb), ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
  })

  /** what its plan.md says it is for */
  const planned = (plan: string, outcome: string) =>
    db.sql`INSERT INTO factory.plans (id, project, plan, name, outcome, blob, commit, synced_at)
      VALUES (${plan}, ${plan.split('/')[0]}, ${plan.split('/')[1]}, ${plan.split('/')[1]}, ${outcome}, 'b', 'c', ${NOW})`

  afterAll(async () => {
    await db?.stop()
    await rm(pictureDir, { recursive: true, force: true })
  })

  test('nothing at all is an empty list', async () => {
    expect(await look()).toEqual({ at: NOW.toISOString(), entries: [], more: 0, minutes: 0 })
  })

  test('a result called not useful leaves the list, stands under seen, and Undo brings it back', async () => {
    const id = await ship({ at: ago(1) })
    const post = (path: string) => call(path, TOKEN, { method: 'POST', body: JSON.stringify({ subject: id }) })
    expect((await post('/v1/not-useful')).status).toBe(200)
    expect(ids(await look())).toEqual([])
    expect((await look('?seen=true')).entries.map((entry) => [entry.id, entry.notUseful])).toEqual([[id, true]])
    expect((await post('/v1/not-useful/undo')).status).toBe(200)
    expect((await look()).entries.map((entry) => [entry.id, entry.notUseful])).toEqual([[id, undefined]])
  })

  test('the order: what he can see, his marks first of the results, then documents to read', async () => {
    const local = await ship({ plan: 'app/five', look: 'http://127.0.0.1:7733/wiki', at: ago(0.05) })
    await building('app/five')
    const doc = await document({ plan: 'app/three', at: ago(0.1) })
    await planned('app/two', 'What he asks for is found in seconds.')
    await ship({ plan: 'app/two', picture: false, measured: ['met', 'met'], at: ago(3) })
    const answered = await document({ at: ago(20), answered: { at: ago(2), comments: 5 } })
    const result = await ship({ plan: 'app/four', at: ago(5), marks: ['applied'] })
    await building('app/four')
    const model = await look()
    expect(ids(model)).toEqual([result, 'app/two', local, answered, doc])
    expect(model.entries.map((e) => [e.kind, e.line])).toEqual([
      ['result', ''],
      ['plan', 'What he asks for is found in seconds.'],
      ['result', ''],
      ['answer', 'Second version, 5 comments answered'],
      ['document', 'First sentence of Plan: thing 3.'],
    ])
    expect(model.minutes).toBe(6)
    expect(model.entries[0]).toMatchObject({ picture: '/v1/issues/6/picture', address: '/issues/6', minutes: null })
    expect(model.entries[4]).toMatchObject({ address: `/artifacts/${doc}`, picture: null, minutes: 3 })
  })

  test('a dependency update stands behind an upkeep fix, by its title or by the finder that filed it', async () => {
    const list = await ship({ title: 'Bump basalt-ui, basalt-config', at: ago(0.01) })
    const refresh = await ship({ title: 'Upgrade the Tauri set', at: ago(0.02) })
    await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at)
      VALUES (${refresh}, 'hygiene', 'app', 'hygiene', 'deps', ${ago(1)})`
    const fix = await ship({ title: 'Alarm no longer fires twice', plan: 'app/sweep', at: ago(1) })
    const feature = await ship({ title: 'Mail can be snoozed', at: ago(3) })
    expect(ids(await look())).toEqual([feature, fix, list, refresh])
  })

  test('eleven equal bumps are one entry with eleven members, behind everything else', async () => {
    const bumps: string[] = []
    for (let i = 0; i < 11; i++) {
      await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
        VALUES (${`p${i}`}, ${`/src/p${i}`}, 'file', '{}'::jsonb)`
      bumps.push(
        await ship({
          repo: `p${i}`,
          title: 'Bump basalt-ui to 3.69.0 (three point six nine)',
          at: ago(0.01 * i + 0.01),
        }),
      )
    }
    const other = await ship({ title: 'basalt-ui 3.68.0', at: ago(0.001) })
    const seen: string[] = []
    for (let i = 0; i < 4; i++) seen.push(await ship({ at: ago(1 + i) }))
    const doc = await document({ at: ago(2), answered: { at: ago(1), comments: 1 } })
    const model = await look()
    expect(ids(model)).toEqual([...seen, doc])
    const all = await look('?all=true')
    const fold = all.entries.find((entry) => entry.members)
    expect(fold).toMatchObject({ id: bumps[0], title: 'basalt-ui 3.69.0 in 11 products', line: '', product: null })
    expect(fold?.members?.map((member) => member.issue).toSorted() as string[]).toEqual(bumps.toSorted())
    expect(all.entries).toHaveLength(7)
    expect(ids(all)).toContain(other)
    expect(all.entries.filter((entry) => entry.line === entry.title)).toEqual([])

    expect((await looked(bumps[0] ?? '')).status).toBe(200)
    expect((await look('?all=true')).entries.filter((entry) => entry.members)).toEqual([])
  })

  test('equal bumps of one plan count as that plan’s one entry', async () => {
    for (const title of ['basalt-ui 3.69.0', 'basalt-ui 3.69.0', 'react 19.1.0', 'react 19.1.0'])
      await ship({ plan: 'app/kit', title })
    await building('app/kit')
    expect((await look()).entries).toHaveLength(1)
  })

  test('the line is the ship’s result, never the title again', async () => {
    await ship({ title: 'Search', result: 'The list is searched as you type.' })
    await ship({ title: 'Same words', result: 'Same words', at: ago(2) })
    expect((await look()).entries.map((entry) => entry.line)).toEqual(['The list is searched as you type.', ''])
  })

  test('a night of four results, two sweep plans and three answered documents: results first, no sweep', async () => {
    const results: string[] = []
    for (let i = 0; i < 4; i++) results.push(await ship({ at: ago(0.1 * (i + 1)) }))
    await ship({ plan: 'app/sweep', look: null, at: ago(0.01) })
    await ship({ plan: 'app/sweep-ci', look: null, measured: ['met'], at: ago(0.02) })
    const documents: string[] = []
    for (let i = 0; i < 3; i++)
      documents.push(await document({ at: ago(20), answered: { at: ago(0.3 + i / 10), comments: 2 } }))
    const model = await look()
    expect(ids(model).slice(0, 4)).toEqual(results)
    expect(model.entries[4]?.id).toBe(documents[0])
    expect((await look('?all=true')).entries.map((entry) => entry.id)).not.toContain('app/sweep-ci')
    expect((await look('?all=true')).entries.map((entry) => entry.kind)).not.toContain('plan')
  })

  test('a finished plan needs a figure or a picture, and an answer is news for three days', async () => {
    await ship({ plan: 'app/bare', picture: false })
    await ship({ plan: 'app/upkeep', picture: false, measured: ['met'] })
    await document({ plan: 'app/old', at: ago(5), answered: { at: ago(3.5), comments: 1 } })
    expect(ids(await look())).toEqual([])
  })

  test('what he opened stands under seen, though it would no longer be listed as new', async () => {
    const doc = await document({ at: ago(20), answered: { at: ago(4), comments: 1 }, opened: ago(2) })
    await ship({ plan: 'app/bare', picture: false, at: ago(3) })
    await looked('app/bare')
    expect(ids(await look('?seen=true'))).toEqual(['app/bare', doc])
  })

  test('a card says the sentence of the ship, and nothing where it said none', async () => {
    const said = await ship({ title: 'Model selector', result: 'A chat shows its model.', at: ago(0.1) })
    const silent = await ship({ title: 'Older change', at: ago(1) })
    const lines = new Map((await look()).entries.map((entry) => [entry.id, entry.line]))
    expect([lines.get(said), lines.get(silent)]).toEqual(['A chat shows its model.', ''])
  })

  test('a code page is nothing to try, and a fix of a sweep is named by what it says', async () => {
    const code = await ship({ plan: 'app/one', look: 'https://github.com/someone/app/compare/main...x', at: ago(0.1) })
    await planned('app/sweep', 'The app stays in order.')
    const fix = await ship({ plan: 'app/sweep', title: 'The list scrolls on a phone', at: ago(1) })
    await building('app/sweep')
    await building('app/one')
    const entries = (await look()).entries
    // upkeep stands behind a result that is none
    expect(entries.map((entry) => entry.id)).toEqual([code, fix])
    expect(entries[1]?.title).toBe('The list scrolls on a phone')
    for (const page of ['https://github.com/someone/app/pull/328', 'https://github.com/someone/app/commit/bbfe87b']) {
      await db.sql`UPDATE factory.issue_events SET payload = jsonb_set(payload, '{look}', to_jsonb(${page}::text))
        WHERE issue_id = ${code} AND kind = 'shipped'`
      expect(ids(await look())).toEqual([code, fix])
    }
  })

  test('a marked ship with nothing to try says what became of the marks', async () => {
    await ship({ picture: false, marks: ['applied', 'applied'] })
    expect((await look()).entries).toMatchObject([{ kind: 'answer', line: 'Both your marks are fixed' }])
  })

  test('a new version that answers his comments says so', async () => {
    const id = await document({ at: ago(20), answered: { at: ago(1), comments: 5 } })
    expect((await look()).entries).toMatchObject([{ id, kind: 'answer', line: 'Second version, 5 comments answered' }])
  })

  test('one a plan: the highest rank, then the newest; plan pages before pictures before studies', async () => {
    await building('app/one')
    await ship({ plan: 'app/one', at: ago(1) })
    const newer = await ship({ plan: 'app/one', at: ago(0.5) })
    await ship({ plan: 'app/one', at: ago(2) })
    expect(ids(await look())).toEqual([newer])
    await document({ plan: 'app/two', title: 'Study of it', at: ago(0.1) })
    await document({ plan: 'app/two', title: 'Screenshots of it', at: ago(0.2) })
    const plan = await document({ plan: 'app/two', title: 'Plan: it', at: ago(0.3) })
    expect(ids(await look())).toEqual([newer, plan])
  })

  test('a lead’s evidence, a measurement and a page of a collection never count', async () => {
    await building('app/one')
    const issue = await ship({ plan: 'app/one', picture: false })
    await document({ plan: 'app/one', issue, title: 'What I checked' })
    const lead = await document({ plan: 'app/two', collection: { id: 'collection_1', lead: true } })
    await document({ plan: 'app/three', collection: { id: 'collection_1', lead: false } })
    expect(ids(await look())).toEqual([lead])
  })

  test('opened leaves, and an older one of its plan does not come back; it stands under seen', async () => {
    await building('app/one')
    const older = await ship({ plan: 'app/one', at: ago(2) })
    const newer = await ship({ plan: 'app/one', at: ago(1) })
    const doc = await document({ plan: 'app/two', opened: ago(0.5) })
    expect((await looked(newer)).status).toBe(200)
    expect(ids(await look())).toEqual([])
    expect(ids(await look('?seen=true'))).toEqual([newer, doc])
    expect(ids(await look(`?at=${ago(0.6).toISOString()}`))).toEqual([newer, doc])
    expect(older).toBeTruthy()
  })

  test('a list as it stood leaves out a version and an answer made after it', async () => {
    const doc = await document({ plan: 'app/one', at: ago(2), answered: { at: ago(0.5), comments: 1 } })
    const kindAt = async (query: string) => (await look(query)).entries.map((entry) => [entry.id, entry.kind])
    expect(await kindAt('')).toEqual([[doc, 'answer']])
    expect(await kindAt(`?at=${ago(1).toISOString()}`)).toEqual([[doc, 'document']])
  })

  test('a list as it stood leaves out a mark answered after it', async () => {
    const id = await ship({ at: ago(2), marks: ['applied'], look: null })
    await db.sql`UPDATE factory.marks SET answered_at = ${ago(0.5)} WHERE issue_id = ${id}`
    const kindAt = async (query: string) => (await look(query)).entries.map((entry) => entry.kind)
    expect(await kindAt('')).toEqual(['answer'])
    expect(await kindAt(`?at=${ago(1).toISOString()}`)).toEqual(['result'])
  })

  test('a document he opens again within ten minutes of the last time still leaves', async () => {
    const doc = await document({
      plan: 'app/one',
      at: ago(20),
      answered: { at: ago(0.1), comments: 1 },
      opened: ago(0.2),
    })
    expect(ids(await look())).toEqual([doc])
    expect((await looked(doc)).status).toBe(200)
    expect(ids(await look())).toEqual([])
  })

  test('a finished plan that he opened is gone, and a newer ship of its plan stands again', async () => {
    await ship({ plan: 'app/one', picture: false, measured: ['met'], at: ago(2) })
    expect(ids(await look())).toEqual(['app/one'])
    await looked('app/one')
    expect(ids(await look())).toEqual([])
    expect((await looked('nothing')).status).toBe(422)
  })

  test('eight days old is gone; after an absence what came out then shows', async () => {
    const id = await ship({ at: ago(8) })
    expect(ids(await look())).toEqual([])
    expect(ids(await look(`?since=${ago(10).toISOString()}`))).toEqual([id])
  })

  test('a result nobody but agents sees is not listed, and a picture that is gone leaves the row', async () => {
    await ship({ seenBy: 'agents' })
    const id = await ship({})
    await rm(join(pictureDir, pictureName(Number(id.slice('issue_'.length)))))
    expect((await look()).entries).toMatchObject([{ id, picture: null }])
  })

  test('700 ships of a day give five and how many more; all lists them newest first', async () => {
    const { sql } = db
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, title, version, closed_at)
      SELECT 'issue_' || n, 'app', 'closed', 'done', 'change ' || n, 2, ${NOW}::timestamptz - make_interval(mins => n)
      FROM generate_series(1, 700) n`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      SELECT 'e' || n, 'issue_' || n, 'e' || n, 'shipped',
        '{"picture":"x.png","seenBy":"others","look":"https://example.com/"}'::jsonb, 'owner',
        ${NOW}::timestamptz - make_interval(mins => n), 'applied', 2, 'watching'
      FROM generate_series(1, 700) n`
    const model = await look()
    expect(ids(model)).toEqual(['issue_1', 'issue_2', 'issue_3', 'issue_4', 'issue_5'])
    expect(model.more).toBe(695)
    expect((await look('?all=true')).entries).toHaveLength(700)
  })

  test('the read token gets a work repo’s entries without words; it cannot mark them', async () => {
    await ship({ repo: 'secret', title: 'work words' })
    await document({ plan: 'secret/quiet-plan', repo: 'secret', title: 'Plan: work words' })
    await ship({ repo: 'secret', plan: 'secret/finished-plan', picture: false, measured: ['met'] })
    const model = await look('', READ)
    expect(JSON.stringify(model)).not.toContain('work words')
    expect(JSON.stringify(model)).not.toContain('secret')
    for (const word of ['quiet-plan', 'finished-plan']) expect(JSON.stringify(model)).not.toContain(word)
    expect(model.entries).toHaveLength(3)
    expect(JSON.stringify(await look())).toContain('work words')
    const response = await call('/v1/looked', READ, { method: 'POST', body: JSON.stringify({ subject: 'issue_1' }) })
    expect(response.status).toBe(403)
  })
})
