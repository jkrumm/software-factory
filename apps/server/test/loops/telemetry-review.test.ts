import { expect, test } from 'bun:test'
import type { SignalRequest } from '@software-factory/contract'
import {
  telemetryReviewPass,
  type TelemetryReviewDeps,
  type TelemetryReviewPass,
} from '../../src/app/loops/telemetry-review.ts'
import type { LoopFinding, Triaged } from '../../src/domains/intake/model.ts'
import type { FinderIssue } from '../../src/domains/improve/finders.ts'
import type { ClosedFinding, Judged } from '../../src/domains/improve/ledger.ts'
import {
  ASLEEP_AFTER_MS,
  ASLEEP_REASONS,
  type EndedWatch,
  findingKey,
  isAsleep,
  isoWeekOf,
  isoWeekStart,
  noGoOf,
  pathsNamedIn,
  probeShipOf,
  signalText,
  upkeepBoundsOf,
} from '../../src/domains/improve/telemetry-review.ts'
import type { CallRow } from '../../src/domains/planning/calls.ts'
import { WAIT_REASONS, WAITS } from '../../src/domains/work/issue.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { WORKFLOWS, type WorkflowAnswer, type WorkflowRequest } from '../../src/kernel/workflows.ts'
import { fakeAgw } from '../support/agw.ts'

/**
 * The telemetry-review loop with a fake agw port, a fake checkout, an in-memory call ledger and a clock: a product is asked once
 * per ISO week, its findings go through the finder gate and intake as signals, and an answer that is unavailable files nothing.
 */

const HOUR = 3_600_000
const DAY = 24 * HOUR
const MONDAY = new Date('2026-12-07T05:00:00Z') // 2026-W50

type Answer = WorkflowAnswer<'telemetryReview'>
type Finding = Answer['findings'][number]

const finding = (n: number, over: Partial<Finding> = {}): Finding => ({
  type: 'alert',
  title: `Error rows rise on service ${n}`,
  evidence: `q1 returned ${n * 10} rows`,
  query: { tool: 'hyperdx_query', arguments: { service: `svc-${n}` } },
  figure: { name: 'error rows per day', before: 2, after: 90, unit: 'rows/day', window: 'a week' },
  onset: { at: '2026-12-02T08:10:00.000Z', commit: '978e0fb' },
  paths: [],
  ask: 'Alert on it.',
  severity: 'warn',
  ...over,
})

const answerOf = (findings: Finding[]): Answer => ({
  status: findings.length > 0 ? 'findings' : 'quiet',
  findings,
  read: { services: ['svc'], queries: 3 },
  reason: 'read three queries',
})

const closed = (outcome: FinderIssue['outcome'], n: number): FinderIssue => ({
  issue: `issue_${900 + n}`,
  filedAt: new Date(MONDAY.getTime() - (60 - n) * DAY),
  closedAt: new Date(MONDAY.getTime() - (50 - n) * DAY),
  outcome,
  verdict: outcome === 'done' ? 'moved' : null,
  repo: 'argo',
  keys: [],
})
/** a finder whose Issues were acted on: it files freely */
const proven = [closed('done', 1), closed('done', 2), closed('done', 3)]
/** a finder whose Issues were mostly dropped: muted until two weeks after the last close */
const noisy = [1, 2, 3, 4].map((n) => ({ ...closed('dropped', n), closedAt: new Date(MONDAY.getTime() - n * DAY) }))

/** A `plan.md` in the template's shape, with a budget and the template's no-gos, and a Destination when a Bound is given. */
const planMd = (
  budget: number | string = 5,
  noGos = ['auth', 'data migrations', "any file an open row of the repo's other plans names"],
  bound?: string,
) =>
  [
    '---',
    'product: p',
    'title: Upkeep plan',
    '---',
    '',
    ...(bound === undefined ? [] : ['## Destination', '', '- Figure: p95 of a route.', `- Bound: ${bound}`, '']),
    '## Appetite',
    '',
    `- Issues a week: ${budget}, at most 5. Default: 3.`,
    '',
    '## Bounds',
    '',
    'No-gos: a member files no Issue that touches these.',
    '',
    ...noGos.map((noGo) => `- ${noGo}`),
    '',
    '## Members',
    '',
    '- Production Analyst: files the findings.',
  ].join('\n')

