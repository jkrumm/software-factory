import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LeftModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { filePictures } from '../../src/adapters/blobs/pictures.ts'
import { createApp } from '../../src/api/app.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const pictureDir = mkdtempSync(join(tmpdir(), 'factory-left-'))
const pictures = filePictures(pictureDir)
const NOW = new Date('2026-12-09T12:00:00Z')
const OWNER = 'owner-token-0123456789'
const READ = 'read-token-0123456789'
const at = (minute: number): Date => new Date(NOW.getTime() - 10_000_000 + minute * 60_000)
const picture = (n: number): string => `${String(n).repeat(64)}.png`

describe('what a plan, an Issue or a chat left', () => {
  let db: TestCluster
  let app: ReturnType<typeof createApp>
  let next = 0
  let version = 1

  const event = async (issue: string, kind: string, payload: object, minute = 0): Promise<void> => {
    const n = ++version
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`e${n}`}, ${issue}, ${`e${n}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb, 'owner', ${at(minute)},
        'applied', ${n}, 'working')`
  }
  const issue = async (repo: string, plan: string | null, title = 'a change'): Promise<string> => {
    const id = `issue_${++next}`
    await db.sql`INSERT INTO factory.issues (id, repo, state, plan, version) VALUES (${id}, ${repo}, 'working', ${plan}, 1)`
    await event(id, 'filed', { title })
    return id
  }
  const pull = async (id: string, pr: number): Promise<void> => {
    await db.sql`INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
      VALUES (${`ci_${id}`}, ${id}, 1, ${`ci_${id}`}, 'ci', ${NOW}, ${JSON.stringify({ status: 'green', pr })}::text::jsonb)`
  }
  const document = async (id: string, input: { issue?: string; plan?: string; words?: number; kind?: string }) => {
    const { sql } = db
    await sql`INSERT INTO factory.artifacts (id, key, issue_id, repo, kind, title, format, author, created_at)
      VALUES (${id}, ${id}, ${input.issue ?? null}, ${input.issue ? null : 'app'}, ${input.kind ?? 'report'}, ${`title of ${id}`},
        'markdown', 'lead', ${NOW})`
    await sql`INSERT INTO factory.artifact_texts (artifact_id, revision, title, body, tsv)
      VALUES (${id}, 1, ${id}, 'words', ''::tsvector)`
    if (input.words) await sql`UPDATE factory.artifact_texts SET words = ${input.words} WHERE artifact_id = ${id}`
    if (input.plan)
      await sql`INSERT INTO factory.artifact_plans (artifact_id, plan, how, at) VALUES (${id}, ${input.plan}, 'stated', ${NOW})`
  }
  const plan = async (project: string, name: string): Promise<string> => {
    const ref = `${project}/${name}`
    await db.sql`INSERT INTO factory.plans (id, project, plan, product, title, outcome, blob, commit, synced_at)
      VALUES (${ref}, ${project}, ${name}, ${project}, ${name}, 'works', 'b', 'c', ${NOW})`
    return ref
  }

  const get = async (query: string, token = OWNER) => {
    const response = await app.handle(
      new Request(`http://localhost/v1/left?${query}`, { headers: { authorization: `Bearer ${token}` } }),
    )
    expect(response.status).toBe(200)
    return LeftModel.parse(await response.json())
  }

  const ten: string[] = []
  let single = ''
  let bare = ''

  beforeAll(async () => {
    db = await startMigratedCluster()
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
    app = createApp({
      tokens: { owner: OWNER, read: READ },
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: {
        sql,
        now: () => NOW,
        keptPicture: (name) => pictures.has(name),
        repoWeb: async (repo) => (repo === '/src/app' ? 'https://github.com/o/app' : null),
      },
    })
    for (const n of [1, 2, 3]) await pictures.put({ name: picture(n), bytes: new Uint8Array([n]) })

    // ten Issues: three pictures, one address twice, one picture whose file is gone, two pull requests
    const big = await plan('app', 'big')
    for (let n = 0; n < 10; n++) ten.push(await issue('app', big, `change ${n}`))
    const ship = (n: number, payload: object) => event(ten[n] ?? '', 'shipped', payload, n)
    await ship(0, { picture: picture(1), look: 'https://app.example.com/a', tried: 'tested' })
    await ship(1, { picture: picture(2), look: 'https://app.example.com/a', tried: 'live' })
    await ship(2, { picture: picture(3), look: 'on the phone' })
    await ship(3, { picture: picture(4) })
    await ship(4, { look: 'https://app.example.com/b' })
    await ship(5, {})
    await pull(ten[5] ?? '', 6)
    await pull(ten[0] ?? '', 1)
    await event(ten[9] ?? '', 'closed', {
      measured: [
        { figure: 'lead time', before: '4 h', target: '1 h', now: '1 h', verdict: 'met' },
        { figure: 'cost', before: '4', target: '1', now: '3', verdict: 'missed' },
      ],
    })
    await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
      VALUES ('app', 'bg-read', 'big', 'docs/plan/big/bg-read.yaml', true, 'b', 'c',
        ${JSON.stringify({ issue: Number((ten[9] ?? '').slice(6)), measures: 'lead time' })}::text::jsonb, '{}'::jsonb, ${NOW})`
    await document('artifact_plan', { plan: big, words: 660, kind: 'concept' })
    await document('artifact_of_issue', { issue: ten[0] ?? '' })

    single = await issue('app', null, 'alone')
    await event(single, 'shipped', { picture: picture(1), live: 'the mini', tried: 'live' })
    await document('artifact_single', { issue: single })
    bare = await issue('app', null, 'nothing')

    // a plan that runs, in a group
    const grouped = await plan('app', 'grouped')
    const running = await issue('app', grouped, 'still open')
    await sql`INSERT INTO factory.decisions (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
      VALUES ('decision_1', 'd1', ${running}, 'app', 1, 'Keep it?', 'yes', 'looked', '[]'::jsonb, '{}'::jsonb, ${NOW})`
    await sql`INSERT INTO factory.initiatives (id, project, slug, name, outcome, "window", plans, blob, commit, synced_at)
      VALUES ('app/both', 'app', 'both', 'Both', 'Both built', NULL, ARRAY['app/grouped'], 'b', 'c', ${NOW})`

    // a row that only names its Issue: it was never filed into the plan
    await plan('app', 'named')
    const adopted = await issue('app', null, 'adopted')
    await event(adopted, 'shipped', { picture: picture(3) })
    await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
      VALUES ('app', 'nm-one', 'named', 'docs/plan/named/nm-one.yaml', true, 'b', 'c',
        ${JSON.stringify({ issue: Number(adopted.slice(6)) })}::text::jsonb, '{}'::jsonb, ${NOW})`

    const work = await plan('secret', 'hidden')
    const hidden = await issue('secret', work, 'work words')
    await event(hidden, 'shipped', { picture: picture(2), look: 'https://work.example.com/' })

    await sql`INSERT INTO factory.threads (thread, made_id, made_at) OVERRIDING SYSTEM VALUE VALUES (7, 'c7', ${NOW})`
    await sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (7, 'app', 'grouped', ${NOW})`
    await document('artifact_chat', {})
    await sql`INSERT INTO factory.thread_acts (thread, act, target, at) VALUES (7, 'artifact.new', 'artifact_chat', ${NOW})`
    await sql`INSERT INTO factory.threads (thread, made_id, made_at, joined_into) OVERRIDING SYSTEM VALUE
      VALUES (8, 'c8', ${NOW}, 7)`
    await document('artifact_joined', {})
    await sql`INSERT INTO factory.thread_acts (thread, act, target, at) VALUES (8, 'artifact.new', 'artifact_joined', ${NOW})`
  }, 120_000)

  afterAll(async () => {
    await db?.stop()
    await rm(pictureDir, { recursive: true, force: true })
  })

  test('a plan of ten Issues: kept pictures newest first, one address once, what shows something first', async () => {
    const left = await get('plan=app/big')
    // the picture of ten[3] is gone
    expect(left.pictures.map((one) => one.issue)).toEqual([ten[2], ten[1], ten[0]] as string[])
    expect(left.pages).toEqual([
      { url: 'https://app.example.com/b', tried: null, issue: ten[4] ?? '' },
      { url: 'https://app.example.com/a', tried: 'live', issue: ten[1] ?? '' },
    ])
    expect(left.pulls).toEqual([
      { number: 1, url: 'https://github.com/o/app/pull/1', issue: ten[0] ?? '' },
      { number: 6, url: 'https://github.com/o/app/pull/6', issue: ten[5] ?? '' },
    ])
    expect(left.documents.map((one) => [one.id, one.minutes])).toEqual([
      ['artifact_plan', 3],
      ['artifact_of_issue', 1],
    ])
    expect(left.plans).toMatchObject([{ plan: 'app/big', name: 'big', figures: { met: 1, missed: 1, unclear: 0 } }])
    expect(left.counts).toEqual({ pictures: 3, pages: 2, documents: 2 })
  })

  test('one Issue: its own ship and documents', async () => {
    const left = await get(`issue=${single.slice(6)}`)
    expect(left.pictures.map((one) => one.issue)).toEqual([single])
    expect(left.documents.map((one) => one.id)).toEqual(['artifact_single'])
    expect(left.plans).toEqual([])
  })

  test('an Issue of a plan names the plan and only its own things', async () => {
    const left = await get(`issue=${ten[0]}`)
    expect(left.plans.map((one) => one.plan)).toEqual(['app/big'])
    expect(left.documents.map((one) => one.id)).toEqual(['artifact_of_issue'])
    expect(left.counts).toEqual({ pictures: 1, pages: 1, documents: 1 })
  })

  test('nothing is empty lists', async () => {
    const empty = {
      pictures: [],
      pages: [],
      documents: [],
      plans: [],
      pulls: [],
      rest: [],
      counts: { pictures: 0, pages: 0, documents: 0 },
    }
    expect(await get(`issue=${bare}`)).toEqual(empty)
    expect(await get('plan=app/none')).toEqual(empty)
  })

  test('a plan of a group that still runs answers with what is there and what is left', async () => {
    const left = await get('plan=app/grouped')
    expect(left.plans[0]?.state).not.toBe('over')
    expect(left.rest.map((one) => one.text)).toEqual(['Keep it?'])
  })

  test('an Issue a row only names is one of the plan', async () => {
    expect((await get('plan=app/named')).counts.pictures).toBe(1)
  })

  test('a chat joins its plans and what its agent wrote', async () => {
    const left = await get('chat=7')
    expect(left.plans.map((one) => one.plan)).toEqual(['app/grouped'])
    // and what the agent of a chat joined into it wrote
    expect(left.documents.map((one) => one.id).sort()).toEqual(['artifact_chat', 'artifact_joined'])
  })

  test('the read token hears nothing of a work project or a chat', async () => {
    expect(JSON.stringify(await get('plan=secret/hidden'))).toContain('work.example.com')
    expect(JSON.stringify(await get('plan=secret/hidden', READ))).not.toMatch(/work|secret|hidden/)
    expect((await get('chat=7', READ)).plans).toEqual([])
  })

  test('one of plan, issue or chat, no more and no less', async () => {
    for (const query of ['', 'plan=app/big&chat=7', 'issue=x']) {
      const response = await app.handle(
        new Request(`http://localhost/v1/left?${query}`, { headers: { authorization: `Bearer ${OWNER}` } }),
      )
      expect(response.status).toBe(422)
    }
  })
})
