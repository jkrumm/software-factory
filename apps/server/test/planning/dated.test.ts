import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  DATED_DEFER_CUT_NOTICE,
  DATED_WORK_NOTICE,
  type DeferBody,
  LeadVerbAnswer,
  NewIssueBody,
} from '@software-factory/contract'
import { createApp } from '../../src/api/app.ts'
import type { LeadRoutes } from '../../src/api/leads.ts'
import { admissionPass, capacityFacts } from '../../src/app/capacity-admit.ts'
import { fileNewIssue, type NewIssueDeps } from '../../src/app/issue-new.ts'
import { deferIssue } from '../../src/app/leads-verbs.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { flowFigures } from '../../src/read/kpis-flow.ts'
import { planningLoopReads } from '../../src/read/planning-loop-reads.ts'
import { createReader } from '../../src/read/reader.ts'
import { account, startWorld, value, type World } from './support.ts'

/** Dated work (`issue new --not-before`) and a lead's own timer (`issue defer --until`), through the real passes and Postgres. */
let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})
beforeEach(async () => {
  await world.reset()
  world.source.add('solo', {
    project: { state: 'text', sha: 'sha-solo', value: { apiVersion: 'factory/v2', name: 'solo', leads: 3, lanes: {} } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a'), account('b')]
})

const HOUR = 3_600_000
const ahead = (hours: number) => new Date(world.clock.now().getTime() + hours * HOUR)
const passed = async (hours: number) => {
  world.clock.set(ahead(hours))
  await world.calm()
}

async function fileDated(notBefore: string, kind: 'request' | 'alert' = 'request'): Promise<IssueId> {
  const deps = {
    ...world.deps,
    locate: async () => ok('/src/solo'),
    blobs: undefined,
    consoleUrl: 'http://console.test',
  } as unknown as NewIssueDeps
  const filed = value(
    await fileNewIssue(deps, {
      repo: 'solo',
      title: 'count it next week',
      notBefore,
      source: kind,
      after: [],
      alone: true,
      actor: 'owner',
    }),
  )
  await world.send(filed.issue.id, 'settled', 'settled', {})
  return filed.issue.id
}

const TOKENS = {
  owner: 'owner-token-0123456789',
  orchestrator: 'orchestrator-token-0123456789',
  read: 'read-token-0123456789',
}

function api() {
  const read = createReader({
    sql: world.db.sql,
    clock: world.clock,
    deriveSession,
    doorLines: async () => [],
    loops: () => [],
    blockedStreak: 3,
    mainCheckouts: () => [],
    macbookProbe: false,
    maxRunTries: 2,
    streamPollMs: 20,
    uptime: () => null,
  })
  const leads = {
    defer: (issue: IssueId, body: DeferBody) => deferIssue(world.deps, issue, body),
  } as unknown as LeadRoutes
  const app = createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    leads,
    read,
    log: () => {},
  })
  return (path: string, body?: object) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${TOKENS.owner}`, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )
}

describe('an Issue filed with a date', () => {
  test('is not admitted while places are free, queued for the reason date, and is admitted once the time has come', async () => {
    const issue = await fileDated(ahead(24).toISOString())

    const early = value(await admissionPass(world.deps))
    expect(early.admitted).toEqual([])
    expect(early.queue).toHaveLength(1)
    expect(early.queue[0]).toMatchObject({
      issue,
      reason: {
        kind: 'date',
        message: `Starts Sun 8 Nov, 12:00, the date set for it`,
        opensAt: ahead(24),
      },
    })

    await passed(25)
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('is no Issue the queue count holds', async () => {
    await fileDated(ahead(48).toISOString())
    expect(value(await capacityFacts(world.deps)).queued).toBe(0)
    await world.queued({ repo: 'solo' })
    expect(value(await capacityFacts(world.deps)).queued).toBe(1)
  })

  test('its hours before the date count as no hour with room in the flow figures', async () => {
    const start = world.clock.now()
    await fileDated(ahead(48).toISOString())
    value(await admissionPass(world.deps)) // records the wait of the reason `date`
    for (let hour = 1; hour < 72; hour++) {
      const at = new Date(start.getTime() + hour * HOUR + 60_000)
      await world.db.sql`
        INSERT INTO factory.capacity_readings (account, read_at, enabled, auth_ok, five_hour_used, weekly_used)
        VALUES ('a', ${at}, true, true, ${hour < 48 ? 10 : 80}, 20)`
      await world.db.sql`
        INSERT INTO factory.host_samples (at, leads, queued, seats) VALUES (${at}, 0, 1, 4)
        ON CONFLICT (at) DO NOTHING`
    }
    const to = ahead(72)
    // the account had room only before the date: no counted hour had room
    expect((await flowFigures(world.db.sql, { from: start, to })).queueBeside).toMatchObject([
      { key: 'idle_capacity', value: 0 },
    ])
  })

  test('takes a plan row date, read as midnight UTC, and refuses what is no date', async () => {
    const issue = await fileDated('2026-11-09')
    expect(value(await admissionPass(world.deps)).queue[0]).toMatchObject({
      issue,
      reason: { message: `Starts Mon 9 Nov, 00:00, the date set for it` },
    })
    const body = { repo: 'solo', title: 'x' }
    expect(NewIssueBody.safeParse({ ...body, notBefore: '2026-11-09T09:00' }).success).toBe(true)
    expect(NewIssueBody.safeParse({ ...body, notBefore: 'next week' }).success).toBe(false)
  })

  test('a dated incident stops no line, and no inferred edge names a dated Issue', async () => {
    const dated = await fileDated(ahead(48).toISOString(), 'alert')
    const other = await world.queued({ repo: 'solo' })
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([other])
    const candidates = await world.db.sql.begin(async (tx) =>
      (await planningLoopReads(tx).openIssues('solo', other, 40, world.clock.now())).map((c) => c.id),
    )
    expect(candidates).not.toContain(dated)
  })
})

describe("a lead's own timer", () => {
  async function working(): Promise<IssueId> {
    const issue = await world.queued({ repo: 'solo' })
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([issue])
    return issue
  }
  const untilOf = async (issue: IssueId) =>
    (
      await world.db.sql`
        SELECT wait->>'until' AS until FROM factory.issue_events
        WHERE issue_id = ${issue} AND result = 'applied' ORDER BY version DESC LIMIT 1`
    )[0]?.until as string

  test('25 hours ahead is applied as 24 hours, and the answer holds the plan-row sentence', async () => {
    const issue = await working()
    const answer = await api()(`/v1/issues/${issue}/defer`, { attempt: 1, until: ahead(25).toISOString() })
    expect(answer.status).toBe(200)
    const body = LeadVerbAnswer.parse(await answer.json())
    expect(body).toMatchObject({ result: 'applied', notice: DATED_WORK_NOTICE })
    expect(body.notice).toContain('commit a plan row with not_before as docs/plan/<plan>/<key>.yaml')
    expect(await untilOf(issue)).toBe(ahead(24).toISOString())
  })

  test('the same time over a day asked again later changes nothing', async () => {
    const issue = await working()
    const call = api()
    const body = { attempt: 1, until: ahead(48).toISOString() }
    await call(`/v1/issues/${issue}/defer`, body)
    const first = await untilOf(issue)
    await passed(1)
    const again = LeadVerbAnswer.parse(await (await call(`/v1/issues/${issue}/defer`, body)).json())
    expect(again.result).toBe('ignored')
    expect(await untilOf(issue)).toBe(first)
  })

  test('a time that was cut, asked again once it is within a day, is applied as asked', async () => {
    const issue = await working()
    const call = api()
    const body = { attempt: 1, until: ahead(25).toISOString() }
    await call(`/v1/issues/${issue}/defer`, body)
    await passed(2)
    const again = LeadVerbAnswer.parse(await (await call(`/v1/issues/${issue}/defer`, body)).json())
    expect(again.result).toBe('applied')
    expect(await untilOf(issue)).toBe(body.until)
  })

  test('23 hours ahead with a reason is applied as given, and issue show prints the reason', async () => {
    const issue = await working()
    const call = api()
    const until = ahead(23).toISOString()
    const answer = await call(`/v1/issues/${issue}/defer`, {
      attempt: 1,
      until,
      reason: 'the nightly run has to finish first',
    })
    const body = LeadVerbAnswer.parse(await answer.json())
    expect(body.result).toBe('applied')
    expect(body.notice).toBeUndefined()
    expect(await untilOf(issue)).toBe(until)

    const shown = (await (await call(`/v1/issues/${issue}`)).json()) as {
      summary: string
      timeline: { text: string }[]
    }
    expect(shown.summary).toBe('At work (waits for a date): the nightly run has to finish first.')
    expect(shown.timeline.map((line) => line.text)).toContain('Deferred: The nightly run has to finish first')
  })

  test('a dated wait of six days is applied as asked, with no notice', async () => {
    const issue = await working()
    const until = ahead(6 * 24).toISOString()
    const answer = await api()(`/v1/issues/${issue}/defer`, {
      attempt: 1,
      until,
      reason: 'effect 4.2.0 leaves the release cooldown',
      dated: true,
    })
    expect(answer.status).toBe(200)
    const body = LeadVerbAnswer.parse(await answer.json())
    expect(body.result).toBe('applied')
    expect(body.notice).toBeUndefined()
    expect(await untilOf(issue)).toBe(until)
  })

  test('a dated wait past 30 days is applied as 30 days, and the answer says so', async () => {
    const issue = await working()
    const answer = await api()(`/v1/issues/${issue}/defer`, {
      attempt: 1,
      until: ahead(40 * 24).toISOString(),
      reason: 'a window opens',
      dated: true,
    })
    const body = LeadVerbAnswer.parse(await answer.json())
    expect(body).toMatchObject({ result: 'applied', notice: DATED_DEFER_CUT_NOTICE })
    expect(await untilOf(issue)).toBe(ahead(30 * 24).toISOString())
  })

  test('a dated retry of a date the plain defer cut is applied under the dated cap, not ignored', async () => {
    const issue = await working()
    const call = api()
    const asked = ahead(10 * 24).toISOString()
    await call(`/v1/issues/${issue}/defer`, { attempt: 1, until: asked })
    expect(await untilOf(issue)).toBe(ahead(24).toISOString())
    const again = LeadVerbAnswer.parse(
      await (
        await call(`/v1/issues/${issue}/defer`, { attempt: 1, until: asked, reason: 'a release cooldown', dated: true })
      ).json(),
    )
    expect(again.result).toBe('applied')
    expect(await untilOf(issue)).toBe(asked)
  })

  test('a dated retry of a date both caps cut is applied at the dated cap, not ignored', async () => {
    const issue = await working()
    const call = api()
    const asked = ahead(40 * 24).toISOString()
    await call(`/v1/issues/${issue}/defer`, { attempt: 1, until: asked })
    expect(await untilOf(issue)).toBe(ahead(24).toISOString())
    const again = LeadVerbAnswer.parse(
      await (
        await call(`/v1/issues/${issue}/defer`, { attempt: 1, until: asked, reason: 'a window opens', dated: true })
      ).json(),
    )
    expect(again.result).toBe('applied')
    expect(await untilOf(issue)).toBe(ahead(30 * 24).toISOString())
  })

  test('dated without a reason, or without until, is refused', async () => {
    const issue = await working()
    const call = api()
    const noReason = await call(`/v1/issues/${issue}/defer`, {
      attempt: 1,
      until: ahead(48).toISOString(),
      dated: true,
    })
    expect(noReason.status).toBe(422)
    const noUntil = await call(`/v1/issues/${issue}/defer`, {
      attempt: 1,
      after: ['issue_1'],
      reason: 'x',
      dated: true,
    })
    expect(noUntil.status).toBe(422)
  })
})