function world(
  options: {
    /** the `plan.md` of each project that has an upkeep plan; default: every project of `projects`, budget 5 */
    plans?: Record<string, string>
    shelved?: string[]
    later?: string[]
    /** the open rows of the repo's other plans */
    rows?: { paths: string[]; what: string }[]
    findings?: Finding[]
    classes?: FinderIssue[]
    projects?: string[]
    openTitle?: string
    /** other open Issues of the product, each waiting for that many hours */
    waits?: { issue: string; reason: string; hours: number }[]
    watches?: EndedWatch[]
    /** the instant the pass runs at, when it is not the Monday */
    now?: Date
    /** the weekly calls already answered, by product (for the week of `now`) */
    weeklyDone?: { product: string; claimedAt: Date }[]
    /** the closed findings of the ledger */
    closedFindings?: ClosedFinding[]
  } = {},
) {
  let now = options.now ?? MONDAY
  const calls: CallRow[] = (options.weeklyDone ?? []).map((done) => ({
    key: `telemetry-review:${done.product}:${isoWeekOf(now)}:1`,
    loop: 'telemetry-review',
    scope: done.product,
    subject: isoWeekOf(now),
    round: 1,
    claimedAt: done.claimedAt,
    leaseUntil: new Date(done.claimedAt.getTime() + HOUR),
    outcome: 'answered',
    answer: null,
    detail: null,
    finishedAt: done.claimedAt,
    applied: null,
  }))
  const asked: { request: WorkflowRequest<'telemetryReview'>; key: string }[] = []
  const filed: { body: SignalRequest; finding: LoopFinding }[] = []
  const recorded: { issue: string | null; key: string; repo: string; filed: Record<string, unknown> }[] = []
  const checkouts: string[] = []
  const verdicts: Judged[] = []
  const projectNames = options.projects ?? ['free-planning-poker', 'argo', 'email-gateway']
  const plans = options.plans ?? Object.fromEntries(projectNames.map((name) => [name, planMd()]))
  const filedAt: Date[] = []
  let handler: () => ReturnType<NonNullable<Parameters<typeof fakeAgw>[0]['telemetryReview']>> = () =>
    ok(answerOf(options.findings ?? [finding(1)]))
  const stores = {
    loops: {
      calls: async (loop: string, scope: string, subject?: string) =>
        calls.filter((c) => c.loop === loop && c.scope === scope && (subject === undefined || c.subject === subject)),
      claimCall: async (row: Omit<CallRow, 'outcome' | 'answer' | 'detail' | 'finishedAt'>) => {
        if (calls.some((c) => c.key === row.key)) return false
        calls.push({ ...row, outcome: null, answer: null, detail: null, finishedAt: null })
        return true
      },
      retakeCall: async () => false,
      finishCall: async (
        key: string,
        result: { outcome: CallRow['outcome']; answer: unknown; detail: string | null; at: Date },
      ) => {
        const row = calls.find((c) => c.key === key)
        if (row)
          Object.assign(row, {
            outcome: result.outcome,
            answer: result.answer,
            detail: result.detail,
            finishedAt: result.at,
          })
      },
      recordVerdicts: async (rows: Judged[]) => {
        verdicts.push(...rows)
      },
      recordFinding: async (row: { issue: string; key: string; repo: string; class: string }) => {
        recorded.push({ issue: row.issue, key: row.key, repo: row.repo, filed: row })
      },
    },
    planning: {
      plans: async (project?: string) =>
        Object.keys(plans)
          .filter((name) => project === undefined || name === project)
          .map((name) => ({
            id: `${name}/upkeep`,
            project: name,
            plan: 'upkeep',
            blob: name,
            later: (options.later ?? []).includes(name) ? {} : null,
            syncedAt: MONDAY,
          })),
      planRows: async () => [],
      filedRows: async () => new Map(),
      planEvents: async (plan?: string) =>
        (options.shelved ?? []).some((name) => `${name}/upkeep` === plan) ? [{ kind: 'shelved' }] : [],
      projects: async () => projectNames.map((name) => ({ name, repo: `/src/${name}` })),
    },
    reads: { statesOf: async () => new Map() },
    loopReads: {
      closedFindings: async (loop: string, repo?: string) =>
        (options.closedFindings ?? []).filter((row) => row.loop === loop && row.repo === repo),
      filedIntoPlan: async (plan: string, actor: string, since: Date) =>
        filed.filter((f, i) => f.finding.plan === plan && f.finding.actor === actor && (filedAt[i] as Date) >= since)
          .length,
      openRowTexts: async () => options.rows ?? [],
      classIssues: async () => ({ telemetry: options.classes ?? proven }),
      pausedRepos: async () => [],
      endedWatches: async (span: { from: Date; to: Date }) =>
        (options.watches ?? []).filter((w) => w.endedAt >= span.from && w.endedAt <= span.to),
      openIssues: async (_repo: string, _excluding: string, limit: number) =>
        [
          { id: 'issue_31', title: options.openTitle ?? 'Checkout fails', state: 'working', kind: 'bug' },
          ...(options.waits ?? []).map(({ issue }) => ({ id: issue, title: issue, state: 'waiting', kind: 'bug' })),
        ].slice(0, limit),
      waitingSince: async () =>
        (options.waits ?? []).map((w) => ({ ...w, since: new Date(now.getTime() - w.hours * HOUR) })),
    },
  }
  let issueNo = 100
  const deps: TelemetryReviewDeps = {
    uow: { run: (work: (s: never) => unknown) => work(stores as never), inTransaction: () => false } as never,
    clock: { now: () => now },
    agw: fakeAgw({
      telemetryReview: (request, key) => {
        asked.push({ request, key })
        return handler()
      },
    }),
    checker: {
      withCheckout: async (repo, _ref, use) => {
        checkouts.push(repo)
        return ok(await use({ path: '/tmp/checkout', ref: '0123456789abcdef', source: '/src' }))
      },
    },
    projects: async () => projectNames.map((p) => ({ project: p, repo: p })),
    planText: async (_repo, blob) => ok(plans[blob] ?? ''),
    file: async (body, finding) => {
      filed.push({ body, finding })
      filedAt.push(now)
      issueNo++
      const value: Triaged = {
        outcome: 'filed',
        detail: 'new',
        issue: `issue_${issueNo}` as never,
        signal: `signal_${issueNo}`,
        reason: null,
      }
      return ok(value)
    },
    retryMs: 6 * HOUR,
  }
  return {
    deps,
    calls,
    asked,
    filed,
    recorded,
    checkouts,
    verdicts,
    at: (next: Date) => {
      now = next
    },
    /** a watch that ended before the next pass */
    watch: (ended: EndedWatch) => {
      options.watches = [...(options.watches ?? []), ended]
    },
    answer: (next: typeof handler) => {
      handler = next
    },
  }
}

