// The record half of the plan packet: how the repo's work went in the last days. Every figure comes from the read that
// already answers it (seats, fix-follow, test failures, follow-ups, Decided lines); the handovers are the one query of its own.

import type { SQL } from 'bun'
import * as z from 'zod'
import {
  PLAN_CONTEXT_DAYS,
  PLAN_CONTEXT_DECIDED_DAYS,
  PLAN_CONTEXT_HANDOVERS,
  PLAN_CONTEXT_RED_STEPS,
  PLAN_CONTEXT_SEATS,
  type DecidedModel,
  type FollowUpsModel,
  type PlanContextFixFollow,
  type PlanContextHandover,
  type PlanContextRedStep,
  type PlanContextSeats,
} from '@software-factory/contract'
import { projectOf } from '../kernel/project-of.ts'
import { boundedRead } from './bounded.ts'
import { readDecided } from './decided.ts'
import { followFigures, readFollowShips } from './fix-follow.ts'
import { readFollowUps } from './follow-ups.ts'
import { costOfIssueAttempts, factsOf, type Fact } from './kpis-seats.ts'
import type { Project } from './project-page.ts'
import { per, windowOf } from './stats.ts'
import { readRedSteps } from './test-failures.ts'
import { shortOf } from './short-name.ts'

const TIMEOUT_MS = 5_000
/** The packet answers in under two seconds: slower usage records leave the cost null (the default is 20 s). */
const COST_TIMEOUT_MS = 1_500

/** The record as read, uncut: the packet cuts its lists and clips its words (`planContextOf`). */
export interface PlanContextRecord {
  seats: PlanContextSeats
  /** `total` is every handover of the days, `items` the newest */
  handovers: { total: number; items: PlanContextHandover[] }
  redSteps: PlanContextRedStep[]
  fixFollow: PlanContextFixFollow
  followUps: Pick<FollowUpsModel, 'summary' | 'entries'>
  decided: Pick<DecidedModel, 'total' | 'entries'>
  ideas: Pick<DecidedModel, 'total' | 'entries'>
}

type SeatName = (typeof PLAN_CONTEXT_SEATS)[number]

const seatNameOf = (fact: Fact): SeatName => {
  if (fact.tier === 'opus') return 'opus'
  if (fact.seat === 'light' || fact.role === 'light') return 'light'
  return fact.seat === 'lead' || fact.role === 'lead' ? 'lead' : 'other'
}

/** The seats of the Issues; `dollars` is null when the usage records cannot be read. */
export function seatsOf(facts: readonly Fact[], dollars: ReadonlyMap<string, number> | null): PlanContextSeats {
  const light = facts.filter((fact) => seatNameOf(fact) === 'light')
  const movedUp = light.filter((fact) => fact.moved_up).length
  return {
    days: PLAN_CONTEXT_DAYS,
    issues: facts.length,
    lightShare: per(light.length, facts.length),
    lightMovedUp: movedUp,
    lightMovedUpShare: per(movedUp, light.length),
    seats: PLAN_CONTEXT_SEATS.map((seat) => {
      const mine = facts.filter((fact) => seatNameOf(fact) === seat)
      const total = dollars === null ? null : mine.reduce((sum, fact) => sum + (dollars.get(fact.issue_id) ?? 0), 0)
      const cost = total === null ? null : per(total, mine.length)
      return { seat, issues: mine.length, costPerIssue: cost === null ? null : Math.round(cost * 100) / 100 }
    }),
  }
}

async function readSeatRecord(
  sql: SQL,
  input: { now: Date; project: Project; projects: readonly Project[] },
): Promise<PlanContextSeats> {
  const facts = await factsOf(sql, windowOf(input.now, PLAN_CONTEXT_DAYS), input.now)
  const rows: { id: string; repo: string }[] =
    facts.length === 0
      ? []
      : await sql`SELECT id, repo FROM factory.issues WHERE id IN ${sql(facts.map((fact) => fact.issue_id))}`
  const mine = new Set(
    rows.filter((row) => projectOf(input.projects, row.repo)?.name === input.project.name).map((row) => row.id),
  )
  const own = facts.filter((fact) => mine.has(fact.issue_id))
  return seatsOf(
    own,
    await costOfIssueAttempts(
      sql,
      own.map((fact) => fact.issue_id),
      COST_TIMEOUT_MS,
    ),
  )
}

