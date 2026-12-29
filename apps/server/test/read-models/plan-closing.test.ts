import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PlanRoadmapModel } from '@software-factory/contract'
import type { TestCluster } from '@software-factory/tests/pg'
import { filePictures } from '../../src/adapters/blobs/pictures.ts'
import { createApp } from '../../src/api/app.ts'
import { startMigratedCluster } from '../support/migrated-cluster.ts'

const pictureDir = mkdtempSync(join(tmpdir(), 'factory-closing-'))
const pictures = filePictures(pictureDir)
const NOW = new Date('2026-12-09T12:00:00Z')
const TOKEN = 'owner-token-0123456789'

/** One row of a finished plan: the Issue it was filed as, how that closed and what its closing event says. */
interface Row {
  key: string
  measures?: string
  outcome?: 'done' | 'dropped' | 'cancelled'
  payload?: Record<string, unknown>
}

const figure = (name: string, verdict: 'met' | 'missed' | 'unclear') => ({
  figure: name,
  before: '4 h',
  target: '1 h',
  now: '2 h',
  verdict,
})

describe('the closing card of a finished plan', () => {
  let db: TestCluster
  let app: ReturnType<typeof createApp>
  let next = 0

  const seedIssue = async (
    repo: string,
    plan: string,
    title: string,
    close?: { outcome: string; payload?: Record<string, unknown> },
  ): Promise<string> => {
    const { sql } = db
    const id = `issue_${++next}`
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, plan, version)
      VALUES (${id}, ${repo}, ${close ? 'closed' : 'working'}, ${close?.outcome ?? null}, ${plan}, 2)`
    const events = [
      { version: 1, kind: 'filed', to: 'settling', payload: { title } as Record<string, unknown> },
      ...(close
        ? [
            {
              version: 2,
              kind: close.outcome === 'cancelled' ? 'cancelled' : 'closed',
              to: 'closed',
              payload: close.payload ?? { reason: 'no longer needed' },
            },
          ]
        : []),
    ]
    for (const { version, kind, to, payload } of events)
      await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
        VALUES (${`${id}_${version}`}, ${id}, ${`${id}_${version}`}, ${kind}, ${JSON.stringify(payload)}::text::jsonb,
          'owner', ${NOW}, 'applied', ${version}, ${to})`
    return id
  }

  const seedPlan = async (project: string, name: string, rows: readonly Row[]): Promise<void> => {
    const { sql } = db
    const plan = `${project}/${name}`
    await sql`INSERT INTO factory.plans (id, project, plan, product, title, outcome, blob, commit, synced_at)
      VALUES (${plan}, ${project}, ${name}, ${project}, ${name}, ${`${name} works`}, 'b', 'c', ${NOW})`
    for (const row of rows) {
      const issue = await seedIssue(project, plan, `title of ${row.key}`, {
        outcome: row.outcome ?? 'done',
        ...(row.payload ? { payload: row.payload } : {}),
      })
      const head = {
        title: `title of ${row.key}`,
        issue: Number(issue.slice('issue_'.length)),
        ...(row.measures ? { measures: row.measures } : {}),
      }
      await sql`INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, facts, synced_at)
        VALUES (${project}, ${row.key}, ${name}, ${`docs/plan/${name}/done/${row.key}.yaml`}, false, 'b', 'c',
          ${JSON.stringify(head)}::text::jsonb, '{}'::jsonb, ${NOW})`
    }
  }

  const read = async (): Promise<PlanRoadmapModel['recent']> => {
    const response = await app.handle(
      new Request('http://localhost/v1/plan-roadmap', { headers: { authorization: `Bearer ${TOKEN}` } }),
    )
    expect(response.status).toBe(200)
    return PlanRoadmapModel.parse(await response.json()).recent
  }
  const cardOf = async (plan: string) => (await read()).find((one) => one.plan === plan)?.card

  beforeAll(async () => {
    db = await startMigratedCluster()
    const { sql } = db
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('app', '/src/app', 'file', '{}'::jsonb)`
    await sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('secret', '/src/secret', 'file', '{"work": true}'::jsonb)`
    app = createApp({
      tokens: { owner: TOKEN, read: 'read-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      readModels: { sql, now: () => NOW, keptPicture: (name) => pictures.has(name) },
    })
  }, 120_000)

  afterAll(async () => {
    await db?.stop()
    await rm(pictureDir, { recursive: true, force: true })
  })

  test('a cancelled build row gives missed, with its title and reason', async () => {
    await seedPlan('app', 'cancelled', [
      { key: 'ca-one-build' },
      { key: 'ca-one-apply', outcome: 'cancelled' },
      { key: 'ca-one-other', outcome: 'cancelled', payload: { reason: 'done by hand', shippedElsewhere: true } },
    ])
    expect(await cardOf('app/cancelled')).toEqual({
      verdict: 'missed',
      figures: [],
      notReached: [
        {
          title: 'Title of ca-one-apply',
          short: 'Title of ca-one-apply',
          why: 'cancelled',
          reason: 'no longer needed',
        },
      ],
      elsewhere: [],
      left: [],
      pictures: [],
    })
  })

  test('three figures with one missed give missed', async () => {
    const measured = [figure('lead time', 'met'), figure('cost', 'missed'), figure('share', 'unclear')]
    await seedPlan('app', 'figures', [
      { key: 'fi-one-build' },
      { key: 'fi-one-read', measures: 'lead time', payload: { reason: 'read', measured } },
    ])
    expect(await cardOf('app/figures')).toMatchObject({ verdict: 'missed', figures: measured, notReached: [] })
  })

  test('a measurement row without figures is not measured and the plan unclear; met needs every figure met', async () => {
    await seedPlan('app', 'silent', [{ key: 'si-one-read', measures: 'lead time' }])
    expect(await cardOf('app/silent')).toMatchObject({
      verdict: 'unclear',
      notReached: [{ title: 'Title of si-one-read', short: 'Title of si-one-read', why: 'not_measured', reason: null }],
    })
    await seedPlan('app', 'met', [
      { key: 'me-one-read', measures: 'cost', payload: { reason: 'read', measured: [figure('cost', 'met')] } },
    ])
    expect((await cardOf('app/met'))?.verdict).toBe('met')
  })

  test('a plan with no measurement row reads not measured; open Issues, Errands and Decisions are its parts', async () => {
    const { sql } = db
    await seedPlan('app', 'plain', [{ key: 'pl-one-build' }])
    const joined = await seedIssue('app', 'app/plain', 'a follow-up that joined')
    await sql`INSERT INTO factory.errands (id, key, issue_id, attempt, summary, raised_at, reached_owner_at)
      VALUES ('errand_1', 'e1', ${joined}, 1, 'Press the button', ${NOW}, ${NOW}),
        ('errand_2', 'e2', ${joined}, 1, 'Still in the screen', ${NOW}, NULL)`
    await sql`INSERT INTO factory.decisions (id, key, issue_id, repo, attempt, question, recommendation, checked, options, no_answer, asked_at)
      VALUES ('decision_1', 'd1', ${joined}, 'app', 1, 'Keep it?', 'yes', 'looked', '[]'::jsonb, '{}'::jsonb, ${NOW})`
    const plan = (await read()).find((one) => one.plan === 'app/plain')
    expect(plan?.outcome).toBe('plain works')
    expect(plan?.card).toEqual({
      verdict: 'not_measured',
      figures: [],
      notReached: [],
      elsewhere: [{ issue: joined, title: 'A follow-up that joined', short: 'A follow-up that joined' }],
      left: [
        { kind: 'errand', issue: joined, text: 'Press the button' },
        { kind: 'decision', issue: joined, text: 'Keep it?' },
      ],
      pictures: [],
    })
  })

  test('a row and a joined Issue of a work repo are on no part of another plan’s card', async () => {
    await seedPlan('app', 'mixed', [{ key: 'mx-one-build' }, { key: 'mx-one-work', outcome: 'cancelled' }])
    await db.sql`UPDATE factory.issues SET repo = 'secret' WHERE plan = 'app/mixed' AND outcome = 'cancelled'`
    await seedIssue('/src/secret', 'app/mixed', 'work words')
    expect(await cardOf('app/mixed')).toEqual({
      verdict: 'not_measured',
      figures: [],
      notReached: [],
      elsewhere: [],
      left: [],
      pictures: [],
    })
  })

  test('a group over has one card: a plan that left recent still gives its verdict, and only those to look at are named', async () => {
    const { sql } = db
    await seedPlan('app', 'group-old', [{ key: 'go-one-apply', outcome: 'cancelled' }])
    await seedPlan('app', 'group-new', [{ key: 'gn-one-build' }])
    await sql`UPDATE factory.issue_events SET at = ${new Date(NOW.getTime() - 20 * 86_400_000)}
      WHERE issue_id IN (SELECT id FROM factory.issues WHERE plan = 'app/group-old')`
    await sql`INSERT INTO factory.initiatives (id, project, slug, name, outcome, "window", plans, blob, commit, synced_at)
      VALUES ('app/both', 'app', 'both', 'Both', 'Both built', NULL, ARRAY['app/group-old', 'app/group-new'], 'b', 'c', ${NOW})`
    const response = await app.handle(
      new Request('http://localhost/v1/plan-roadmap', { headers: { authorization: `Bearer ${TOKEN}` } }),
    )
    const model = PlanRoadmapModel.parse(await response.json())
    expect(model.recent.map((one) => one.plan)).not.toContain('app/group-old')
    expect(model.recent.find((one) => one.plan === 'app/group-new')?.initiative).toBe('app/both')
    expect(model.initiatives).toMatchObject([
      {
        now: { state: 'over' },
        overAt: NOW.toISOString(),
        over: 2,
        built: 1,
        total: 1,
        card: { verdict: 'missed', rest: 1, plans: [{ plan: 'app/group-old', card: { verdict: 'missed' } }] },
      },
    ])
    await sql`DELETE FROM factory.initiatives`
  })

  test('a row built in a work repo counts in no group', async () => {
    const { sql } = db
    await seedPlan('app', 'group-mixed', [{ key: 'gm-one-build' }, { key: 'gm-one-work' }])
    await sql`UPDATE factory.issues SET repo = 'secret' WHERE id = (
      SELECT max(id) FROM factory.issues WHERE plan = 'app/group-mixed')`
    await sql`INSERT INTO factory.initiatives (id, project, slug, name, outcome, "window", plans, blob, commit, synced_at)
      VALUES ('app/mixed-group', 'app', 'mixed-group', 'Mixed', 'Built', NULL, ARRAY['app/group-mixed', 'app/unwritten'], 'b', 'c', ${NOW})`
    const response = await app.handle(
      new Request('http://localhost/v1/plan-roadmap', { headers: { authorization: `Bearer ${TOKEN}` } }),
    )
    const model = PlanRoadmapModel.parse(await response.json())
    expect(model.initiatives[0]?.plans[0]).toMatchObject({ built: 1, total: 1 })
    // a plan all of whose rows are in the work repo is over with no step, not a plan nobody wrote
    await sql`UPDATE factory.issues SET repo = 'secret' WHERE plan = 'app/group-mixed'`
    const hidden = await app.handle(
      new Request('http://localhost/v1/plan-roadmap', { headers: { authorization: `Bearer ${TOKEN}` } }),
    )
    expect(PlanRoadmapModel.parse(await hidden.json()).initiatives[0]?.plans[0]).toMatchObject({
      state: 'over',
      built: 0,
      total: 0,
    })
    await sql`DELETE FROM factory.initiatives`
  })

  test('a work repo’s plan has no card', async () => {
    await seedPlan('secret', 'hidden', [{ key: 'hd-one-x' }])
    expect(JSON.stringify(await read())).not.toMatch(/secret|hidden|hd-one/)
  })

  test('a finished plan shows at most three kept pictures, the newest ship first', async () => {
    const { sql } = db
    const keys = ['pi-old', 'pi-one', 'pi-two', 'pi-gone', 'pi-none', 'pi-new', 'pi-again']
    await seedPlan(
      'app',
      'pictures',
      keys.map((key) => ({ key })),
    )
    const issues: { id: string }[] = await sql`SELECT id FROM factory.issues WHERE plan = 'app/pictures'
      ORDER BY substring(id from 7)::int`
    const ship = async (at: number, minute: number, picture?: string) => {
      const id = issues[at]?.id ?? ''
      const payload = { live: 'the mini', tried: 'live', look: 'https://example.com/', ...(picture ? { picture } : {}) }
      await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
        VALUES (${`${id}_s${minute}`}, ${id}, ${`${id}_s${minute}`}, 'shipped', ${JSON.stringify(payload)}::text::jsonb,
          'owner', ${new Date(NOW.getTime() + minute * 60_000)}, 'applied', ${10 + minute}, 'working')`
    }
    const name = (n: number) => `${String(n).repeat(64)}.png`
    for (const n of [1, 2, 3, 6]) await pictures.put({ name: name(n), bytes: new Uint8Array([n]) })
    await ship(0, 1, name(1))
    await ship(1, 2, name(2))
    await ship(2, 3, name(3))
    await ship(3, 4, name(4))
    await ship(4, 5)
    await ship(5, 6, name(6))
    // the last accepted ship speaks: its predecessor's picture does not stand in for it
    await ship(6, 7, name(1))
    await ship(6, 8)

    const card = await cardOf('app/pictures')
    expect(card?.pictures).toEqual(
      [5, 2, 1].map((at) => ({
        issue: issues[at]?.id ?? '',
        title: `Title of ${keys[at]}`,
        short: `Title of ${keys[at]}`,
        look: 'https://example.com/',
        live: 'the mini',
        tried: 'live',
      })),
    )
  })
})