const run = async (w: ReturnType<typeof world>): Promise<TelemetryReviewPass> => {
  const pass = await telemetryReviewPass(w.deps)
  if (!pass.ok) throw new Error(`pass failed: ${pass.error.detail}`)
  return pass.value
}

test('the ISO week of a day: Monday starts it, a year boundary follows the Thursday', () => {
  expect(isoWeekOf(new Date('2026-12-06T23:59:00Z'))).toBe('2026-W49')
  expect(isoWeekOf(new Date('2026-12-07T00:00:00Z'))).toBe('2026-W50')
  expect(isoWeekOf(new Date('2027-01-01T12:00:00Z'))).toBe('2026-W53')
  expect(isoWeekOf(new Date('2024-12-30T12:00:00Z'))).toBe('2025-W01')
})

test('a first pass of the week asks each product once and files one signal per allowed finding, at most the max', async () => {
  const w = world({ findings: [1, 2, 3, 4, 5, 6, 7].map((n) => finding(n)), projects: ['argo'] })
  const pass = await run(w)
  expect(w.asked).toHaveLength(1)
  const request = w.asked[0]?.request
  expect(request).toMatchObject({
    product: 'argo',
    repo: 'argo',
    cwd: '/tmp/checkout',
    ref: '0123456789abcdef',
    trigger: 'weekly',
    ship: null,
    max: 5,
    maxCostUsd: 2,
    open: [{ id: 'issue_31', title: 'Checkout fails' }],
  })
  expect(request?.window).toEqual({ from: '2026-11-30T05:00:00.000Z', to: '2026-12-07T05:00:00.000Z' })
  expect(w.filed).toHaveLength(5)
  expect(pass.filed.map((f) => f.key)).toEqual(w.filed.map((f) => f.finding.subject))
  expect(w.filed[0]?.body).toMatchObject({
    from: 'agent:argo',
    kind: 'request',
    title: 'Error rows rise on service 1',
    repo: 'argo',
    probe: false,
  })
  expect(w.filed[0]?.body.text).toContain('q1 returned 10 rows')
  expect(w.filed[0]?.finding).toEqual({
    plan: 'argo/upkeep',
    actor: 'team:production-analyst',
    loop: 'telemetry',
    class: 'telemetry',
    subject: 'telemetry:alert:svc-1:error-rows-rise-on-service-1',
  })
  // the ledger row carries the figure it was filed against and the way it should go
  expect(w.recorded[0]).toMatchObject({
    issue: 'issue_101',
    repo: 'argo',
    key: 'telemetry:alert:svc-1:error-rows-rise-on-service-1',
  })
  expect(w.recorded[0]?.filed).toMatchObject({
    loop: 'telemetry',
    class: 'telemetry',
    figure: 90,
    direction: 'down',
    signal: 'signal_101',
  })
  expect(w.calls.map((c) => [c.loop, c.scope, c.subject, c.outcome])).toEqual([
    ['telemetry-review', 'argo', '2026-W50', 'answered'],
  ])
})

test('an open Issue title longer than the contract allows is cut to 500 characters before the call', async () => {
  const w = world({ projects: ['argo'], openTitle: 'checkout fails '.repeat(40) })
  await run(w)
  expect(w.asked[0]?.request.open[0]?.title).toHaveLength(500)
  expect(WORKFLOWS.telemetryReview.request.safeParse(w.asked[0]?.request).success).toBe(true)
})