const Handover = z.object({
  issue_id: z.string(),
  title: z.string().nullable(),
  seat: z.string().nullable(),
  at: z.date(),
  reason: z.string().nullable(),
  total: z.coerce.number().int(),
  name: z.string().nullable(),
})

/** The out-of-depth blocks of the days in the project's repo, newest first, each with the seat of the attempt that blocked. */
async function readHandovers(sql: SQL, now: Date, project: Project): Promise<PlanContextRecord['handovers']> {
  const from = new Date(now.getTime() - PLAN_CONTEXT_DAYS * 86_400_000)
  const found: unknown[] = await boundedRead(
    sql,
    TIMEOUT_MS,
    (tx) => tx`
      SELECT e.issue_id, f.payload->>'title' AS title, i.name, e.at, e.payload->>'detail' AS reason,
        (SELECT coalesce(l.payload->'seat'->>'role', l.payload->'seat'->>'tier') FROM factory.issue_events l
          WHERE l.issue_id = e.issue_id AND l.kind = 'lead_started' AND l.result = 'applied'
            AND l.payload->>'attempt' = e.payload->>'attempt'
          ORDER BY l.version DESC LIMIT 1) AS seat,
        count(*) OVER () AS total
      FROM factory.issue_events e
      JOIN factory.issues i ON i.id = e.issue_id
      JOIN factory.issue_events f ON f.issue_id = e.issue_id AND f.kind = 'filed' AND f.version = 1
      WHERE e.kind = 'stalled' AND e.result = 'applied' AND e.payload->>'depth' = 'true'
        AND e.at >= ${from} AND e.at < ${now}
        AND (i.repo = ${project.name} OR i.repo = ${project.repo} OR left(i.repo, length(${project.repo}::text) + 1) = ${project.repo}::text || '/')
      ORDER BY e.at DESC, e.issue_id DESC LIMIT ${PLAN_CONTEXT_HANDOVERS}`,
  )
  const rows = z.array(Handover).parse(found)
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map((row) => ({
      issue: row.issue_id,
      title: row.title ?? '',
      short: shortOf(row.name, row.title ?? '', project.name),
      seat: row.seat,
      at: row.at.toISOString(),
      reason: row.reason ?? '',
    })),
  }
}

async function readFixRecord(
  sql: SQL,
  input: { now: Date; project: Project; projects: readonly Project[] },
): Promise<PlanContextFixFollow> {
  const ships = await readFollowShips(sql, windowOf(input.now, PLAN_CONTEXT_DAYS))
  const own = ships.filter((ship) => projectOf(input.projects, ship.repo)?.name === input.project.name)
  const { due72h, followed72h, share72h, ships: ranged } = followFigures(own, input.now)
  return { days: PLAN_CONTEXT_DAYS, ships: ranged, due72h, followed72h, share72h }
}

/** One project's record. The caller has already refused a work project to the read token. */
export async function readPlanContextRecord(
  sql: SQL,
  input: {
    now: Date
    project: Project
    projects: readonly Project[]
    redact?: boolean
  },
): Promise<PlanContextRecord> {
  const { now, project, redact } = input
  const lines = (kind: 'decided' | 'idea') =>
    readDecided(sql, { now, repo: project.name, days: PLAN_CONTEXT_DECIDED_DAYS, kind, redact })
  const [seats, handovers, redSteps, fixFollow, followUps, decided, ideas] = await Promise.all([
    readSeatRecord(sql, input),
    readHandovers(sql, now, project),
    readRedSteps(sql, { now, repo: project.name, days: PLAN_CONTEXT_DAYS, limit: PLAN_CONTEXT_RED_STEPS }),
    readFixRecord(sql, input),
    readFollowUps(sql, { now, repo: project.name, days: PLAN_CONTEXT_DAYS, redact }),
    lines('decided'),
    lines('idea'),
  ])
  return {
    seats,
    handovers,
    redSteps,
    fixFollow,
    followUps: followUps ?? { summary: { ships: 0, followUps: 0, per100Ships: null, onPlanRows: 0 }, entries: [] },
    decided: decided ?? { total: 0, entries: [] },
    ideas: ideas ?? { total: 0, entries: [] },
  }
}