test("an asleep Issue is left out of the call's open list and named in the finding's signal and the pass notes", async () => {
  const w = world({
    projects: ['argo'],
    waits: [
      { issue: 'issue_40', reason: 'timer', hours: 48 },
      { issue: 'issue_41', reason: 'timer', hours: 2 },
      { issue: 'issue_42', reason: 'dependency', hours: 48 },
    ],
  })
  const pass = await run(w)
  expect(w.asked[0]?.request.open.map((issue) => issue.id)).toEqual(['issue_31', 'issue_41', 'issue_42'])
  expect(w.filed[0]?.body.text).toContain("left out of the review's list: issue_40\n\nTelemetry review")
  expect(pass.notes).toEqual(['argo: 1 open Issue(s) asleep, not counted as covering'])
})

test('with no Issue asleep the signal and the notes say nothing of it, and a signal names five at most', async () => {
  const w = world({ projects: ['argo'] })
  const pass = await run(w)
  expect(w.filed[0]?.body.text).not.toContain('not moving')
  expect(pass.notes).toEqual([])
  const asleep = [1, 2, 3, 4, 5, 6].map((n) => `issue_${n}`)
  const text = signalText({ finding: finding(1), product: 'argo', week: '2026-W50', asleep })
  expect(text).toContain('issue_5\n')
  expect(text).not.toContain('issue_6')
})

test('a second pass of the same week calls agw zero times and files nothing; the next week asks again', async () => {
  const w = world({ projects: ['argo', 'email-gateway'] })
  await run(w)
  expect(w.asked).toHaveLength(2)
  expect(w.filed).toHaveLength(2)
  w.at(new Date(MONDAY.getTime() + 3 * DAY))
  const again = await run(w)
  expect(w.asked).toHaveLength(2)
  expect(w.filed).toHaveLength(2)
  expect(again.asked).toEqual([])
  w.at(new Date(MONDAY.getTime() + 7 * DAY))
  await run(w)
  expect(w.asked).toHaveLength(4)
  expect(w.calls.map((c) => c.subject)).toEqual(['2026-W50', '2026-W50', '2026-W51', '2026-W51'])
})

test('an unavailable answer files nothing and is a failed note; the product is asked again after the backoff, not before', async () => {
  const w = world({ projects: ['argo'] })
  w.answer(() => err(portError('gone', 'telemetry unavailable: model_error')))
  const pass = await run(w)
  expect(pass.failed).toHaveLength(1)
  expect(pass.failed[0]?.reason).toContain('telemetry unavailable')
  expect(w.filed).toEqual([])
  expect(w.calls.map((c) => c.outcome)).toEqual(['failed'])
  w.at(new Date(MONDAY.getTime() + 2 * HOUR))
  await run(w)
  expect(w.asked).toHaveLength(1)
  w.answer(() => ok(answerOf([finding(1)])))
  w.at(new Date(MONDAY.getTime() + 7 * HOUR))
  const retried = await run(w)
  expect(w.asked).toHaveLength(2)
  expect(w.asked[1]?.key).not.toBe(w.asked[0]?.key)
  expect(retried.filed).toHaveLength(1)
})

test('an answer that says unavailable is a failed note too, even if the port let it through', async () => {
  const w = world({ projects: ['argo'] })
  w.answer(() => ok({ ...answerOf([]), status: 'unavailable', reason: 'telemetry unavailable: no session' }))
  const pass = await run(w)
  expect(pass.failed).toHaveLength(1)
  expect(w.filed).toEqual([])
  expect(w.calls.map((c) => c.outcome)).toEqual(['failed'])
})

test('a quiet answer files nothing and closes the week for that product', async () => {
  const w = world({ findings: [], projects: ['argo'] })
  const pass = await run(w)
  expect(pass.failed).toEqual([])
  expect(w.filed).toEqual([])
  await run(w)
  expect(w.asked).toHaveLength(1)
})

const key = findingKey(finding(1), 'argo')
/** a closed finding of `finding(1)`, filed at 100 and closed 8 days before the Monday */
const earlier: ClosedFinding = {
  issue: 'issue_700',
  loop: 'telemetry',
  repo: 'argo',
  key,
  figure: 100,
  direction: 'down',
  verdict: null,
  outcome: 'done',
  filedAt: new Date(MONDAY.getTime() - 9 * DAY),
  closedAt: new Date(MONDAY.getTime() - 8 * DAY),
}
const raisedAt = (after: number) =>
  finding(1, { figure: { name: 'error rows per day', before: 2, after, unit: 'rows/day', window: 'a week' } })
/** the verdicts of a weekly pass over `earlier` that answers `findings` */
const judged = async (findings: Finding[], budget = 5, row: ClosedFinding = earlier) => {
  const w = world({ findings, projects: ['argo'], plans: { argo: planMd(budget) }, closedFindings: [row] })
  await run(w)
  return w.verdicts.map((v) => [v.verdict, v.measured])
}

test('a key the weekly review raises again is judged by its new figure', async () => {
  expect(await judged([raisedAt(40)])).toEqual([['moved', 40]])
  expect(await judged([raisedAt(100)])).toEqual([['flat', 100]])
  expect(await judged([raisedAt(150)])).toEqual([['worse', 150]])
})

test('a key left out is unmeasured, a full answer included, and a quiet answer writes nothing', async () => {
  expect(await judged([finding(2)])).toEqual([['unmeasured', null]])
  expect(await judged([finding(2)], 1)).toEqual([['unmeasured', null]])
  // a full answer still judges the key it raises
  expect(await judged([raisedAt(40)], 1)).toEqual([['moved', 40]])
  expect(await judged([])).toEqual([])
  expect(await judged([], 5, { ...earlier, figure: null })).toEqual([])
  expect(await judged([], 5, { ...earlier, outcome: 'dropped' })).toEqual([])
})

test('a probe and an unavailable answer judge nothing', async () => {
  const probe = world({
    findings: [finding(2)],
    projects: ['argo'],
    closedFindings: [earlier],
    watches: [watchOf({ repo: 'argo' })],
    now: WEDNESDAY,
    weeklyDone: [{ product: 'argo', claimedAt: MONDAY }],
  })
  await run(probe)
  expect(probe.asked.map((a) => a.request.trigger)).toEqual(['probe'])
  expect(probe.verdicts).toEqual([])

  const down = world({ projects: ['argo'], closedFindings: [earlier] })
  down.answer(() => ok({ ...answerOf([finding(2)]), status: 'unavailable' }))
  await run(down)
  expect(down.verdicts).toEqual([])
})

test('a muted finder files none and the findings are named as held', async () => {
  const w = world({ classes: noisy, projects: ['argo'] })
  const pass = await run(w)
  expect(w.asked).toHaveLength(1)
  expect(w.filed).toEqual([])
  expect(pass.held).toHaveLength(1)
  expect(w.calls.map((c) => c.outcome)).toEqual(['answered'])
})

test('a finder with no closed Issue is on probation: one signal in the pass, whatever the product count', async () => {
  const w = world({ classes: [], findings: [finding(1), finding(2)], projects: ['argo', 'email-gateway'] })
  const pass = await run(w)
  expect(w.filed).toHaveLength(1)
  expect(pass.held).toHaveLength(3)
})

test('a product with no plan.md is not reviewed, nor one whose upkeep plan is shelved', async () => {
  const w = world({
    projects: ['argo', 'email-gateway', 'rb'],
    plans: { argo: planMd(), 'email-gateway': planMd() },
    shelved: ['email-gateway'],
  })
  const pass = await run(w)
  expect(w.checkouts).toEqual(['argo'])
  expect(pass.notes).toEqual(['email-gateway/upkeep is shelved: not reviewed'])
})

test('a later upkeep plan is not reviewed', async () => {
  const w = world({ projects: ['argo', 'email-gateway'], later: ['email-gateway'] })
  const pass = await run(w)
  expect(w.checkouts).toEqual(['argo'])
  expect(pass.notes).toEqual(['email-gateway/upkeep is later: not reviewed'])
})

test('a plan whose bounds cannot be read is not reviewed and is a failed note', async () => {
  const w = world({ projects: ['argo'], plans: { argo: planMd('<n>') } })
  const pass = await run(w)
  expect(w.asked).toEqual([])
  expect(pass.failed).toEqual([
    { key: 'argo/upkeep', reason: 'not reviewed: its Appetite names no "Issues a week: <n>"' },
  ])
})

test("a finding in budget joins the upkeep plan under the member, and the request carries the plan's budget and no-gos", async () => {
  const w = world({ projects: ['argo'], plans: { argo: planMd(3, ['auth', 'payments']) } })
  await run(w)
  expect(w.asked[0]?.request).toMatchObject({ max: 3, noGos: ['auth', 'payments'] })
  expect(w.filed.map((f) => [f.finding.plan, f.finding.actor])).toEqual([['argo/upkeep', 'team:production-analyst']])
})

test('a fix under a no-go becomes an idea and no Issue', async () => {
  const w = world({
    projects: ['argo'],
    findings: [
      finding(1, { type: 'fix', paths: ['apps/api/src/auth/session.ts'] }),
      finding(2, { type: 'fix', paths: ['apps/web/src/pages/home.tsx'] }),
      finding(3, { type: 'fix', paths: ['apps/api/src/mail.ts'] }),
    ],
    rows: [{ paths: ['apps/web/src/pages'], what: '' }],
  })
  const pass = await run(w)
  expect(w.filed.map((f) => f.body.title)).toEqual(['Error rows rise on service 3'])
  expect(pass.ideas.map((idea) => idea.why)).toEqual([
    'under the no-go "auth"',
    'under the no-go "any file an open row of the repo\'s other plans names"',
  ])
})

test('the sixth finding of a week with a budget of 5 is an idea; the next week files again', async () => {
  const w = world({ projects: ['email-gateway'], findings: [1, 2, 3, 4, 5].map((n) => finding(n)) })
  await run(w)
  expect(w.filed).toHaveLength(5)
  w.watch(watchOf())
  w.answer(() => ok(answerOf([finding(6)])))
  w.at(WEDNESDAY)
  const probe = await run(w)
  expect(probe.asked.map((a) => a.trigger)).toEqual(['probe'])
  expect(w.filed).toHaveLength(5)
  expect(probe.ideas).toEqual([
    { product: 'email-gateway', title: 'Error rows rise on service 6', why: "the week's budget of 5 is spent" },
  ])
  w.at(new Date(MONDAY.getTime() + 7 * DAY))
  await run(w)
  expect(w.filed).toHaveLength(6)
})

test('the budget, the no-gos and the week of a plan.md', () => {
  expect(upkeepBoundsOf(planMd(9, ['auth']).split('---')[2] as string)).toEqual({
    budget: 5,
    noGos: ['auth'],
    bound: null,
    boundUnread: false,
  })
  expect(upkeepBoundsOf('## Appetite\n\n- Issues a week: 2\n')).toBe('it has no Bounds section')
  expect(noGoOf(['db/migrations/0001.sql'], ['data migrations'], [])).toBe('data migrations')
  expect(noGoOf(['src/api/users.ts'], ['a public API'], [])).toBeNull()
  expect(noGoOf(['src/ses/send.ts'], ['the SES send path'], [])).toBe('the SES send path')
  expect(noGoOf(['src/paymentClient.ts'], ['payments'], [])).toBe('payments')
  expect(noGoOf(['infra/prod/db.tf'], ['infra/prod'], [])).toBe('infra/prod')
  expect(noGoOf([], ['auth'], [])).toBeNull()
  expect(noGoOf(['src/a.ts:42'], ['files the open rows name'], ['src/a.ts'])).toBe('files the open rows name')
  expect(noGoOf(['apps/api/src/garmin/sync.ts'], ['the Garmin health ingestion path'], [])).toBe(
    'the Garmin health ingestion path',
  )
  expect(noGoOf(['src/imap/client.ts'], ['the IMAP credentials'], [])).toBe('the IMAP credentials')
  expect(noGoOf(['src/spam/score.ts'], ['the spam gate'], [])).toBe('the spam gate')
  expect(noGoOf(['src/mailer/out.ts'], ['the send path (`src/mailer`)'], [])).toBe('the send path (`src/mailer`)')
  const proseWithPath = 'apps/api/src/mail.ts (outbound)'
  expect(noGoOf(['apps/api/src/mail.ts'], [proseWithPath], [])).toBe(proseWithPath)
  expect(noGoOf(['apps/web/src/checkout.ts'], [proseWithPath], [])).toBeNull()
  expect(noGoOf(['src/client/app.ts'], ['the client/server split'], [])).toBe('the client/server split')
  expect(upkeepBoundsOf('## Appetite\n\n- Issues a week: 2\n\n## Bounds\n\n1. auth\n')).toBe(
    'its Bounds list no "- <no-go>" item',
  )
  expect(pathsNamedIn('apps/api/src/mail.ts, docs/plan/*, and Makefile. See package.json.')).toEqual([
    'apps/api/src/mail.ts',
    'docs/plan',
    'package.json',
  ])
  expect(isoWeekStart(new Date('2026-12-13T23:00:00Z')).toISOString()).toBe('2026-12-07T00:00:00.000Z')
})

const ARGO_BOUND =
  "no route above 5 times its 7-day median for two daily reads. Default, this plan's, 2026-12-06: this value; the owner sets it."

test("the Bound of a plan's Destination is read from the one sentence form", () => {
  const read = (bound?: string) => upkeepBoundsOf(planMd(3, ['auth'], bound))
  expect(read(ARGO_BOUND)).toMatchObject({ bound: { factor: 5, medianDays: 7, reads: 2 }, boundUnread: false })
  expect(read('No route above 3.5 times its 14-day median for 3 daily reads')).toMatchObject({
    bound: { factor: 3.5, medianDays: 14, reads: 3 },
  })
  expect(read('no route above 2 times its 7-day median\n  for one daily read')).toMatchObject({
    bound: { factor: 2, medianDays: 7, reads: 1 },
  })
  for (const none of [undefined, "Default, this plan's, 2026-12-06: none set; the owner sets it."])
    expect(read(none)).toMatchObject({ bound: null, boundUnread: false })
  for (const unread of [
    'p95 under 2 s',
    'no route above 0.5 times its 7-day median for two daily reads',
    'no route above 5 times its 7-day median for 9 daily reads',
    'no route above 5 times its 30-day median for two daily reads',
  ])
    expect(read(unread)).toMatchObject({ bound: null, boundUnread: true })
})

test("the request carries the plan's bound, or null, and an unreadable one is one note of the pass", async () => {
  const bound = async (line?: string) => {
    const w = world({ projects: ['argo'], plans: { argo: planMd(3, ['auth'], line) } })
    const pass = await run(w)
    return { sent: w.asked[0]?.request.bound, notes: pass.notes, failed: pass.failed }
  }
  expect(await bound(ARGO_BOUND)).toEqual({ sent: { factor: 5, medianDays: 7, reads: 2 }, notes: [], failed: [] })
  expect(await bound()).toEqual({ sent: null, notes: [], failed: [] })
  expect(await bound('p95 under 2 s')).toEqual({
    sent: null,
    notes: ['argo/upkeep: its Bound is not in the form the review reads'],
    failed: [],
  })
})

test('asleep Issues take no place under the cap of the open list', async () => {
  const older = Array.from({ length: 45 }, (_, n) => ({ issue: `issue_${200 + n}`, reason: 'dependency', hours: 48 }))
  const w = world({ projects: ['argo'], waits: [{ issue: 'issue_40', reason: 'timer', hours: 48 }, ...older] })
  await run(w)
  expect(w.asked[0]?.request.open).toHaveLength(40)
})

test('asleep is a day or more on the clock, a pause or a machine stall, and no other wait', () => {
  const since = (hours: number) => new Date(MONDAY.getTime() - hours * HOUR)
  // the contract's stall causes are the wait table's
  const stalls = WAIT_REASONS.filter((reason) => WAITS[reason].stall)
  expect([...ASLEEP_REASONS].sort()).toEqual([...stalls, 'timer', 'paused'].sort())
  expect(isAsleep({ reason: 'timer', since: new Date(MONDAY.getTime() - ASLEEP_AFTER_MS) }, MONDAY)).toBe(true)
  expect(isAsleep({ reason: 'timer', since: since(2) }, MONDAY)).toBe(false)
  expect(isAsleep({ reason: 'dependency', since: since(72) }, MONDAY)).toBe(false)
  expect(isAsleep(null, MONDAY)).toBe(false)
})

test('the finding key is the type, the service its query names (else the product) and a slug of the title', () => {
  expect(findingKey(finding(3, { type: 'fix', paths: ['a.ts'] }), 'argo')).toBe(
    'telemetry:fix:svc-3:error-rows-rise-on-service-3',
  )
  expect(findingKey(finding(1, { query: null, title: 'Most error rows carry no event name!' }), 'argo')).toBe(
    'telemetry:alert:argo:most-error-rows-carry-no-event-name',
  )
  const text = signalText({ finding: finding(1), product: 'argo', week: '2026-W50' })
  expect(text).toStartWith('Alert on it.')
  expect(text).toContain('Figure: error rows per day, 2 before and 90 now (rows/day, a week).')
  expect(text).toContain('Onset: 2026-12-02T08:10:00.000Z, commit 978e0fb.')
})

const watchOf = (over: Partial<EndedWatch> = {}): EndedWatch => ({
  issue: 'issue_700',
  repo: 'email-gateway',
  commit: 'abcdef0123456789',
  shippedAt: new Date(WEDNESDAY.getTime() - 30 * HOUR),
  endedAt: new Date(WEDNESDAY.getTime() - 25 * HOUR),
  ...over,
})

/** a Wednesday of the same ISO week, whose Monday's weekly calls are answered */
const WEDNESDAY = new Date('2026-12-09T05:00:00Z')
const probeWorld = (watches: EndedWatch[], over: Parameters<typeof world>[0] = {}) =>
  world({
    projects: ['email-gateway', 'argo'],
    now: WEDNESDAY,
    watches,
    weeklyDone: [
      { product: 'email-gateway', claimedAt: MONDAY },
      { product: 'argo', claimedAt: MONDAY },
    ],
    ...over,
  })

test("a watch that ended 25 hours ago in email-gateway gives one probe with that ship's commit", async () => {
  const w = probeWorld([watchOf()])
  const pass = await run(w)
  expect(w.asked).toHaveLength(1)
  const request = w.asked[0]?.request
  expect(request).toMatchObject({
    product: 'email-gateway',
    trigger: 'probe',
    ship: { commit: 'abcdef0123456789', at: '2026-12-07T23:00:00.000Z' },
    window: { from: '2026-12-07T23:00:00.000Z', to: '2026-12-09T05:00:00.000Z' },
    max: 3,
    services: [],
  })
  expect(WORKFLOWS.telemetryReview.request.safeParse(request).success).toBe(true)
  expect(w.asked[0]?.key).toBe('telemetry-review:email-gateway:probe:2026-12-09:1')
  expect(pass.asked.map((a) => [a.product, a.trigger])).toEqual([['email-gateway', 'probe']])
  // its findings are filed as the weekly ones are
  expect(w.filed).toHaveLength(1)
  expect(w.filed[0]?.body).toMatchObject({ from: 'agent:email-gateway', kind: 'request', repo: 'email-gateway' })
  expect(w.calls.map((c) => [c.subject, c.outcome])).toEqual([
    ['2026-W50', 'answered'],
    ['2026-W50', 'answered'],
    ['probe:2026-12-09', 'answered'],
  ])
})

test('a second ship the same day gives no second probe, nor does a second pass', async () => {
  const w = probeWorld([
    watchOf(),
    watchOf({ issue: 'issue_701', commit: '1234567abcdef', endedAt: new Date(WEDNESDAY.getTime() - 26 * HOUR) }),
  ])
  await run(w)
  await run(w)
  w.at(new Date(WEDNESDAY.getTime() + 2 * HOUR))
  await run(w)
  expect(w.asked).toHaveLength(1)
  expect(w.asked[0]?.request.ship?.commit).toBe('abcdef0123456789')
})

test('a watch that ended 3 hours ago gives no probe', async () => {
  const w = probeWorld([watchOf({ endedAt: new Date(WEDNESDAY.getTime() - 3 * HOUR) })])
  await run(w)
  expect(w.asked).toEqual([])
})

test('a watch that ended more than 48 hours ago is left to the weekly review', async () => {
  const w = probeWorld([watchOf({ endedAt: new Date(WEDNESDAY.getTime() - 50 * HOUR) })])
  await run(w)
  expect(w.asked).toEqual([])
})

test('a repo with no upkeep plan gives no probe', async () => {
  const w = probeWorld([watchOf({ repo: 'some-other-repo' })], {
    projects: ['email-gateway', 'argo', 'some-other-repo'],
    plans: { 'email-gateway': planMd(), argo: planMd() },
  })
  await run(w)
  expect(w.asked).toEqual([])
})

test('a weekly review of the product in the last 24 hours holds the probe back', async () => {
  // the Monday call was claimed 23 hours before the Tuesday pass
  const tuesday = new Date('2026-12-08T04:00:00Z')
  const w = probeWorld(
    [watchOf({ endedAt: new Date(tuesday.getTime() - 25 * HOUR), shippedAt: new Date(tuesday.getTime() - 30 * HOUR) })],
    {
      now: tuesday,
    },
  )
  await run(w)
  expect(w.asked).toEqual([])
  // another product's weekly call does not hold it: argo's is 3 days old
  const other = probeWorld(
    [watchOf({ endedAt: new Date(tuesday.getTime() - 25 * HOUR), shippedAt: new Date(tuesday.getTime() - 30 * HOUR) })],
    {
      now: tuesday,
      weeklyDone: [
        { product: 'email-gateway', claimedAt: new Date(tuesday.getTime() - 3 * DAY) },
        { product: 'argo', claimedAt: new Date(tuesday.getTime() - 3 * HOUR) },
      ],
    },
  )
  await run(other)
  expect(other.asked.map((a) => [a.request.product, a.request.trigger])).toEqual([['email-gateway', 'probe']])
})

test('the pass that asks the weekly call asks no probe for that product', async () => {
  const w = world({ projects: ['email-gateway'], now: WEDNESDAY, watches: [watchOf()] })
  await run(w)
  expect(w.asked.map((a) => a.request.trigger)).toEqual(['weekly'])
})

test('a watch that names no usable commit gives no probe', () => {
  expect(probeShipOf([watchOf({ commit: null }), watchOf({ commit: 'abc' })], 'email-gateway', WEDNESDAY)).toBeNull()
})

test('a failed probe is asked again after the backoff the same day, and not again once answered', async () => {
  const w = probeWorld([watchOf()])
  w.answer(() => err(portError('gone', 'telemetry unavailable: model_error')))
  const pass = await run(w)
  expect(pass.failed).toHaveLength(1)
  w.answer(() => ok(answerOf([])))
  w.at(new Date(WEDNESDAY.getTime() + 7 * HOUR))
  await run(w)
  expect(w.asked).toHaveLength(2)
  w.at(new Date(WEDNESDAY.getTime() + 9 * HOUR))
  await run(w)
  expect(w.asked).toHaveLength(2)
})
