import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { type TestCluster } from '@software-factory/tests/pg'
import { startMigratedCluster } from '../support/migrated-cluster.ts'
import { postgresLoopStore } from '../../src/adapters/postgres/loop-store.ts'
import type { ClosedFinding } from '../../src/domains/improve/ledger.ts'
import { loopReads } from '../../src/read/loops.ts'
import {
  throughputPass,
  throughputReview,
  throughputRun,
  throughputSummary,
  type ThroughputDeps,
} from '../../src/app/loops/throughput.ts'
import type { UnitOfWork } from '../../src/app/unit-of-work.ts'
import type { LoopReads, LoopStore } from '../../src/app/loops/stores.ts'
import { movedDown } from '../../src/domains/improve/ledger.ts'
import { loadLoopSettings } from '../../src/app/loops/settings.ts'
import { planSelfwatch } from '../../src/domains/improve/selfwatch.ts'
import { subjectKeyOf } from '../../src/domains/improve/selfwatch-model.ts'
import {
  budgetFindings,
  failBreachHeld,
  figureOf,
  alreadyAtTarget,
  hasRemoval,
  rankCandidates,
  type FindingRow,
  type ThroughputKpi,
  type WindowFacts,
} from '../../src/domains/improve/throughput.ts'
import { budgetsOf, parseProject } from '@software-factory/contract/project'
import { gitDeploys } from '../../src/adapters/git/deploys.ts'
import {
  deploysSince,
  HELD_MARK,
  reviewContent,
  reviewsToday,
  rolloutOf,
  sentFiguresOf,
  subjectOf,
  type ReviewItem,
} from '../../src/domains/improve/throughput-review.ts'
import type { AgwPort, AgwResult } from '../../src/kernel/agw.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import type { WorkflowRequest } from '../../src/kernel/workflows.ts'
import { readBudgetFacts, readIssueFates, readWindowFacts } from '../../src/read/throughput-loop.ts'
import { readRetro } from '../../src/read/retro.ts'
import { NOT_RECOGNISED } from '../../src/read/machine-use.ts'

/**
 * The throughput loop: the ranking of a window's costs, the improvement filed per project with its measured before, the
 * ledger reading the after three days past a ship (and bringing a finding that did not move back), and a budget breach as
 * one self-watch signal until it clears. Real Postgres, seeded `step_costs`, Issues and events.
 */
let db: TestCluster
const T0 = new Date('2026-11-14T03:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
let now = T0
const clock = { now: () => now }

const uow: UnitOfWork<{ loops: LoopStore; loopReads: LoopReads }> = {
  run: (work) => work({ loops: postgresLoopStore(db.sql), loopReads: loopReads(db.sql) }),
  inTransaction: () => false,
}

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

const ago = (ms: number): Date => new Date(T0.getTime() - ms)

async function step(input: {
  repo: string
  name?: string
  at: Date
  ms: number
  wait?: number
  exit?: number
  peak?: number
  cwd?: string
  commit?: string
  dirty?: boolean
  branch?: string
}) {
  await db.sql`
    INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code, peak_rss_mib, cwd, vcs_ref_head_revision, dirty, branch)
    VALUES (${input.at}, ${input.name ?? `${input.repo} check`}, ${`/work/${input.repo}`}, ${input.ms}, ${input.wait ?? 0}, ${input.exit ?? 0}, ${input.peak ?? null},
      ${input.cwd ?? null}, ${input.commit ?? null}, ${input.dirty ?? null}, ${input.branch ?? null})`
}

let eventNo = 0
async function event(issue: string, kind: string, at: Date, over: { version: number; to?: string; outcome?: string }) {
  eventNo++
  await db.sql`
    INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state, outcome)
    VALUES (${`ev_${eventNo}`}, ${issue}, ${`k_${eventNo}`}, ${kind}, '{}'::jsonb, 'factory', ${at}, 'applied', ${over.version}, ${over.to ?? null}, ${over.outcome ?? null})`
}

describe('the ranking', () => {
  const facts = (over: Partial<WindowFacts> = {}): WindowFacts => ({
    days: 7,
    runs: [],
    perIssue: [],
    steps: [],
    processes: [],
    waits: [],
    tenants: { hours: 0, classMib: 0, members: [], day: [] },
    keptHome: [],
    ...over,
  })

  test('costs are minutes, largest first, and below their thresholds nothing is a finding', () => {
    const ranked = rankCandidates(
      facts({
        runs: [
          { project: 'a', runs: 10, failedRuns: 4, failedMinutes: 80, minutes: 200 },
          { project: 'b', runs: 10, failedRuns: 1, failedMinutes: 10, minutes: 100 },
        ],
        perIssue: [
          { project: 'a', minutes: 300, closed: 3, baselineMedian: 50 },
          { project: 'b', minutes: 100, closed: 2, baselineMedian: 50 },
          { project: 'c', minutes: 100, closed: 1, baselineMedian: 10 },
        ],
        steps: [{ project: 'a', tier: 'full', runs: 4, peakP90Mib: 3000, budgetMib: 2048, overMinutes: 40 }],
        processes: [
          { name: 'corespotlightd', class: 'system', project: 'software-factory', grownMib: 4096, minutes: 300 },
          { name: 'fseventsd', class: 'system', project: 'software-factory', grownMib: 4096, minutes: 900 },
          { name: 'small', class: 'other', project: 'a', grownMib: 100, minutes: 900 },
          { name: 'kernel_task', class: 'system', project: 'software-factory', grownMib: 6023, minutes: 900 },
          { name: 'postgres', class: 'tenant', project: 'software-factory', grownMib: 1700, minutes: 900 },
          { name: 'npm', class: 'owner', project: 'software-factory', grownMib: 3680, minutes: 900 },
          {
            name: 'com.apple.Virtualization.VirtualMachine',
            class: 'tenant',
            project: 'software-factory',
            grownMib: 4096,
            minutes: 900,
          },
        ],
        waits: [{ reason: 'claim', project: 'b', minutes: 200, issues: 2, repos: [] }],
      }),
    )
    expect(ranked.map((c) => [c.project, c.kpi, c.costMinutes])).toEqual([
      ['software-factory', 'process_growth_mib', 300],
      ['a', 'slot_minutes_per_issue', 150],
      ['a', 'step_peak_mib', 40],
    ])
    // the window's 80 failed slot-minutes of `a` are no candidate
    expect(ranked.map((c) => c.kpi)).not.toContain('failed_run_minutes')
    expect(ranked.find((c) => c.kpi === 'step_peak_mib')).toMatchObject({ value: 3000, target: 2048, subject: 'full' })
  })

  test('a compiler that grew is no finding and has no after; another process with the same growth is both', () => {
    const grown = (name: string) => ({ name, class: 'lead', project: 'a', grownMib: 3000, minutes: 40 })
    const f = facts({ processes: [grown('rustc'), grown('node')] })
    expect(rankCandidates(f).map((c) => [c.kpi, c.subject])).toEqual([['process_growth_mib', 'node']])
    expect(figureOf(f, { project: 'a', kpi: 'process_growth_mib', subject: 'rustc' })).toBeNull()
    expect(figureOf(f, { project: 'a', kpi: 'process_growth_mib', subject: 'node' })).toBe(3000)
  })

  test('a figure that prints as its target files nothing; one above it still files', () => {
    const per = (minutes: number) => [{ project: 'a', minutes, closed: 1000, baselineMedian: 0.27 }]
    // 0.34 is over 1.25 x the median of 0.27, yet it prints as 0.3 against a target of 0.3
    expect(rankCandidates(facts({ perIssue: per(340) })).filter((c) => c.kpi === 'slot_minutes_per_issue')).toEqual([])
    expect(rankCandidates(facts({ perIssue: per(500) })).find((c) => c.kpi === 'slot_minutes_per_issue')).toMatchObject(
      {
        value: 0.5,
        target: 0.3,
      },
    )
  })

  test('slot-minutes above the median by less than 30 minutes in the window are no finding', () => {
    // 10 Issues at 2.9 or 3 against a median of 0: the excess over 1 is 19 and 30 minutes
    const per = (minutes: number) => [{ project: 'a', minutes, closed: 10, baselineMedian: 1 }]
    expect(rankCandidates(facts({ perIssue: per(39) }))).toEqual([])
    expect(rankCandidates(facts({ perIssue: per(40) }))).toMatchObject([{ costMinutes: 30 }])
  })

  test('a finding names the left-out steps once they are a quarter of the repo’s slot-minutes', () => {
    const label = (leftOutSteps: { name: string; minutes: number }[]) => {
      const leftOutMinutes = leftOutSteps.reduce((total, s) => total + s.minutes, 0)
      const perIssue = [{ project: 'a', minutes: 90, closed: 10, baselineMedian: 1, leftOutMinutes, leftOutSteps }]
      return rankCandidates(facts({ perIssue }))[0]?.label
    }
    const base = '9 slot-minutes per closed Issue against a 14-day median of 1'
    expect(label([{ name: 'a bench', minutes: 29 }])).toBe(base)
    expect(label([{ name: 'a bench', minutes: 30 }])).toBe(
      `${base}; not counted, because the baseline does not hold them: 30 min of steps (\`a bench\` 30 min)`,
    )
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ name: `a s${n}`, minutes: n * 10 }))
    expect(label(many)).toContain(
      '280 min of steps (`a s7` 70 min, `a s6` 60 min, `a s5` 50 min, `a s4` 40 min, `a s3` 30 min, 2 more 30 min)',
    )
  })

  test('an after is the same figure over another window; a project with nothing in it has none', () => {
    const f = facts({
      days: 3,
      runs: [{ project: 'a', runs: 4, failedRuns: 1, failedMinutes: 30, minutes: 60 }],
      steps: [{ project: 'a', tier: 'full', runs: 4, peakP90Mib: 3000, budgetMib: 2048, overMinutes: 40 }],
    })
    expect(figureOf(f, { project: 'a', kpi: 'failed_run_minutes', subject: '*' })).toBe(10)
    expect(figureOf(f, { project: 'b', kpi: 'failed_run_minutes', subject: '*' })).toBeNull()
    expect(figureOf(f, { project: 'a', kpi: 'step_peak_mib', subject: 'full' })).toBe(3000)
    expect(figureOf(f, { project: 'a', kpi: 'process_growth_mib', subject: 'x' })).toBe(0)
    expect(figureOf(f, { project: 'software-factory', kpi: 'queued_minutes', subject: 'memory' })).toBe(0)
    expect(figureOf(f, { project: 'a', kpi: 'queued_minutes', subject: '*' })).toBeNull()
  })

  test('a step tier with no run in the recent days is gone while its project ran other steps', () => {
    const candidate = rankCandidates(
      facts({ steps: [{ project: 'a', tier: 'full', runs: 4, peakP90Mib: 3000, budgetMib: 2048, overMinutes: 40 }] }),
    ).find((c) => c.kpi === 'step_peak_mib')
    if (!candidate) throw new Error('no step_peak_mib candidate')
    const ranOther = [{ project: 'a', runs: 5, failedRuns: 0, failedMinutes: 0, minutes: 50 }]
    const gone = facts({ days: 3, runs: ranOther, tierRuns: [{ project: 'a', tier: 'fast', runs: 5 }] })
    expect(alreadyAtTarget(gone, candidate)).toBe(true)
    // no step of the project ran in the recent days: nothing says the tier is gone, so the candidate stands
    expect(alreadyAtTarget(facts({ days: 3, tierRuns: [] }), candidate)).toBe(false)
    // the tier ran in the recent days, though its peak was not counted: it is not gone
    const uncounted = facts({ days: 3, runs: ranOther, tierRuns: [{ project: 'a', tier: 'full', runs: 2 }] })
    expect(alreadyAtTarget(uncounted, candidate)).toBe(false)
  })

  test('moved, flat or worse against the before, ten percent being flat', () => {
    expect(movedDown(100, 80)).toBe('moved')
    expect(movedDown(100, 95)).toBe('flat')
    expect(movedDown(100, 112)).toBe('worse')
    expect(movedDown(0, 0)).toBe('flat')
  })
})

describe('budgets in project.yaml', () => {
  const parse = (budgets: unknown) =>
    parseProject({ apiVersion: 'factory/v2', name: 'app', ...(budgets === undefined ? {} : { budgets }) }, 'app')

  test('a duration, a size and a share are read, a project without any has none, a bad one is refused', () => {
    const ok = parse({ fast: '90s', peak: '2GiB', fail: '10%' })
    expect(ok.ok && budgetsOf(ok.project)).toEqual({
      fastTarget: 'check',
      quick: false,
      fastMs: 90_000,
      peakMib: 2048,
      failShare: 0.1,
    })
    const none = parse(undefined)
    expect(none.ok && budgetsOf(none.project)).toEqual({
      fastTarget: 'check',
      quick: false,
      fastMs: null,
      peakMib: null,
      failShare: null,
    })
    expect(parse({ fast: 'quick' }).ok).toBe(false)
    expect(parse({ peak: '2' }).ok).toBe(false)
    expect(parse({ fail: '0%' }).ok).toBe(false)
    expect(parse({ speed: '1s' }).ok).toBe(false)
  })

  test('a stored project is read back through the schema with its budgets', () => {
    const first = parse({ fast: '2m' })
    if (!first.ok) throw new Error(first.message)
    const again = parseProject(JSON.parse(JSON.stringify(first.project)), 'app')
    expect(again.ok && budgetsOf(again.project).fastMs).toBe(120_000)
  })
})

describe('a seeded budget breach', () => {
  test('is one signal the day it happens, none while it stays, and files again after it cleared', async () => {
    // yesterday's fast runs of `shop` took 120 s each, the budget is 90 s; its peak and failure budgets hold
    for (const [i, ms] of [120_000, 130_000, 125_000].entries()) {
      await step({ repo: 'shop', name: 'shop check-fast', at: ago((i + 1) * HOUR), ms, peak: 500 })
    }
    const budgets = [
      { project: 'shop', repo: 'shop', fastTarget: 'check-fast', fastMs: 90_000, peakMib: 2048, failShare: 0.1 },
    ]
    const facts = await readBudgetFacts(db.sql, { now: T0, budgets })
    expect(facts.map((f) => [f.budget, f.over])).toEqual([
      ['fast', true],
      ['peak', false],
      ['fail', false],
    ])
    const found = budgetFindings(facts)
    const breach = found[0]
    if (!breach) throw new Error('no breach found')
    // the breach files the day's number, so its verdict after the close is a number
    expect(breach.figure).toBeGreaterThan(90_000)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ kind: 'budget_breach', subject: 'shop:fast', repo: 'shop' })

    // the first pass files it; the second sees the same evidence and files nothing; once inside the budget it clears
    const first = planSelfwatch(found, [], T0)
    const hash = first.file[0]?.hash ?? ''
    expect(first.file.map((a) => a.finding.subject)).toEqual(['shop:fast'])
    const row = (cleared: Date | null) => ({
      issueId: 'issue_1',
      repo: 'app',
      figure: null,
      subjectKey: subjectKeyOf(breach),
      kind: 'budget_breach' as const,
      firstSeenAt: T0,
      lastSeenAt: T0,
      evidenceHash: hash,
      lastFiledAt: T0,
      signalId: 'sig_1',
      clearedAt: cleared,
    })
    expect(planSelfwatch(found, [row(null)], T0).file).toHaveLength(0)
    const within = budgetFindings(
      await readBudgetFacts(db.sql, { now: T0, budgets: budgets.map((b) => ({ ...b, fastMs: 200_000 })) }),
    )
    expect(planSelfwatch(within, [row(null)], T0).clear).toEqual([subjectKeyOf(breach)])
    expect(planSelfwatch(found, [row(T0)], T0).file.map((a) => a.why)).toEqual(['reappeared'])
  })

  test('a window the counting epoch cut under a day judges no share or median, but still a peak', async () => {
    for (let i = 0; i < 5; i++) {
      await step({
        repo: 'cut',
        name: 'cut check-fast',
        at: ago((i + 1) * 5 * 60_000),
        ms: 600_000,
        peak: 3000,
      })
    }
    const budgets = [
      { project: 'cut', repo: 'cut', fastTarget: 'check-fast', fastMs: 90_000, peakMib: 2048, failShare: null },
    ]
    const over = (epoch: Date | null) =>
      readBudgetFacts(db.sql, { now: T0, budgets, epoch }).then((facts) => facts.map((f) => [f.budget, f.over]))
    expect(await over(null)).toEqual([
      ['fast', true],
      ['peak', true],
    ])
    expect(await over(ago(HOUR))).toEqual([
      ['fast', false],
      ['peak', true],
    ])
    // an epoch a whole day back cuts nothing the day would not
    expect(await over(ago(DAY))).toEqual(await over(null))
  })

  describe('the failure share', () => {
    // the tests share one database, so each judges a project of its own
    let project = 'fl'
    const run = (at: Date, name: string, exit: number, tree: { cwd?: string; commit?: string; dirty?: boolean } = {}) =>
      step({ repo: project, name: `${project} ${name}`, at, ms: 1000, exit, ...tree })
    const fail = async (epoch: Date | null = null) => {
      const budgets = [
        { project, repo: project, fastTarget: 'check-fast', fastMs: null, peakMib: null, failShare: 0.3 },
      ]
      const [fact] = await readBudgetFacts(db.sql, { now: T0, budgets, epoch })
      if (!fact) throw new Error('no fail fact')
      return fact
    }

    test('is over only when it held on the day before too, and names the failing steps', async () => {
      project = 'fl1'
      for (const day of [0, 1]) {
        for (let i = 0; i < 4; i++) await run(ago(day * DAY + (i + 1) * HOUR), 'unit', i < 2 ? 1 : 0)
        await run(ago(day * DAY + 5 * HOUR), 'layout', 2)
        await run(ago(day * DAY + 6 * HOUR), 'layout', 0)
      }
      const fact = await fail()
      expect(fact.over).toBe(true)
      expect(fact.value).toContain('3 of 6 steps failed (50%), the day before 3 of 6 (50%)')
      expect(fact.detail?.[0]).toBe('Failing steps: fl1 unit exit 1 x2; fl1 layout exit 2 x1.')
      const [finding] = budgetFindings([fact])
      expect(finding?.context.join(' ')).toContain('Failing steps: fl1 unit exit 1 x2')
      // a day that reaches back past the epoch is no judged day
      expect((await fail(ago(DAY + HOUR))).over).toBe(false)
    })

    test('a one-day burst is no breach', async () => {
      project = 'fl2'
      for (let i = 0; i < 6; i++) await run(ago((i + 1) * HOUR), 'unit', i < 4 ? 1 : 0)
      for (let i = 0; i < 6; i++) await run(ago(DAY + (i + 1) * HOUR), 'unit', 0)
      const fact = await fail()
      expect(fact.value).toContain('4 of 6 steps failed (66.7%)')
      expect(fact.over).toBe(false)
    })

    test('a red run on a maintenance branch is left out of both days', async () => {
      project = 'flm'
      for (const day of [0, 1]) {
        for (let i = 0; i < 6; i++)
          await step({
            repo: project,
            name: 'flm unit',
            at: ago(day * DAY + (i + 1) * HOUR),
            ms: 1000,
            exit: 1,
            branch: 'v1',
          })
        for (let i = 0; i < 5; i++)
          await step({
            repo: project,
            name: 'flm unit',
            at: ago(day * DAY + (i + 7) * HOUR),
            ms: 1000,
            exit: 0,
            branch: 'master',
          })
      }
      const fact = await fail()
      expect(fact.value).toContain('0 of 5 steps failed (0%), the day before 0 of 5')
      expect(fact.over).toBe(false)
    })

    test('a red lead branch before its merge is left out of both counts and said', async () => {
      project = 'fl3'
      const lead = `/work/fl3/.claude/worktrees/factory-1-1`
      for (const day of [0, 1]) {
        for (let i = 0; i < 6; i++) {
          await run(ago(day * DAY + (i + 1) * HOUR), 'unit', 101, { cwd: lead, commit: 'base', dirty: true })
        }
        for (let i = 0; i < 5; i++) await run(ago(day * DAY + (i + 7) * HOUR), 'unit', 0)
      }
      const fact = await fail()
      expect(fact.value).toContain('0 of 5 steps failed (0%)')
      expect(fact.over).toBe(false)
      expect(fact.detail).toEqual([
        '6 steps of lead branches before their merge are left out of the count: work still in progress.',
      ])
    })

    test("a clean tree of a lead at a commit of the default branch is still the lead's, and a breach carries its share", async () => {
      project = 'fl4'
      // a probe before the lead's first commit runs on a clean tree at a commit CI ran on master
      const lead = `/work/fl4/.claude/worktrees/factory-1-1`
      for (const day of [0, 1]) {
        for (let i = 0; i < 3; i++) {
          await run(ago(day * DAY + (i + 1) * HOUR), 'unit', 1, { cwd: lead, commit: 'landed', dirty: false })
        }
        // a lead's worktree a wtp config put outside .claude/worktrees is known by its branch
        await step({
          repo: project,
          name: 'fl4 unit',
          at: ago(day * DAY + 9 * HOUR),
          ms: 1000,
          exit: 1,
          cwd: '/work/worktrees/fl4-factory-1-1',
          branch: 'factory/1-1',
        })
        for (let i = 0; i < 3; i++) await run(ago(day * DAY + (i + 4) * HOUR), 'unit', 1, { cwd: '/work/fl4' })
        for (let i = 0; i < 2; i++) await run(ago(day * DAY + (i + 7) * HOUR), 'unit', 0, { cwd: '/work/fl4' })
      }
      const fact = await fail()
      expect(fact.value).toContain('3 of 5 steps failed (60%), the day before 3 of 5 (60%)')
      expect(fact.over).toBe(true)
      expect(fact.detail?.at(-1)).toContain('4 steps of lead branches before their merge are left out')
      expect(budgetFindings([fact])[0]?.figure).toBe(60)
    })

    test('a breach is held after a drop until the share is worse, never by an open throughput improvement', () => {
      const [finding] = budgetFindings([
        { project: 'sf', repo: 'sf', budget: 'fail', limit: '20%', value: '40.5%', over: true, figure: 40.5 },
      ])
      if (!finding) throw new Error('no finding')
      const dropped = (figure: number | null, outcome: 'dropped' | 'done' = 'dropped'): ClosedFinding => ({
        issue: 'issue_3469',
        loop: 'selfwatch',
        repo: 'sf',
        key: 'budget_breach:sf:fail',
        figure,
        verdict: null,
        outcome,
        filedAt: T0,
        closedAt: T0,
      })
      const held = (previous?: ClosedFinding) => failBreachHeld(finding, previous)
      expect(held()).toBeNull()
      expect(held(dropped(40.5))).toContain('issue_3469 was dropped at 40.5%')
      expect(held(dropped(30))).toBeNull()
      expect(held(dropped(null))).toBeNull()
      expect(held(dropped(50, 'done'))).toBeNull()
      expect(failBreachHeld({ ...finding, subject: 'sf:peak' }, dropped(40.5))).toBeNull()
    })
  })

  test('without check tiers the fast budget judges the full gate', async () => {
    for (const hours of [1, 2, 3]) {
      await step({ repo: 'flat', name: 'flat check', at: ago(hours * HOUR), ms: 120_000, peak: 100 })
    }
    const tiered = parseProject({ apiVersion: 'factory/v2', name: 'flat', budgets: { fast: '90s' } }, 'flat')
    if (!tiered.ok) throw new Error(tiered.message)
    const untiered = { project: 'flat', repo: 'flat', ...budgetsOf(tiered.project) }
    const [fact] = await readBudgetFacts(db.sql, { now: T0, budgets: [untiered] })
    expect(fact).toMatchObject({ over: true, value: 'the median of 3 check runs is 120s' })
    const [other] = await readBudgetFacts(db.sql, { now: T0, budgets: [{ ...untiered, fastTarget: 'check-fast' }] })
    expect(other?.over).toBe(false)
  })

  test('a fast budget is not told nothing measures it when the only recorded steps are muted', async () => {
    const tiered = parseProject(
      { apiVersion: 'factory/v2', name: 'free-planning-poker', budgets: { fast: '90s' } },
      'free-planning-poker',
    )
    if (!tiered.ok) throw new Error(tiered.message)
    const budgets = [{ project: 'free-planning-poker', repo: 'free-planning-poker', ...budgetsOf(tiered.project) }]
    await step({ repo: 'free-planning-poker', name: 'measure', at: ago(2 * HOUR), ms: 1000 })
    await step({ repo: 'free-planning-poker', name: 'measure', at: ago(30 * HOUR), ms: 1000 })
    await step({ repo: 'free-planning-poker', name: 'measure', at: ago(50 * HOUR), ms: 1000 })
    const [fact] = await readBudgetFacts(db.sql, { now: T0, budgets })
    expect(fact?.unmeasured).toBeFalsy()
    expect(fact).toMatchObject({ budget: 'fast', value: 'the median of 0 check runs is 0s' })
  })

  test('a fast budget with inner steps only and no gate run is told that nothing is measured', async () => {
    const tiered = parseProject({ apiVersion: 'factory/v2', name: 'inner', budgets: { fast: '90s' } }, 'inner')
    if (!tiered.ok) throw new Error(tiered.message)
    const budgets = [{ project: 'inner', repo: 'inner', ...budgetsOf(tiered.project) }]
    const read = () => readBudgetFacts(db.sql, { now: T0, budgets })
    await step({ repo: 'inner', name: 'inner test', at: ago(2 * HOUR), ms: 1000, peak: 100 })
    await step({ repo: 'inner', name: 'factory-7-1 inner test', at: ago(30 * HOUR), ms: 1000, peak: 100 })
    expect(budgetFindings(await read())).toEqual([])
    await step({ repo: 'inner', name: 'inner unit', at: ago(50 * HOUR), ms: 1000, peak: 100 })
    const found = budgetFindings(await read())
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ subject: 'inner:fast:unmeasured', repo: 'inner' })
    expect(found[0]?.title).toContain('nothing measures the fast budget of 90s')
    expect(found[0]?.context.slice(0, 2)).toEqual([
      'Nothing is measured: the last 7 days hold 3 recorded steps and none whose name ends in ` check`.',
      'Recorded instead: inner test, inner unit.',
    ])
    // a week the counting epoch cut proves no absence: the gate may have run before it
    expect(budgetFindings(await readBudgetFacts(db.sql, { now: T0, budgets, epoch: ago(72 * HOUR) }))).toEqual([])
    // one gate run in the week, however old, and the budget is measured
    await step({ repo: 'inner', name: 'inner check', at: ago(100 * HOUR), ms: 600_000, peak: 100 })
    expect(budgetFindings(await read())).toEqual([])
  })

  test('the fast budget judges the target checks.fast names', async () => {
    const changed = parseProject(
      { apiVersion: 'factory/v2', name: 'changed', budgets: { fast: '90s' }, checks: { fast: 'make check-changed' } },
      'changed',
    )
    if (!changed.ok) throw new Error(changed.message)
    const names = ['changed check-changed', 'factory-7-1 make check-changed', 'changed check-changed']
    for (const [i, name] of names.entries()) {
      await step({ repo: 'changed', name, at: ago((i + 1) * HOUR), ms: 120_000, peak: 100 })
    }
    await step({ repo: 'changed', name: 'changed check-fast', at: ago(HOUR), ms: 1000, peak: 100 })
    const facts = await readBudgetFacts(db.sql, {
      now: T0,
      budgets: [{ project: 'changed', repo: 'changed', ...budgetsOf(changed.project) }],
    })
    expect(facts).toMatchObject([{ over: true, value: 'the median of 3 check-changed runs is 120s' }])
    expect(facts[0]?.unmeasured).toBeUndefined()
  })

  test('a batch block gives a quick check five minutes unwritten; without checks.quick it gives none', () => {
    const batch = { changes: 10, after: '60m' }
    const withQuick = parseProject(
      { apiVersion: 'factory/v2', name: 'quick', checks: { fast: 'make check-fast', quick: 'make quick' }, batch },
      'quick',
    )
    const withoutQuick = parseProject({ apiVersion: 'factory/v2', name: 'plain', batch }, 'plain')
    if (!withQuick.ok || !withoutQuick.ok) throw new Error('the project files do not parse')
    expect(budgetsOf(withQuick.project)).toMatchObject({ fastTarget: 'quick', quick: true, fastMs: 300_000 })
    expect(budgetsOf(withoutQuick.project)).toMatchObject({ fastTarget: 'check', quick: false, fastMs: null })
  })

  test('a quick budget is judged from five runs, files quick_slow, and counts run time, not the wait for a place', async () => {
    const quick = parseProject(
      {
        apiVersion: 'factory/v2',
        name: 'quick',
        checks: { fast: 'make check-fast', quick: 'make quick' },
        batch: { changes: 10, after: '60m' },
      },
      'quick',
    )
    if (!quick.ok) throw new Error(quick.message)
    const budgets = [{ project: 'quick', repo: 'quick', ...budgetsOf(quick.project) }]
    const read = () => readBudgetFacts(db.sql, { now: T0, budgets })
    for (const i of [1, 2, 3, 4])
      await step({ repo: 'quick', name: 'quick quick', at: ago(i * HOUR), ms: 400_000, peak: 100 })
    expect(budgetFindings(await read())).toEqual([])
    expect(await read()).toMatchObject([{ quick: true, over: false }])
    await step({ repo: 'quick', name: 'quick quick', at: ago(5 * HOUR), ms: 400_000, peak: 100 })
    const found = budgetFindings(await read())
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ kind: 'quick_slow', subject: 'quick:quick', repo: 'quick' })
    expect(found[0]?.title).toContain('over its quick budget of 300s')
  })

  test('the quick budget counts run time: a run that waited for a place long is not over', async () => {
    const quick = parseProject(
      {
        apiVersion: 'factory/v2',
        name: 'waited',
        checks: { fast: 'make check-fast', quick: 'make quick' },
        batch: { changes: 10, after: '60m' },
      },
      'waited',
    )
    if (!quick.ok) throw new Error(quick.message)
    for (const i of [1, 2, 3, 4, 5]) {
      await step({ repo: 'waited', name: 'waited quick', at: ago(i * HOUR), ms: 60_000, wait: 900_000, peak: 100 })
    }
    const [fact] = await readBudgetFacts(db.sql, {
      now: T0,
      budgets: [{ project: 'waited', repo: 'waited', ...budgetsOf(quick.project) }],
    })
    expect(fact).toMatchObject({ over: false, value: 'the median of 5 quick runs is 60s' })
  })

  test('too few runs say nothing, and a budget left out is not judged', async () => {
    await step({ repo: 'few', name: 'few check-fast', at: ago(HOUR), ms: 600_000, peak: 100 })
    const facts = await readBudgetFacts(db.sql, {
      now: T0,
      budgets: [
        { project: 'few', repo: 'few', fastTarget: 'check-fast', fastMs: 90_000, peakMib: null, failShare: null },
        { project: 'none', repo: 'none', fastTarget: 'check-fast', fastMs: null, peakMib: null, failShare: null },
      ],
    })
    expect(facts.map((f) => [f.project, f.over])).toEqual([['few', false]])
  })
})

describe('the daily pass', () => {
  const issues: string[] = []
  const filedBodies: { title: string; text: string; repo: string }[] = []
  let counter = 0
  const file = async (body: { title: string; text: string; repo?: string; from: string }) => {
    counter++
    const id = `issue_${900 + counter}`
    issues.push(id)
    filedBodies.push({ title: body.title, text: body.text, repo: body.repo ?? '' })
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${body.repo ?? ''}, 'queued', 1)`
    await db.sql`INSERT INTO factory.intake_signals (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
      VALUES (${`sig_${counter}`}, ${`k_sig_${counter}`}, ${body.from}, 'request', 'factory', 'agent', ${body.repo ?? ''}, ${`fp_${counter}`}, ${body.title}, ${body.text.replaceAll('\n', ' ')}, ${now}, 'filed', ${id})`
    return ok({
      outcome: 'filed' as const,
      detail: 'filed' as never,
      issue: id as never,
      signal: `sig_${counter}`,
      reason: null,
    })
  }
  const deps = () => ({
    uow,
    clock,
    tenants: { project: 'dotfiles', budgetMib: 6144 },
    projects: async () =>
      ['alpha', 'beta', 'delta', 'software-factory'].map((project) => ({
        project,
        repo: project,
        peakMib: null as number | null,
      })),
    facts: (
      window: { from: Date; to: Date },
      options: { baseline: boolean; peakBudgetMib: ReadonlyMap<string, number> },
    ) => readWindowFacts(db.sql, { ...window, ...options }),
    fates: (ids: readonly string[]) => readIssueFates(db.sql, ids),
    file: file as never,
  })

  beforeAll(async () => {
    // alpha: 4 of 10 runs failed at 20 minutes: 80 slot-minutes
    for (let i = 0; i < 10; i++) {
      await step({ repo: 'alpha', at: ago((i + 1) * 10 * HOUR), ms: 20 * 60_000, exit: i < 4 ? 1 : 0 })
    }
    // delta: a check peaking at 4 GiB five days ago, fixed since: its newest days are within the budget
    for (let i = 0; i < 5; i++) await step({ repo: 'delta', at: ago(5 * DAY + i * HOUR), ms: 10 * 60_000, peak: 4096 })
    for (const hours of [5, 30]) await step({ repo: 'delta', at: ago(hours * HOUR), ms: 10 * 60_000, peak: 1000 })
    // beta: a full check peaking at 4 GiB, five runs of 10 minutes: 50 minutes over the default budget of 2 GiB
    for (let i = 0; i < 5; i++) await step({ repo: 'beta', at: ago((i + 1) * 12 * HOUR), ms: 10 * 60_000, peak: 4096 })
    // an Issue of gamma waited three hours for host memory: the wait is the factory's to cut
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_700', 'gamma', 'closed', 'done', 3)`
    await event('issue_700', 'filed', ago(30 * HOUR), { version: 1, to: 'queued' })
    await db.sql`INSERT INTO factory.queue_alone (issue_id, project, kind, message, from_at, to_at)
      VALUES ('issue_700', 'gamma', 'memory', 'the host is short of memory', ${ago(30 * HOUR)}, ${ago(27 * HOUR)})`
    // waits are counted since before the ranking window began
    await db.sql`INSERT INTO factory.queue_alone (issue_id, project, kind, message, from_at, to_at)
      VALUES ('issue_700', 'gamma', 'aim', 'the lead aim', ${ago(8 * DAY)}, ${ago(8 * DAY - HOUR)})`
  })

  test('files the largest cost of each project with its measured before, the target and the query', async () => {
    const pass = await throughputPass(deps())
    expect(pass.ok).toBe(true)
    if (!pass.ok) return
    expect(pass.value.filed.map((f) => [f.project, f.kpi, f.costMinutes])).toEqual([
      ['software-factory', 'queued_minutes', 180],
      ['beta', 'step_peak_mib', 50],
    ])
    expect(throughputSummary(pass.value)).toContain('filed 2')
    const rows =
      await db.sql`SELECT repo AS project, class AS kpi, figure::float8 AS before, target::float8, verdict, shipped_at, issue_id, unit
        FROM factory.loop_findings WHERE loop = 'throughput' ORDER BY repo`
    expect(
      rows.map((r: { project: string; before: number; target: number; verdict: string | null }) => [
        r.project,
        r.before,
        r.target,
        r.verdict,
      ]),
    ).toEqual([
      ['beta', 4096, 2048, null],
      ['software-factory', 25.7, 12.9, null],
    ])
    expect(rows.every((r: { issue_id: string | null; unit: string }) => r.issue_id !== null && r.unit.length > 0)).toBe(
      true,
    )
    const beta = filedBodies.find((b) => b.repo === 'beta')
    expect(beta?.text).toContain('Measured before: 4096 MiB')
    expect(beta?.text).toContain('Target: 2048 MiB')
    expect(beta?.text).toContain('Query: ')
    // the ledger row carries the figure and no marker is in the text
    expect(beta?.text).not.toContain('Retro:')
    // alpha's 80 failed slot-minutes are no finding any more; the one an earlier release filed stays in the ledger
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_99101', 'alpha', 'queued', NULL, 1)`
    await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, figure, target, direction, unit, cost_minutes, signal_id)
      VALUES ('issue_99101', 'throughput', 'alpha', 'failed_run_minutes', 'failed_run_minutes:*', ${T0}, 11.4, 5.7, 'down', 'slot-minutes/day', 80, 'sig_99101')`
  })

  test('a cost the newest days already left behind is not filed, though it sits in the 7-day total', async () => {
    const [row] =
      await db.sql`SELECT count(*)::int AS n FROM factory.loop_findings WHERE loop = 'throughput' AND repo = 'delta'`
    expect(row?.n).toBe(0)
    expect(
      rankCandidates(
        await readWindowFacts(db.sql, { from: ago(7 * DAY), to: T0, baseline: false, peakBudgetMib: new Map() }),
      ).map((c) => c.project),
    ).toContain('delta')
  })

  test('a second pass the same day files nothing: each project has an improvement open', async () => {
    const before = filedBodies.length
    const pass = await throughputPass(deps())
    expect(pass.ok && pass.value.filed).toEqual([])
    expect(pass.ok && pass.value.held.toSorted()).toEqual(['alpha', 'beta', 'software-factory'])
    expect(filedBodies.length).toBe(before)
  })

  test('a KPI the finder gate has muted files nothing in any project, though its cost ranks', async () => {
    now = T0
    for (let i = 0; i < 10; i++) {
      await step({ repo: 'omega', at: ago((i + 1) * 10 * HOUR), ms: 10 * 60_000, peak: 4096 })
    }
    // three Issues of the KPI closed dropped in other projects: its finder is muted
    for (const n of [801, 802, 803]) {
      const id = `issue_${n}`
      await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'zeta', 'closed', 'dropped', 2)`
      await event(id, 'filed', ago(5 * DAY), { version: 1, to: 'queued' })
      await event(id, 'closed', ago(DAY), { version: 2, to: 'closed', outcome: 'dropped' })
      await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, figure, target, direction, unit, cost_minutes)
        VALUES (${id}, 'throughput', 'zeta', 'step_peak_mib', ${`step_peak_mib:zeta${n}`}, ${ago(5 * DAY)}, 4000, 2048, 'down', 'MiB', 80)`
    }
    const before = filedBodies.length
    const pass = await throughputPass({
      ...deps(),
      projects: async () => [{ project: 'omega', repo: 'omega', peakMib: null }],
    })
    expect(pass.ok && pass.value.filed).toEqual([])
    expect(filedBodies.length).toBe(before)
    // the same cost ranks: only the gate holds it back
    const ranked = rankCandidates(
      await readWindowFacts(db.sql, { from: ago(7 * DAY), to: T0, baseline: false, peakBudgetMib: new Map() }),
    )
    expect(ranked.map((c) => [c.project, c.kpi])).toContainEqual(['omega', 'step_peak_mib'])
    // the later tests read the step finder unmuted
    await db.sql`DELETE FROM factory.loop_findings WHERE repo = 'zeta'`
    await db.sql`DELETE FROM factory.step_costs WHERE repo = 'omega'`
  })

  test('the ledger marks a ship, and reads the after three days past it: moved, or flat and filed again', async () => {
    const rows = await db.sql`SELECT repo AS project, issue_id FROM factory.loop_findings WHERE loop = 'throughput'`
    const issueOf = (project: string): string => rows.find((r: { project: string }) => r.project === project).issue_id
    const shipAt = new Date(T0.getTime() + HOUR)
    let version = 10
    for (const project of ['alpha', 'beta']) {
      const id = issueOf(project)
      await event(id, 'shipped', shipAt, { version: version++, to: 'watching' })
      await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = ${id}`
    }
    // the queue finding's Issue closed without a ship
    await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'dropped' WHERE id = ${issueOf('software-factory')}`
    // the three days after the ship: alpha's runs all passed, beta's step still peaks at 4 GiB
    for (let i = 0; i < 4; i++)
      await step({ repo: 'alpha', at: new Date(shipAt.getTime() + (i + 1) * 10 * HOUR), ms: 20 * 60_000 })
    for (let i = 0; i < 4; i++) {
      await step({ repo: 'beta', at: new Date(shipAt.getTime() + (i + 1) * 10 * HOUR), ms: 10 * 60_000, peak: 4096 })
    }

    now = new Date(T0.getTime() + 2 * HOUR)
    const marked = await throughputPass(deps())
    expect(marked.ok && marked.value.ledger.map((l) => [l.project, l.status]).toSorted()).toEqual([
      ['alpha', 'shipped'],
      ['beta', 'shipped'],
      ['software-factory', 'dropped'],
    ])

    // not yet three days: nothing is read
    now = new Date(T0.getTime() + 2 * DAY)
    const early = await throughputPass(deps())
    expect(early.ok && early.value.ledger).toEqual([])

    // three days and an hour past the ship
    now = new Date(shipAt.getTime() + 3 * DAY + HOUR)
    const before = filedBodies.length
    const read = await throughputPass(deps())
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.value.ledger.map((l) => [l.project, l.status, l.before, l.after]).toSorted()).toEqual([
      ['alpha', 'moved', 11.4, 0],
      ['beta', 'flat', 4096, 4096],
    ])
    const stored =
      await db.sql`SELECT repo AS project, verdict, measured::float8, measured_at, shipped_at FROM factory.loop_findings WHERE loop = 'throughput' AND verdict IN ('moved', 'flat') ORDER BY repo`
    expect(
      stored.every(
        (r: { measured_at: Date | null; shipped_at: Date | null }) => r.measured_at !== null && r.shipped_at !== null,
      ),
    ).toBe(true)

    // beta's finding did not move: it is ranked again and filed with the earlier attempt named; alpha's moved and is left
    expect(read.value.filed.map((f) => [f.project, f.kpi])).toContainEqual(['beta', 'step_peak_mib'])
    expect(read.value.filed.map((f) => f.project)).not.toContain('alpha')
    const again = filedBodies.slice(before).find((b) => b.repo === 'beta')
    expect(again?.text).toContain('Comes back: an earlier improvement')
    expect(again?.text).toContain('did not move from 4096')
    // only the runs since the ship were counted, and the finding lists them
    expect(again?.text).toContain('when the last fix of this figure')
    expect(again?.text).toContain('(90th percentile of 4 runs)')
    // the query reads the same window as the figure: the three days and an hour since the ship
    expect(again?.text).toContain('factory read throughput --hours 73 ')
    expect(again?.text).toContain('Runs over the budget, largest peak first:')
    expect(again?.text).toContain('beta check, peak 4096 MiB, 10 min, exit 0')
    const [reopened] =
      await db.sql`SELECT reopens FROM factory.loop_findings WHERE loop = 'throughput' AND repo = 'beta' AND verdict IS NULL AND shipped_at IS NULL`
    expect(reopened?.reopens).toBe(issueOf('beta'))
  })

  test('a queue finding filed before waits counted as held alone is unmeasured, never moved by the counting', async () => {
    // filed against every memory wait; the first stretch held alone begins after it, and none follows the ship
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_950', 'sigma', 'closed', 'done', 3)`
    await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, figure, target, direction, unit, cost_minutes, shipped_at)
      VALUES ('issue_950', 'throughput', 'sigma', 'queued_minutes', 'queued_minutes:memory', ${ago(9 * DAY)}, 500, 250, 'down', 'minutes/day', 3500, ${ago(35 * HOUR)})`
    now = new Date(T0.getTime() + 3 * DAY)
    const read = await throughputPass(deps())
    expect(read.ok && read.value.ledger.filter((l) => l.project === 'sigma').map((l) => [l.status, l.after])).toEqual([
      ['unmeasured', null],
    ])
  })

  test('a step of another tier whose runs all predate the shipped fix is not filed', async () => {
    const [open] =
      await db.sql`SELECT issue_id FROM factory.loop_findings WHERE loop = 'throughput' AND repo = 'beta' AND verdict IS NULL AND shipped_at IS NULL`
    for (let i = 0; i < 4; i++) {
      await step({
        repo: 'beta',
        name: 'beta e2e',
        at: new Date(now.getTime() - (i + 1) * HOUR),
        ms: 600_000,
        peak: 5000,
      })
    }
    const shipAt = new Date(now.getTime() - HOUR / 2)
    await event(open.issue_id, 'shipped', shipAt, { version: 30, to: 'watching' })
    // one run since the fix is no percentile
    await step({ repo: 'beta', name: 'beta e2e', at: new Date(now.getTime() - HOUR / 4), ms: 600_000, peak: 5000 })
    const before = filedBodies.length
    const pass = await throughputPass(deps())
    expect(pass.ok && pass.value.filed.map((f) => f.project)).not.toContain('beta')
    expect(filedBodies.slice(before).map((b) => b.repo)).not.toContain('beta')
  })

  test('the weekly retro’s ledger carries the loop’s own after as a clean window', async () => {
    const retro = await readRetro(db.sql, { checkReadTimeoutMs: 60_000, now, days: 7 })
    const alpha = retro.ledger.find((e) => e.kpi === 'failed_run_minutes')
    expect(alpha).toMatchObject({ before: 11.4, now: 0, measured: 'after', moved: 'better' })
  })

  test('the loop runs once a day, and off when the tick is off', () => {
    expect(loadLoopSettings({}).intervalMs.throughput).toBe(24 * HOUR)
    expect(loadLoopSettings({ FACTORY_TICK_MS: '0' }).intervalMs.throughput).toBe(0)
    expect(loadLoopSettings({ FACTORY_LOOP_THROUGHPUT_MS: '60000' }).intervalMs.throughput).toBe(60_000)
  })
})

describe('standing memory of the tenant class', () => {
  const tenants = (over: Partial<WindowFacts['tenants']> = {}): WindowFacts => ({
    days: 7,
    runs: [],
    perIssue: [],
    steps: [],
    processes: [],
    waits: [],
    tenants: { hours: 168, classMib: 0, members: [], day: [], ...over },
    keptHome: [],
  })
  const policy = { project: 'dotfiles', budgetMib: 6144 }

  test('a class over its budget is one finding naming the three largest tenants; the excess is slot-minutes', () => {
    const ranked = rankCandidates(
      tenants({
        classMib: 16_896,
        members: [
          { tenant: 'vm:colima', mib: 5632 },
          { tenant: 'vm:docker', mib: 4096 },
          { tenant: 'postgres', mib: 2048 },
          { tenant: 'small', mib: 512 },
        ],
      }),
      policy,
    )
    expect(ranked).toHaveLength(1)
    const [finding] = ranked
    expect(finding).toMatchObject({
      project: 'dotfiles',
      kpi: 'tenant_class_mib',
      subject: '*',
      value: 16_896,
      target: 6144,
    })
    expect(finding?.label).toContain('vm:colima 5.5 GiB, vm:docker 4 GiB, postgres 2 GiB')
    expect(finding?.label).not.toContain('small')
    // 10752 MiB over, in slots of 2048 MiB, held for the 7 days
    expect(finding?.costMinutes).toBe((10_752 / 2048) * 7 * 1440)
    expect(rankCandidates(tenants({ classMib: 6144, members: [{ tenant: 'vm:colima', mib: 6144 }] }), policy)).toEqual(
      [],
    )
  })

  test('a tenant 1 GiB above its own median is a finding; a short past, a smaller rise and no policy are not', () => {
    const day = [
      { tenant: 'svc.grower', mib: 6656, medianMib: 5632 },
      { tenant: 'svc.steady', mib: 4000, medianMib: 3500 },
      { tenant: 'new', mib: 3000, medianMib: null },
    ]
    const ranked = rankCandidates(tenants({ day }), policy)
    expect(ranked.map((c) => [c.kpi, c.subject, c.value, c.target, c.costMinutes])).toEqual([
      ['tenant_growth_mib', 'svc.grower', 6656, 5632, (1024 / 2048) * 24 * 60],
    ])
    expect(rankCandidates(tenants({ day }))).toEqual([])
  })

  test('a VM that ran filling up to a raised ceiling is no growth; a VM that was not there is', () => {
    const day = [
      // the measured case: the ceiling raised from 2.5 to 4 GiB
      { tenant: 'vm:colima', mib: 3944, medianMib: 2693 },
      { tenant: 'vm:second', mib: 2048, medianMib: 0 },
    ]
    expect(rankCandidates(tenants({ day }), policy).map((c) => c.subject)).toEqual(['vm:second'])
  })

  test('the after is the same figure over another window; a window with no reading has none', () => {
    const window = tenants({ classMib: 9000, members: [{ tenant: 'vm:colima', mib: 5632 }] })
    expect(figureOf(window, { project: 'dotfiles', kpi: 'tenant_class_mib', subject: '*' })).toBe(9000)
    expect(figureOf(window, { project: 'dotfiles', kpi: 'tenant_growth_mib', subject: 'vm:colima' })).toBe(5632)
    expect(figureOf(window, { project: 'dotfiles', kpi: 'tenant_growth_mib', subject: 'vm:gone' })).toBe(0)
    const empty = tenants({ hours: 0 })
    expect(figureOf(empty, { project: 'dotfiles', kpi: 'tenant_class_mib', subject: '*' })).toBeNull()
  })

  describe('seeded rollups', () => {
    const T1 = new Date('2026-11-14T03:00:00Z')
    const hoursBack = (n: number): Date => new Date(T1.getTime() - n * HOUR)
    const filed: { title: string; text: string; repo: string }[] = []
    let n = 0
    const file = async (body: { title: string; text: string; repo?: string }) => {
      n++
      filed.push({ title: body.title, text: body.text, repo: body.repo ?? '' })
      const issue = `issue_${1500 + n}`
      await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, ${body.repo ?? ''}, 'queued', 1)`
      await db.sql`INSERT INTO factory.intake_signals (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
        VALUES (${`sig_t${n}`}, ${`k_sig_t${n}`}, 'agent', 'request', 'factory', 'agent', ${body.repo ?? ''}, ${`fpt_${n}`}, ${body.title}, ${body.text.replaceAll('\n', ' ')}, ${T1}, 'filed', ${issue})`
      return ok({
        outcome: 'filed' as const,
        detail: 'filed' as never,
        issue: issue as never,
        signal: `sig_t${n}`,
        reason: null,
      })
    }
    const deps = (project: string, budgetMib: number) => ({
      uow,
      clock: { now: () => T1 },
      tenants: { project, budgetMib },
      projects: async () => [{ project, repo: project, peakMib: null as number | null }],
      facts: (
        window: { from: Date; to: Date },
        options: { baseline: boolean; peakBudgetMib: ReadonlyMap<string, number> },
      ) => readWindowFacts(db.sql, { ...window, ...options }),
      fates: (ids: readonly string[]) => readIssueFates(db.sql, ids),
      file: file as never,
    })
    const facts = (to: Date, days: number) =>
      readWindowFacts(db.sql, {
        from: new Date(to.getTime() - days * DAY),
        to,
        baseline: true,
        peakBudgetMib: new Map(),
      })

    beforeAll(async () => {
      // 15 days of complete hours: colima 5632 MiB, docker 4000, postgres 2100, a small one 500; the newest 24 hours colima holds 1500 more
      const rows: Record<string, unknown>[] = []
      for (let back = 1; back <= 15 * 24; back++) {
        const hour = new Date(hoursBack(back))
        for (const [tenant, base] of [
          ['vm:colima', 5632 + (back <= 24 ? 1500 : 0)],
          ['vm:docker', 4000],
          ['homebrew.mxcl.postgresql', 2100 + (back <= 24 ? 1500 : 0)],
          ['svc.small', 500],
        ] as const) {
          rows.push({
            hour,
            class: 'tenant',
            repo: '',
            tenant,
            mib_minutes: base * 60,
            peak_mib: base,
            cpu_seconds: 0,
            minutes: 60,
          })
        }
      }
      await db.sql`INSERT INTO factory.host_class_hours ${db.sql(rows)}`
    })

    test('the window reads the class mean, each tenant and the median of the 14 days before the newest day', async () => {
      const read = (await facts(T1, 7)).tenants
      expect(read.hours).toBe(168)
      // colima and postgres: six days at their base and one 1500 above
      expect(read.members.map((m) => [m.tenant, m.mib])).toEqual([
        ['vm:colima', 5846],
        ['vm:docker', 4000],
        ['homebrew.mxcl.postgresql', 2314],
        ['svc.small', 500],
      ])
      expect(read.classMib).toBe(12_660)
      expect(read.day.find((d) => d.tenant === 'vm:colima')).toEqual({
        tenant: 'vm:colima',
        mib: 7132,
        medianMib: 5632,
      })
      expect(read.day.find((d) => d.tenant === 'svc.small')).toEqual({ tenant: 'svc.small', mib: 500, medianMib: 500 })
      // too short a past: three days of rollups say nothing about growth
      const early = (await facts(new Date(T1.getTime() - 12 * DAY), 1)).tenants
      expect(early.day.every((d) => d.medianMib === null)).toBe(true)
    })

    test('the class over its budget is filed once, on the owner of the host configuration, until its Issue ships', async () => {
      const pass = await throughputPass(deps('dotfiles', 6144))
      expect(pass.ok && pass.value.filed.map((f) => [f.project, f.kpi, f.subject])).toEqual([
        ['dotfiles', 'tenant_class_mib', '*'],
      ])
      const body = filed.find((f) => f.repo === 'dotfiles')
      expect(body?.text).toContain('vm:colima 5.7 GiB, vm:docker 3.9 GiB, homebrew.mxcl.postgresql 2.3 GiB')
      expect(body?.text).toContain('Measured before: 12660 MiB')
      const again = await throughputPass(deps('dotfiles', 6144))
      expect(again.ok && again.value.filed).toEqual([])
      expect(again.ok && again.value.held).toEqual(['dotfiles'])
    })

    test('a tenant that grew is filed with no budget set, once, and a project that is not followed is named', async () => {
      const pass = await throughputPass(deps('hostcfg', 1_000_000))
      expect(pass.ok && pass.value.filed.map((f) => [f.project, f.kpi, f.subject, f.costMinutes])).toEqual([
        ['hostcfg', 'tenant_growth_mib', 'homebrew.mxcl.postgresql', 1054.7],
      ])
      const again = await throughputPass(deps('hostcfg', 1_000_000))
      expect(again.ok && again.value.filed).toEqual([])
      const unfollowed = await throughputPass({
        ...deps('hostcfg', 6144),
        tenants: { project: 'elsewhere', budgetMib: 6144 },
      })
      expect(unfollowed.ok && unfollowed.value.notes).toEqual([
        'standing memory not filed: elsewhere is not a followed project',
      ])
    })
  })
})

describe('slot-minutes per closed Issue and the steps it counts', () => {
  let n = 0
  const closedAt = async (repo: string, at: Date) => {
    const id = `issue_${2000 + ++n}`
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, ${repo}, 'closed', 'done', 2)`
    await event(id, 'closed', at, { version: 2, to: 'closed', outcome: 'done' })
  }
  /** noon, so a day's steps and Issues stay in one day */
  const daysAgo = (days: number): Date => ago(days * DAY - 9 * HOUR)
  /** one day of a repo: two Issues closed, a one-minute step each, and `fast` five-minute `check-fast` steps */
  const day = async (repo: string, days: number, fast: number, name = `${repo} check-fast`) => {
    for (let i = 0; i < 2; i++) {
      await closedAt(repo, daysAgo(days))
      await step({ repo, name: `${repo} unit`, at: daysAgo(days), ms: 60_000 })
    }
    for (let i = 0; i < fast; i++) await step({ repo, name, at: daysAgo(days), ms: 5 * 60_000 })
  }
  const read = async (repo: string, options: { from: Date; to?: Date; comparedFrom?: Date; baseline?: boolean }) => {
    const facts = await readWindowFacts(db.sql, {
      to: T0,
      baseline: true,
      peakBudgetMib: new Map(),
      ...options,
    })
    return {
      perIssue: facts.perIssue.find((p) => p.project === repo),
      ranked: rankCandidates(facts).filter((c) => c.project === repo && c.kpi === 'slot_minutes_per_issue'),
    }
  }

  test('a repo that starts slotting its whole fast check gets no finding from that', async () => {
    for (let d = 8; d <= 20; d++) await day('starts', d, 0)
    // one run by hand in the baseline is no record of it
    await step({ repo: 'starts', name: 'starts make check-fast', at: daysAgo(12), ms: 1000 })
    for (let d = 1; d <= 6; d++) await day('starts', d, 6)
    const { perIssue, ranked } = await read('starts', { from: ago(7 * DAY) })
    expect(perIssue).toMatchObject({ minutes: 12, closed: 12, baselineMedian: 1, leftOutMinutes: 180 })
    expect(ranked).toEqual([])
  })

  test('a step the baseline does not hold is left out, so a suite that moves into a slot files nothing', async () => {
    for (let d = 8; d <= 20; d++) await day('slotmove', d, 0)
    for (let d = 1; d <= 6; d++) {
      await day('slotmove', d, 0)
      await step({ repo: 'slotmove', name: 'slotmove make test', at: daysAgo(d), ms: 10 * 60_000 })
    }
    const { perIssue, ranked } = await read('slotmove', { from: ago(7 * DAY) })
    expect(perIssue).toMatchObject({ minutes: 12, closed: 12, baselineMedian: 1, leftOutMinutes: 60 })
    expect(ranked).toEqual([])
  })

  test('a step its repo mutes is in neither the minutes nor the baseline', async () => {
    for (let d = 8; d <= 20; d++) {
      await day('free-planning-poker', d, 0)
      await step({ repo: 'free-planning-poker', name: 'measure', at: daysAgo(d), ms: 30 * 60_000 })
    }
    for (let d = 1; d <= 6; d++) {
      await day('free-planning-poker', d, 0)
      await step({ repo: 'free-planning-poker', name: 'measure', at: daysAgo(d), ms: 30 * 60_000 })
    }
    const { perIssue } = await read('free-planning-poker', { from: ago(7 * DAY) })
    expect(perIssue).toMatchObject({ minutes: 12, closed: 12, baselineMedian: 1, leftOutMinutes: 0 })
  })

  test('one 10 minute one-off step over otherwise flat steps files nothing', async () => {
    for (let d = 1; d <= 20; d++) await day('oneoff', d, 0)
    await step({ repo: 'oneoff', name: 'oneoff writes test', at: daysAgo(2), ms: 10 * 60_000 })
    const { perIssue, ranked } = await read('oneoff', { from: ago(7 * DAY) })
    expect(perIssue).toMatchObject({ leftOutMinutes: 10, leftOutSteps: [{ name: 'oneoff writes test', minutes: 10 }] })
    expect(ranked).toEqual([])
  })

  test('a step the baseline holds counts, and the query names no left-out minutes', async () => {
    for (let d = 8; d <= 20; d++) {
      await day('sidestep', d, 0)
      await step({ repo: 'sidestep', name: 'sidestep e2e', at: daysAgo(d), ms: 10 * 60_000 })
    }
    for (let d = 1; d <= 6; d++) {
      await day('sidestep', d, 0)
      await step({ repo: 'sidestep', name: 'sidestep e2e', at: daysAgo(d), ms: 30 * 60_000 })
    }
    const [found] = (await read('sidestep', { from: ago(7 * DAY) })).ranked
    expect(found).toMatchObject({ value: 16, target: 6 })
    expect(found?.query).not.toContain('leaves out')
  })

  test('a one-off step in the baseline is not in its median', async () => {
    for (let d = 8; d <= 11; d++) await day('steadybase', d, 0)
    for (const d of [10, 11]) {
      await step({ repo: 'steadybase', name: 'steadybase writes test', at: daysAgo(d), ms: 30 * 60_000 })
    }
    for (let d = 1; d <= 6; d++) await day('steadybase', d, 0)
    const { perIssue } = await read('steadybase', { from: ago(7 * DAY) })
    expect(perIssue).toMatchObject({ baselineMedian: 1 })
  })

  test('a baseline that holds them counts them, and compares with its days that do', async () => {
    // nine days before the repo slotted its fast check, four after: the median is of the four
    for (let d = 12; d <= 20; d++) await day('since', d, 0)
    for (let d = 8; d <= 11; d++) await day('since', d, 1)
    for (let d = 1; d <= 6; d++) await day('since', d, 2)
    const { perIssue, ranked } = await read('since', { from: ago(7 * DAY) })
    expect(perIssue).toMatchObject({ minutes: 72, closed: 12, baselineMedian: 3.5, leftOutMinutes: 0 })
    expect(ranked).toHaveLength(1)
  })

  test('a later read counts what the ranking window it is compared with counted', async () => {
    for (let d = 8; d <= 20; d++) await day('after', d, 0)
    for (let d = 1; d <= 6; d++) await day('after', d, 1)
    // a ledger read of the last 3 days: its own 14 days before hold check-fast, the ranking's before did not
    const own = await read('after', { from: ago(3 * DAY), baseline: false })
    expect(own.perIssue).toMatchObject({ minutes: 21, closed: 6, leftOutMinutes: 0 })
    const compared = await read('after', { from: ago(3 * DAY), comparedFrom: ago(7 * DAY), baseline: false })
    expect(compared.perIssue).toMatchObject({ minutes: 6, closed: 6, leftOutMinutes: 15 })
  })
})

describe('step peaks count the default gate only', () => {
  test('a maintenance branch run leaves the peak; master, a lead branch and an unrecorded branch stay', async () => {
    const at = (h: number) => ago(h * HOUR)
    await step({ repo: 'pk', at: at(1), ms: 60_000, peak: 1000, branch: 'master' })
    await step({ repo: 'pk', at: at(2), ms: 60_000, peak: 1100, branch: 'factory/12-1' })
    await step({ repo: 'pk', at: at(3), ms: 60_000, peak: 900 })
    // the frozen branch's gate is the largest: its Makefile and stack differ from the default's
    await step({ repo: 'pk', at: at(4), ms: 60_000, peak: 2600, branch: 'v1' })
    const facts = await readWindowFacts(db.sql, { from: ago(DAY), to: T0, baseline: false, peakBudgetMib: new Map() })
    expect(facts.steps.find((s) => s.project === 'pk' && s.tier === 'full')).toMatchObject({
      runs: 3,
      peakP90Mib: 1080,
    })
    // the run still counts as slot time: the host spent it
    expect(facts.runs.find((r) => r.project === 'pk')).toMatchObject({ runs: 4 })
  })

  test('a step whose runs all come from one Issue leaves the peak; two Issues keep it, and a check tier stays', async () => {
    const at = (h: number) => ago(h * HOUR)
    await step({
      repo: 'one',
      name: 'factory-5000-1 one chain stress',
      at: at(1),
      ms: 60_000,
      peak: 4000,
      branch: 'factory/5000-1',
    })
    await step({ repo: 'one', name: 'one chain stress', at: at(2), ms: 60_000, peak: 4000, branch: 'factory/5000-2' })
    await step({ repo: 'one', name: 'one check-fast', at: at(3), ms: 60_000, peak: 4000, branch: 'factory/5000-1' })
    await step({ repo: 'two', name: 'two chain stress', at: at(1), ms: 60_000, peak: 4000, branch: 'factory/6000-1' })
    await step({ repo: 'two', name: 'two chain stress', at: at(2), ms: 60_000, peak: 4000, branch: 'factory/6001-1' })
    const facts = await readWindowFacts(db.sql, { from: ago(DAY), to: T0, baseline: false, peakBudgetMib: new Map() })
    const mine = facts.steps.filter((s) => s.project === 'one' || s.project === 'two')
    expect(mine.map((s) => [s.project, s.tier]).toSorted()).toEqual([
      ['one', 'fast'],
      ['two', 'stress'],
    ])
  })

  test('the peak budget names the default gate largest step', async () => {
    await step({ repo: 'pb', at: ago(HOUR), ms: 60_000, peak: 1000, branch: 'master' })
    await step({ repo: 'pb', at: ago(2 * HOUR), ms: 60_000, peak: 2600, branch: 'v1' })
    const facts = await readBudgetFacts(db.sql, {
      now: T0,
      budgets: [{ project: 'pb', repo: 'pb', fastMs: null, fastTarget: 'check-fast', peakMib: 2048, failShare: null }],
    })
    expect(facts.find((f) => f.budget === 'peak')).toMatchObject({
      over: false,
      value: expect.stringMatching(
        /^the largest step peaked at 1000 MiB: `pb check` on mini, branch master, commit not recorded, at /,
      ),
    })
  })

  test('the peak budget counts a one-off ad-hoc step of one Issue no more than the ranking does', async () => {
    const peakOf = async (repo: string) => {
      const facts = await readBudgetFacts(db.sql, {
        now: T0,
        budgets: [{ project: repo, repo, fastMs: null, fastTarget: 'check-fast', peakMib: 2048, failShare: null }],
      })
      return facts.find((f) => f.budget === 'peak')
    }
    await step({ repo: 'adhoc', at: ago(HOUR), ms: 60_000, peak: 1000, branch: 'master' })
    await step({ repo: 'adhoc', name: 'adhoc measure', at: ago(HOUR), ms: 60_000, peak: 4000, branch: 'factory/70-1' })
    expect(await peakOf('adhoc')).toMatchObject({ over: false, value: expect.stringContaining('`adhoc check`') })
    // a second session three days earlier: the step recurs, so its run of today counts
    await step({ repo: 'adhoc', name: 'adhoc measure', at: ago(3 * DAY), ms: 60_000, peak: 10, branch: 'factory/71-1' })
    expect(await peakOf('adhoc')).toMatchObject({
      over: true,
      value: expect.stringContaining('4000 MiB: `adhoc measure` on mini, branch factory/70-1'),
    })
  })
})

describe('a step tier the recent days no longer run', () => {
  test('its old peak is not asked for again; the recent window reads the tier as run nowhere', async () => {
    await step({ repo: 'gone', name: 'gone check', at: ago(5 * DAY), ms: 60_000, peak: 4000 })
    await step({ repo: 'gone', name: 'gone browsers', at: ago(HOUR), ms: 60_000, peak: 500 })
    const ranked = rankCandidates(
      await readWindowFacts(db.sql, { from: ago(7 * DAY), to: T0, baseline: false, peakBudgetMib: new Map() }),
    )
    const candidate = ranked.find((c) => c.kpi === 'step_peak_mib' && c.project === 'gone')
    if (!candidate) throw new Error('no step_peak_mib candidate for the old tier')
    expect(candidate.subject).toBe('full')
    const recent = await readWindowFacts(db.sql, {
      from: ago(3 * DAY),
      to: T0,
      baseline: false,
      peakBudgetMib: new Map(),
    })
    expect(recent.tierRuns).toContainEqual({ project: 'gone', tier: 'browsers', runs: 1 })
    expect(alreadyAtTarget(recent, candidate)).toBe(true)
  })
})

describe('a step its repo says is no step', () => {
  test('is muted from the peak budget of that repo, and counts in another repo', async () => {
    const budget = (project: string) => ({
      project,
      repo: project,
      fastTarget: 'check-fast',
      fastMs: null,
      peakMib: 2048,
      failShare: null,
    })
    await step({
      repo: 'free-planning-poker',
      name: 'measure',
      at: ago(HOUR),
      ms: 60_000,
      peak: 2829,
      branch: 'factory/72-1',
    })
    await step({
      repo: 'free-planning-poker',
      name: 'measure',
      at: ago(3 * DAY),
      ms: 60_000,
      peak: 2100,
      branch: 'factory/73-1',
    })
    await step({ repo: 'other-repo', name: 'measure', at: ago(HOUR), ms: 60_000, peak: 2829, branch: 'factory/72-1' })
    await step({ repo: 'other-repo', name: 'measure', at: ago(3 * DAY), ms: 60_000, peak: 10, branch: 'factory/73-1' })
    const [muted] = await readBudgetFacts(db.sql, { now: T0, budgets: [budget('free-planning-poker')] })
    expect(muted).toMatchObject({ over: false, value: 'no counted step recorded a peak' })
    const [counted] = await readBudgetFacts(db.sql, { now: T0, budgets: [budget('other-repo')] })
    expect(counted).toMatchObject({ over: true, value: expect.stringContaining('2829 MiB: `measure`') })
  })
})

describe('a fast budget measured only on a maintenance branch', () => {
  test('is unmeasured: the default branch recorded no run of it', async () => {
    for (let i = 0; i < 20; i++) {
      await step({ repo: 'ub', name: 'ub check-fast', at: ago((i + 1) * HOUR), ms: 1000, branch: 'v1' })
      await step({ repo: 'ub', name: 'ub check', at: ago((i + 1) * HOUR), ms: 1000, branch: 'master' })
    }
    const [fact] = await readBudgetFacts(db.sql, {
      now: T0,
      budgets: [
        { project: 'ub', repo: 'ub', fastTarget: 'check-fast', fastMs: 90_000, peakMib: null, failShare: null },
      ],
    })
    expect(fact?.unmeasured).toBe(true)
  })
})

describe('the Throughput Engineer review', () => {
  type Packet = WorkflowRequest<'throughputReview'>
  const BRIEF = 'apps/server/src/domains/leads/brief.ts'
  const filedBodies: { title: string; text: string; repo: string }[] = []
  let counter = 0
  const file = async (body: { title: string; text: string; repo?: string; from: string }) => {
    counter++
    const id = `issue_${1900 + counter}`
    filedBodies.push({ title: body.title, text: body.text, repo: body.repo ?? '' })
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${body.repo ?? ''}, 'queued', 1)`
    await db.sql`INSERT INTO factory.intake_signals (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
      VALUES (${`rsig_${counter}`}, ${`k_rsig_${counter}`}, ${body.from}, 'request', 'factory', 'agent', ${body.repo ?? ''}, ${`rfp_${counter}`}, ${body.title}, ${body.text.replaceAll('\n', ' ')}, ${now}, 'filed', ${id})`
    return ok({
      outcome: 'filed' as const,
      detail: 'filed' as never,
      issue: id as never,
      signal: `rsig_${counter}`,
      reason: null,
    })
  }

  /** A fake agw: records every call and answers from `answer` (a failure when it is null). */
  function fake(answer: ((packet: Packet) => unknown) | null) {
    const calls: { name: string; packet: Packet; key: string }[] = []
    const port: AgwPort = {
      run: async (name, request, key) => {
        calls.push({ name, packet: request as Packet, key })
        if (answer === null) return err(portError('gone', 'agw factory-throughput exited 1: no'))
        return ok(answer(request as Packet) as never)
      },
    }
    return { calls, port }
  }

  const reviewDeps = (
    agw: AgwPort,
    over: { projects?: string[]; deploys?: { commit: string; at: Date; paths: string[] }[] } = {},
  ): ThroughputDeps => ({
    uow,
    clock,
    tenants: { project: 'dotfiles', budgetMib: 6144 },
    projects: async () => (over.projects ?? ['rev-a']).map((project) => ({ project, repo: project, peakMib: null })),
    facts: (window, options) => readWindowFacts(db.sql, { ...window, ...options }),
    fates: (ids) => readIssueFates(db.sql, ids),
    file: file as never,
    review: {
      agw,
      checker: {
        withCheckout: async (repo, _ref, use) =>
          ok(await use({ path: `/work/${repo}`, ref: 'abc1234', source: `/src/${repo}` })),
      },
      factory: 'software-factory',
      deploys: async () => ok(over.deploys ?? []),
      retryMs: 6 * HOUR,
    },
  })

  /** The answer of a call: one item per list the test names, from the first candidate of the packet. */
  const answering =
    (items: (packet: Packet) => unknown[], dropped: unknown[] = []) =>
    (packet: Packet) => ({ items: items(packet), dropped, reason: 'read the packet' })
  const itemOf = (packet: Packet, kind: string, repo: string, direction: 'up' | 'down' = 'down') => {
    const candidate = packet.candidates.find((c) => c.repo === repo)
    if (!candidate) throw new Error(`no candidate of ${repo}`)
    const { kpi, value, unit } = candidate.figure
    return {
      kind,
      repo,
      title: `one path behind ${repo}`,
      facts: 'Four failed runs name the same step.',
      figure: { kpi, before: value, target: direction === 'down' ? value / 2 : value * 2, unit, direction },
      cites: ['factory read capacity-loop --days 7'],
    }
  }

  const calls = async (): Promise<{ subject: string; outcome: string | null }[]> =>
    (
      await db.sql`SELECT subject, outcome FROM factory.loop_calls WHERE loop = 'throughput-review' ORDER BY claimed_at, round`
    ).map((r: { subject: string; outcome: string | null }) => ({ subject: r.subject, outcome: r.outcome }))

  beforeAll(async () => {
    now = T0
    // rev-a: a full check peaking at 3 GiB; 4 of its 10 runs failed at 20 minutes, 80 slot-minutes in the week
    for (let i = 0; i < 10; i++)
      await step({ repo: 'rev-a', at: ago((i + 1) * 10 * HOUR), ms: 20 * 60_000, peak: 3072, exit: i < 4 ? 1 : 0 })
    // rev-b: a full check peaking at 4 GiB, five runs of 10 minutes
    for (let i = 0; i < 5; i++) await step({ repo: 'rev-b', at: ago((i + 1) * 12 * HOUR), ms: 10 * 60_000, peak: 4096 })
  })

  test('one call after a nightly pass, with the packet of the ranking and the open checkouts; a second pass the same day asks nothing', async () => {
    now = T0
    const agw = fake(answering(() => []))
    const pass = await throughputRun(reviewDeps(agw.port))
    expect(pass.ok).toBe(true)
    expect(agw.calls).toHaveLength(1)
    const [call] = agw.calls
    expect(call?.name).toBe('throughputReview')
    expect(call?.key).toStartWith('throughput-review:nightly%3A2026-11-14:')
    const packet = call?.packet
    expect(packet?.repos).toEqual([{ repo: 'rev-a', checkout: '/work/rev-a' }])
    // the failed runs offer nothing
    expect(packet?.candidates.map((c) => [c.repo, c.figure.kpi])).toEqual([['rev-a', 'step_peak_mib']])
    expect(pass.ok && pass.value.review).toMatchObject({ trigger: 'nightly', asked: true, filed: [] })
    expect(await calls()).toEqual([{ subject: 'nightly:2026-11-14', outcome: 'answered' }])

    const again = await throughputRun(reviewDeps(agw.port))
    expect(again.ok && again.value.review).toMatchObject({ asked: false })
    expect(agw.calls).toHaveLength(1)
  })

  test('a pass without review ports makes no call and has no review', async () => {
    const { review: _review, ...bare } = reviewDeps(fake(null).port)
    const pass = await throughputRun(bare)
    expect(pass.ok && pass.value.review).toBeUndefined()
  })

  test('a deploy that changes no brief, program or hook makes no call; one that does makes one, once per newest such commit', async () => {
    now = T0
    const agw = fake(answering(() => []))
    const plainPaths = ['README.md', 'apps/server/src/app/loops/steward.ts']
    const plain = [{ commit: 'aaaa111', at: ago(HOUR), paths: plainPaths }]
    const followed = ['rev-a', 'software-factory']
    const quiet = await throughputReview(reviewDeps(agw.port, { deploys: plain, projects: followed }), 'rollout')
    expect(quiet.ok && quiet.value.asked).toBe(false)
    expect(agw.calls).toHaveLength(0)

    for (const path of [
      BRIEF,
      'apps/server/src/adapters/programs/opencode.ts',
      'integrations/claude-code/hooks.json',
    ]) {
      expect(rolloutOf([{ commit: 'bbbb222', at: ago(HOUR), paths: [path] }])?.commit).toBe('bbbb222')
    }
    const changed = [...plain, { commit: 'bbbb222cafe1234', at: ago(2 * HOUR), paths: [BRIEF] }]
    const first = await throughputReview(reviewDeps(agw.port, { deploys: changed, projects: followed }), 'rollout')
    expect(first.ok && first.value.asked).toBe(true)
    expect(agw.calls).toHaveLength(1)
    expect(agw.calls[0]?.packet.deploys.map((d) => [d.repo, d.commit, d.paths])).toEqual([
      ['software-factory', 'aaaa111', plainPaths],
      ['software-factory', 'bbbb222cafe1234', [BRIEF]],
    ])
    const replay = await throughputReview(reviewDeps(agw.port, { deploys: changed, projects: followed }), 'rollout')
    expect(replay.ok && replay.value.asked).toBe(false)
    expect(agw.calls).toHaveLength(1)
    expect((await calls()).map((c) => c.subject)).toContain('rollout:bbbb222cafe1')
  })

  test('an item files with its figure and direction in the ledger', async () => {
    now = new Date(T0.getTime() + DAY)
    const before = filedBodies.length
    const agw = fake(answering((packet) => [itemOf(packet, 'file', 'rev-b')]))
    const run = await throughputReview(reviewDeps(agw.port, { projects: ['rev-b'] }), 'nightly')
    expect(run.ok).toBe(true)
    if (!run.ok) return
    expect(agw.calls[0]?.packet.repos).toEqual([{ repo: 'rev-b', checkout: '/work/rev-b' }])
    expect(run.value.filed.map((f) => [f.project, f.kind, f.kpi])).toEqual([['rev-b', 'file', 'step_peak_mib']])
    const bodies = filedBodies.slice(before)
    expect(bodies.map((b) => [b.repo, b.title])).toEqual([['rev-b', 'one path behind rev-b']])
    expect(bodies[0]?.text).toContain('Figure: step_peak_mib 4096 MiB, to go down to 2048')
    const rows =
      await db.sql`SELECT repo, class, figure::float8 AS before, target::float8, direction, unit FROM factory.loop_findings
      WHERE loop = 'throughput' AND repo = 'rev-b' ORDER BY issue_id`
    expect(
      rows.map((r: { class: string; before: number; target: number; direction: string; unit: string }) => [
        r.class,
        r.before,
        r.target,
        r.direction,
        r.unit,
      ]),
    ).toEqual([['step_peak_mib', 4096, 2048, 'down', 'MiB']])
    // the ledger reads them again like any improvement: a figure going up is moved when its direction is up
    expect(movedDown(10, 20, 'up')).toBe('moved')
    expect(movedDown(10, 20, 'down')).toBe('worse')
  })

  test('a revert-ask and a mute-finder file an Issue to the repo they name and revert or mute nothing, though the subject has an improvement open', async () => {
    now = new Date(T0.getTime() + DAY)
    // the step_peak_mib finder proved itself: its first Issue closed done, so it files freely again
    const [first] =
      await db.sql`SELECT issue_id FROM factory.loop_findings WHERE loop = 'throughput' AND repo = 'rev-b' ORDER BY filed_at LIMIT 1`
    await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done', version = 3 WHERE id = ${first.issue_id}`
    await event(first.issue_id, 'filed', ago(5 * DAY), { version: 1, to: 'queued' })
    await event(first.issue_id, 'closed', ago(2 * HOUR), { version: 3, to: 'closed', outcome: 'done' })
    const before = filedBodies.length
    const agw = fake(
      answering((packet) => [
        { ...itemOf(packet, 'revert-ask', 'rev-b'), title: 'the brief change of 2 December' },
        { ...itemOf(packet, 'mute-finder', 'rev-b'), title: 'the step peak finder' },
      ]),
    )
    const deploys = [{ commit: 'abab777c0de1234', at: ago(HOUR), paths: [BRIEF] }]
    const run = await throughputReview(
      reviewDeps(agw.port, { projects: ['rev-b', 'software-factory'], deploys }),
      'rollout',
    )
    expect(run.ok && run.value.filed.map((f) => [f.project, f.kind])).toEqual([
      ['rev-b', 'revert-ask'],
      ['rev-b', 'mute-finder'],
    ])
    expect(run.ok && run.value.held).toEqual([])
    const [revert, mute] = filedBodies.slice(before)
    expect(revert).toMatchObject({ repo: 'rev-b', title: 'Revert? the brief change of 2 December' })
    expect(revert?.text).toContain('Nothing is reverted on its own')
    expect(mute).toMatchObject({ repo: 'rev-b', title: 'Mute? the step peak finder' })
    expect(mute?.text).toContain('Nothing is muted on its own')
  })

  test('a dropped item files nothing: the guard keeps it out of the answer, and a call that answers no item files none', async () => {
    now = new Date(T0.getTime() + DAY)
    const before = filedBodies.length
    const agw = fake(
      answering(
        () => [],
        [
          {
            kind: 'file',
            repo: 'rev-a',
            title: 'a cite that is not there',
            why: 'it cites a file not in the checkout: docs/gone.md',
          },
        ],
      ),
    )
    const deploys = [{ commit: 'cccc333dead5678', at: ago(HOUR), paths: [BRIEF] }]
    const run = await throughputReview(reviewDeps(agw.port, { deploys }), 'rollout')
    expect(run.ok && [run.value.asked, run.value.dropped, run.value.filed]).toEqual([true, 1, []])
    expect(filedBodies.length).toBe(before)
  })

  test('an item for a subject the finder gate or a held subject keeps back files nothing', async () => {
    now = new Date(T0.getTime() + DAY)
    const before = filedBodies.length
    const agw = fake(answering((packet) => [itemOf(packet, 'file', 'rev-b')]))
    const deploys = [{ commit: 'dddd444beef9012', at: ago(HOUR), paths: [BRIEF] }]
    const run = await throughputReview(reviewDeps(agw.port, { projects: ['rev-b'], deploys }), 'rollout')
    // rev-b's step_peak_mib:full was filed by the previous test and is still open: held
    expect(run.ok && [run.value.filed, run.value.held]).toEqual([[], ['step_peak_mib:full']])
    expect(filedBodies.length).toBe(before)
  })

  test('a call that fails files nothing, is a note on the pass and not its failure, and the claim says failed', async () => {
    now = new Date(T0.getTime() + DAY)
    const agw = fake(null)
    const deploys = [{ commit: 'eeee555face3456', at: ago(HOUR), paths: [BRIEF] }]
    const run = await throughputReview(reviewDeps(agw.port, { deploys }), 'rollout')
    expect(run.ok && run.value.failed.map((f) => f.reason)).toEqual(['gone: agw factory-throughput exited 1: no'])
    expect((await calls()).find((c) => c.subject === 'rollout:eeee555face3')).toEqual({
      subject: 'rollout:eeee555face3',
      outcome: 'failed',
    })
  })

  test('a call that throws is asked once, however many checkouts are open', async () => {
    now = new Date(T0.getTime() + DAY)
    let runs = 0
    const agw: AgwPort = {
      run: async () => {
        runs++
        throw new Error('agw fell over')
      },
    }
    const deploys = [{ commit: '1234abc5face3456', at: ago(HOUR), paths: [BRIEF] }]
    const deps = reviewDeps(agw, { projects: ['rev-a', 'rev-b'], deploys })
    const review = deps.review as NonNullable<ThroughputDeps['review']>
    // the real checkout turns a callback that throws into `gone`
    review.checker.withCheckout = async (repo, _ref, use) => {
      try {
        return ok(await use({ path: `/work/${repo}`, ref: 'abc1234', source: `/src/${repo}` }))
      } catch (error) {
        return err(portError('gone', String(error)))
      }
    }
    const run = await throughputReview(deps, 'rollout')
    expect(runs).toBe(1)
    expect(run.ok && run.value.failed.map((f) => f.reason)).toEqual(['gone: Error: agw fell over'])
  })

  /** A review cut off by a restart after its call was sent: the pass never comes back, the boot lapses its claim, a new run changes the figure. */
  async function cutOff(repo: string) {
    for (let i = 0; i < 5; i++) await step({ repo, at: ago((i + 1) * 12 * HOUR), ms: 10 * 60_000, peak: 4096 })
    const deploys = [{ commit: `${repo}-c0ffee12`, at: ago(HOUR), paths: [BRIEF] }]
    const sent: { packet: Packet; rejoin: boolean | undefined }[] = []
    const review = (answer: (packet: Packet, first: Packet) => AgwResult<'throughputReview'> | Promise<never>) => {
      const agw: AgwPort = {
        run: async (_name, request, _key, options) => {
          sent.push({ packet: request as Packet, rejoin: options?.rejoin })
          return (await answer(request as Packet, sent[0]?.packet as Packet)) as never
        },
      }
      return throughputReview(reviewDeps(agw, { projects: [repo], deploys }), 'rollout')
    }
    const reached = Promise.withResolvers<void>()
    void review(() => {
      reached.resolve()
      return new Promise<never>(() => {})
    })
    await reached.promise
    now = new Date(now.getTime() + 60_000)
    await postgresLoopStore(db.sql).lapseOpen(now)
    for (let i = 0; i < 5; i++) await step({ repo, at: ago((i + 1) * 11 * HOUR), ms: 10 * 60_000, peak: 5000 })
    return { review, sent }
  }
  const reviewOf = (packet: Packet, repo: string) =>
    ({ items: [itemOf(packet, 'file', repo)], dropped: [], reason: 'read the packet' }) as never
  const figuresOf = async (repo: string): Promise<number[]> =>
    (
      await db.sql`SELECT figure::float8 AS before FROM factory.loop_findings WHERE loop = 'throughput' AND repo = ${repo}`
    ).map((row: { before: number }) => row.before)

  test('a retake that joins the run of the first send files its items on the figures of that send', async () => {
    now = new Date(T0.getTime() + 2 * DAY)
    const { review, sent } = await cutOff('rev-d')
    const run = await review((_packet, first) => ({ ok: true, value: reviewOf(first, 'rev-d'), joined: true }))
    expect(sent.map((send) => send.rejoin)).toEqual([false, true])
    // the figure moved in between: the new packet alone could not place the item
    expect(sent.map((send) => send.packet.candidates[0]?.figure.value)).toEqual([4096, 5000])
    expect(run.ok && [run.value.filed.map((f) => f.project), run.value.notes]).toEqual([['rev-d'], []])
    expect(await figuresOf('rev-d')).toEqual([4096])
    expect(await calls()).toContainEqual({ subject: 'rollout:rev-d-c0ffee', outcome: 'answered' })
  })

  test('a retake whose first send never reached agw files the items of its own run on the new figures', async () => {
    now = new Date(T0.getTime() + 2 * DAY)
    const { review } = await cutOff('rev-e')
    const run = await review((packet) => ({ ok: true, value: reviewOf(packet, 'rev-e') }))
    expect(run.ok && [run.value.filed.map((f) => f.project), run.value.notes]).toEqual([['rev-e'], []])
    expect(await figuresOf('rev-e')).toEqual([5000])
  })

  test('twelve calls claimed today are the most: the thirteenth is not asked', async () => {
    now = new Date(T0.getTime() + DAY)
    const [{ n }] =
      await db.sql`SELECT count(*)::int AS n FROM factory.loop_calls WHERE loop = 'throughput-review' AND claimed_at >= ${now}::date`
    for (let i = n; i < 12; i++) {
      await db.sql`INSERT INTO factory.loop_calls (key, loop, repo, subject, round, claimed_at, lease_until, outcome, finished_at)
        VALUES (${`filler_${i}`}, 'throughput-review', 'factory', ${`filler:${i}`}, 1, ${now}, ${now}, 'failed', ${now})`
    }
    const agw = fake(answering(() => []))
    const deploys = [{ commit: 'ffff666abcd7890', at: ago(HOUR), paths: [BRIEF] }]
    const run = await throughputReview(reviewDeps(agw.port, { deploys }), 'rollout')
    expect(run.ok && [run.value.asked, run.value.notes]).toEqual([false, ['12 calls today: none asked']])
    expect(agw.calls).toHaveLength(0)
  })

  test('a step peak all of whose runs since the last fix are under budget is in no list of the packet and files nothing', async () => {
    now = new Date(T0.getTime() + 2 * DAY)
    for (let i = 0; i < 4; i++) await step({ repo: 'rev-c', at: ago((i + 1) * 10 * HOUR), ms: 10 * 60_000, peak: 4096 })
    for (let i = 0; i < 4; i++)
      await step({ repo: 'rev-c', at: new Date(T0.getTime() + (i + 1) * HOUR), ms: 10 * 60_000, peak: 500 })
    // an earlier improvement that did not move the figure, and the peak budget breach's Issue
    for (const id of ['issue_1801', 'issue_1802']) {
      await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'rev-c', 'closed', 'done', 2)`
    }
    await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, figure, target, direction, unit, cost_minutes, shipped_at, verdict, measured, measured_at)
      VALUES ('issue_1801', 'throughput', 'rev-c', 'step_peak_mib', 'step_peak_mib:full', ${ago(9 * DAY)}, 4096, 2048, 'down', 'MiB', 40, ${ago(8 * DAY)}, 'flat', 4096, ${ago(DAY)})`
    await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at)
      VALUES ('issue_1802', 'selfwatch', 'rev-c', 'budget_breach', 'budget_breach:rev-c:peak', ${ago(DAY)})`
    const agw = fake(answering(() => []))
    const review = (commit: string) =>
      throughputReview(
        reviewDeps(agw.port, { projects: ['rev-c'], deploys: [{ commit, at: now, paths: [BRIEF] }] }),
        'rollout',
      )

    // the breach's Issue not shipped yet: the older runs count
    await review('1111aaa')
    expect(agw.calls[0]?.packet.steps.map((s) => s.repo)).toEqual(['rev-c'])
    expect(agw.calls[0]?.packet.improvements.map((i) => i.issue)).toEqual(['issue_1801'])

    await event('issue_1802', 'shipped', T0, { version: 2, to: 'watching' })
    const after = await review('2222bbb')
    expect(after.ok && [after.value.asked, after.value.filed]).toEqual([false, []])
    expect(agw.calls).toHaveLength(1)
    const pass = await throughputPass(reviewDeps(agw.port, { projects: ['rev-c'] }))
    expect(pass.ok && pass.value.filed).toEqual([])
  })

  test('after a fix the step list holds what the runs since it rank, whatever the whole window says', () => {
    const step = (peakP90Mib: number, overMinutes: number) => ({
      project: 'p',
      tier: 'full',
      runs: 10,
      peakP90Mib,
      budgetMib: 2048,
      overMinutes,
    })
    const failed = {
      project: 'p',
      runs: 9,
      failedRuns: 4,
      failedMinutes: 80,
      minutes: 200,
      failed: [{ at: T0, name: 'p check', minutes: 20, peakMib: null, exitCode: 1, commit: null, dir: null }],
    }
    const window = (over: Partial<WindowFacts>): WindowFacts => ({
      days: 7,
      runs: [],
      perIssue: [],
      steps: [],
      processes: [],
      waits: [],
      tenants: { hours: 0, classMib: 0, members: [], day: [] },
      keptHome: [],
      ...over,
    })
    const content = (sinceFix: Map<string, WindowFacts>) =>
      reviewContent({
        now: T0,
        // over the whole window: failed runs rank, the step's 90th percentile is under its budget
        facts: window({ runs: [failed], steps: [step(2000, 5)] }),
        sinceFix,
        ranked: [],
        rows: [],
        deploys: [],
        factory: 'software-factory',
        followed: new Set(['p']),
      })

    const since = window({ days: 1, steps: [step(3000, 40)] })
    const after = content(new Map([['p:step_peak_mib', since]]))
    expect(after.steps.map((s) => s.figure.value)).toEqual([3000])

    // runs since the fix that do not rank the figure: a step over budget in two runs
    const thin = window({ days: 1, steps: [{ ...step(3000, 20), runs: 2 }] })
    expect(content(new Map([['p:step_peak_mib', thin]])).steps).toEqual([])
  })

  test('a failed-run figure is offered in no list, and an item that names one stands for nothing', () => {
    const failed = { project: 'p', runs: 9, failedRuns: 4, failedMinutes: 80, minutes: 200 }
    const content = reviewContent({
      now: T0,
      facts: {
        days: 7,
        runs: [failed],
        perIssue: [],
        steps: [{ project: 'p', tier: 'full', runs: 10, peakP90Mib: 3000, budgetMib: 2048, overMinutes: 40 }],
        processes: [],
        waits: [],
        tenants: { hours: 0, classMib: 0, members: [], day: [] },
        keptHome: [],
      },
      sinceFix: new Map(),
      ranked: [],
      rows: [],
      deploys: [],
      factory: 'software-factory',
      followed: new Set(['p']),
    })
    expect(content.figures.map((f) => f.kpi)).toEqual(['step_peak_mib'])
    const item = (kpi: string, before: number, unit: string): ReviewItem => ({
      kind: 'file',
      repo: 'p',
      title: 'one path',
      facts: 'facts',
      figure: { kpi, before, target: 1, unit, direction: 'down' },
      cites: [],
    })
    const retired = item('failed_run_minutes', 11.4, 'slot-minutes/day')
    expect(subjectOf(content, retired)).toBeNull()
    // a send of an earlier release holds the retired figure: its other figures still name their items
    const old = {
      figures: [
        {
          project: 'p',
          kpi: 'failed_run_minutes',
          subject: '*',
          unit: 'slot-minutes/day',
          value: 11.4,
          costMinutes: 80,
        },
        ...content.figures,
      ],
    }
    const sent = sentFiguresOf([old], [retired, item('step_peak_mib', 3000, 'MiB')])
    expect(sent.figures.map((f) => f.kpi)).toEqual(['step_peak_mib'])
  })

  test('a held figure’s candidate, step and improvement are marked as not to investigate', () => {
    const failed = {
      project: 'p',
      runs: 9,
      failedRuns: 4,
      failedMinutes: 80,
      minutes: 200,
    }
    const step = (tier: string) => ({
      project: 'p',
      tier,
      runs: 10,
      peakP90Mib: 3000,
      budgetMib: 2048,
      overMinutes: 40,
    })
    const finding = (kpi: ThroughputKpi, subject: string): FindingRow => ({
      id: 'issue_1',
      project: 'p',
      kpi,
      subject,
      before: 1,
      target: 0,
      direction: 'down',
      unit: 'MiB',
      costMinutes: 1,
      signalId: 'signal_1',
      issueId: 'issue_1',
      filedAt: new Date(T0.getTime() - DAY),
      shippedAt: null,
      after: null,
      afterAt: null,
      status: 'open',
      reopens: null,
    })
    const content = (rows: FindingRow[]) =>
      reviewContent({
        now: T0,
        facts: {
          days: 7,
          runs: [failed],
          perIssue: [],
          steps: [step('full'), step('fast')],
          processes: [],
          waits: [],
          tenants: { hours: 0, classMib: 0, members: [], day: [] },
          keptHome: [],
        },
        sinceFix: new Map(),
        ranked: (['full', 'fast'] as const).map((subject) => ({
          project: 'p',
          kpi: 'step_peak_mib',
          subject,
          value: 3000,
          target: 2048,
          unit: 'MiB',
          costMinutes: 40,
          label: subject,
          query: 'q',
        })),
        rows,
        deploys: [],
        factory: 'software-factory',
        followed: new Set(['p']),
      })
    const marked = (rows: FindingRow[]) => {
      const c = content(rows)
      return [c.candidates.map((x) => x.detail), c.steps.map((x) => x.step), c.improvements.map((x) => x.title)].map(
        (texts) => texts.map((text) => text?.startsWith(HELD_MARK)),
      )
    }

    expect(marked([])).toEqual([[false, false], [false, false], []])
    // a ship that moved the figure holds it for the ranking window, and the improvement itself is in the packet
    const moved: FindingRow = { ...finding('step_peak_mib', 'fast'), status: 'moved', shippedAt: T0, afterAt: T0 }
    expect(marked([moved])[2]).toEqual([true])
    expect(marked([finding('step_peak_mib', 'full')])).toEqual([[true, false], [true, false], []])
  })

  test('with deploys in the packet the factory keeps a place among eight repos', () => {
    const projects = Array.from({ length: 9 }, (_, i) => `p${i}`)
    const content = reviewContent({
      now: T0,
      facts: {
        days: 7,
        runs: [],
        perIssue: [],
        steps: projects.map((project, i) => ({
          project,
          tier: 'full',
          runs: 5,
          peakP90Mib: 3000,
          budgetMib: 2048,
          overMinutes: 90 - i,
        })),
        processes: [],
        waits: [],
        tenants: { hours: 0, classMib: 0, members: [], day: [] },
        keptHome: [],
      },
      sinceFix: new Map(),
      ranked: [],
      rows: [],
      deploys: [{ commit: 'abab777c0de1234', at: T0, paths: ['apps/server/src/main.ts'] }],
      factory: 'software-factory',
      followed: new Set([...projects, 'software-factory']),
    })
    expect(content.repos).toEqual([...projects.slice(0, 7), 'software-factory'])
  })

  test('an item names its figure by the before value: two tiers of one KPI resolve to their own subject, another repo’s figure to none', () => {
    const figure = (subject: string, value: number) => ({
      project: 'p',
      kpi: 'step_peak_mib' as const,
      subject,
      unit: 'MiB',
      value,
      costMinutes: 10,
    })
    const content = { figures: [figure('fast', 3000), figure('full', 5000)] } as never
    const item = (repo: string, before: number) =>
      ({
        kind: 'file',
        repo,
        title: 't',
        facts: 'f',
        figure: { kpi: 'step_peak_mib', before, target: 1, unit: 'MiB', direction: 'down' },
        cites: [],
      }) as never
    expect(subjectOf(content, item('p', 5000))?.subject).toBe('full')
    expect(subjectOf(content, item('p', 3000))?.subject).toBe('fast')
    expect(subjectOf(content, item('p', 4000))).toBeNull()
    expect(subjectOf(content, item('other', 5000))).toBeNull()
  })

  test('the deploys of a call count from the last answer, the day before for a first call; a day is a UTC day', () => {
    const at = (iso: string) => new Date(iso)
    const now0 = at('2026-12-09T10:00:00Z')
    expect(deploysSince([], now0)).toEqual(at('2026-12-08T10:00:00Z'))
    expect(
      deploysSince(
        [
          { outcome: 'failed', finishedAt: at('2026-12-09T08:00:00Z') },
          { outcome: 'answered', finishedAt: at('2026-12-09T03:00:00Z') },
          { outcome: 'answered', finishedAt: at('2026-12-07T03:00:00Z') },
        ],
        now0,
      ),
    ).toEqual(at('2026-12-09T03:00:00Z'))
    expect(
      reviewsToday([{ claimedAt: at('2026-12-08T23:59:00Z') }, { claimedAt: at('2026-12-09T00:01:00Z') }], now0),
    ).toBe(1)
  })

  test('the deploys read lists the commits of a checkout with the paths each changed, newest first', async () => {
    const root = join(import.meta.dir, '..', '..', '..', '..')
    const read = await gitDeploys({ locate: async () => ok(root), ref: 'dev', timeoutMs: 30_000 })(
      new Date('2000-01-01T00:00:00Z'),
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.value.length).toBeGreaterThan(0)
    expect(read.value[0]?.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(read.value.every((d) => Array.isArray(d.paths) && !Number.isNaN(d.at.getTime()))).toBe(true)
    const missing = await gitDeploys({
      locate: async () => err(portError('refused', 'no')),
      ref: 'dev',
      timeoutMs: 1000,
    })(new Date())
    expect(missing.ok).toBe(false)
  })
})

test('every reason the read counts as removable by name has an entry that removes it', () => {
  const held = [
    'was red on',
    'after a red on',
    'it disagreed',
    'it wrote files off the mini',
    'it needed the network off the mini',
  ]
  expect([...NOT_RECOGNISED, 'is not admitted to', ...held].filter((why) => !hasRemoval(why))).toEqual([])
})

test('a day of an unnamed step that queued for the mini is one finding on its repo, a step that needs macOS none', async () => {
  const day = async (repo: string, name: string, why: string, runs: number, waitMs: number) => {
    await db.sql`
      INSERT INTO factory.step_placements (at, name, host, reason, why)
      SELECT ${ago(12 * HOUR)}::timestamptz + i * interval '1 minute', ${name}, 'mini', 'stays', ${why}
      FROM generate_series(1, ${runs}) i`
    await db.sql`
      INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code)
      SELECT ${ago(12 * HOUR)}::timestamptz + i * interval '1 minute' + interval '1 second', ${name}, ${repo}, 1000, ${waitMs}, 0
      FROM generate_series(1, ${runs}) i`
  }
  const why = 'the step "build" is not named in project.yaml steps, whose other steps need a browser'
  await day('kept-ui', 'kept-ui build', why, 234, Math.round((8.6 * HOUR) / 234))
  await day('kept-app', 'kept-app apple', 'an apple step runs on the mini only', 50, 600_000)
  await day('kept-app', 'kept-app check', 'kept-app is not admitted to the VPS (FACTORY_STEP_HOSTS)', 10, 6 * 60_000)
  // an old reason of a step that needs macOS by today's rule: the file of a Mac project keeps its unnamed steps home
  await db.sql`
    INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('kept-mac', 'kept-mac', 'file', ${{ steps: { test: { needs: ['mac'] } } }}::jsonb)`
  await day(
    'kept-mac',
    'kept-mac check-changed',
    'the step "check-changed" calls make by its path on this host and is not declared remote: true',
    50,
    600_000,
  )
  // a label no rule reads, whose newest run said `--mac`: its older rows go with it
  const unread = 'kept-app\'s step "kept-app-build" is not named `<project> <step>`'
  await day('kept-app', 'kept-app-build', unread, 50, 600_000)
  await db.sql`
    INSERT INTO factory.step_placements (at, name, host, reason, why)
    VALUES (${ago(HOUR)}, 'kept-app-build', 'mini', 'stays', 'it needs macOS (--mac), which only the mini has')`
  await db.sql`
    INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code)
    VALUES (${new Date(ago(HOUR).getTime() + 1000)}, 'kept-app-build', 'kept-app', 1000, 600000, 0)`

  const window = await readWindowFacts(db.sql, {
    from: ago(7 * DAY),
    to: T0,
    peakBudgetMib: new Map(),
    baseline: false,
  })
  const ranked = rankCandidates(window).filter((c) => c.kpi === 'kept_home_minutes')
  // the admission is the factory's to give: filed on it, not on the repo whose step waited
  expect(ranked.map((c) => [c.project, c.subject, Math.round(c.costMinutes)])).toEqual([
    ['kept-ui', 'repo', 516],
    ['software-factory', 'factory', 60],
  ])
  expect(ranked[0]?.label).toContain('`kept-ui build` with 234 runs')
  expect(ranked[0]?.label).toContain('Entry "Name every step" of docs/ci-patterns.md')

  // the pass files it on its repo, and the ledger reads the figure again three days past the ship
  now = T0
  const bodies: { title: string; text: string; repo?: string | undefined }[] = []
  const shipped = new Date(T0.getTime() + HOUR)
  const deps = () => ({
    uow,
    clock,
    tenants: { project: 'dotfiles', budgetMib: 6144 },
    projects: async () => ['kept-ui', 'kept-app'].map((project) => ({ project, repo: project, peakMib: null })),
    facts: (
      bounds: { from: Date; to: Date },
      options: { baseline: boolean; peakBudgetMib: ReadonlyMap<string, number> },
    ) => readWindowFacts(db.sql, { ...bounds, ...options }),
    fates: async (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, { state: 'closed', outcome: 'done', shippedAt: shipped }])),
    file: (async (body: { title: string; text: string; repo?: string }) => {
      bodies.push(body)
      await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_9001', 'kept-ui', 'queued', 1)`
      await db.sql`INSERT INTO factory.intake_signals (id, key, source, kind, origin, trust, repo, fingerprint, title, text, received_at, state, issue_id)
        VALUES ('sig_kept', 'k_sig_kept', 'agent', 'request', 'factory', 'agent', 'kept-ui', 'fp_kept', ${body.title}, 'kept', ${T0}, 'filed', 'issue_9001')`
      return ok({ outcome: 'filed', detail: 'filed', issue: 'issue_9001', signal: 'sig_kept' })
    }) as never,
  })
  const pass = await throughputPass(deps())
  expect(pass.ok && pass.value.filed.map((f) => [f.project, f.kpi])).toEqual([['kept-ui', 'kept_home_minutes']])
  expect(bodies).toHaveLength(1)
  expect(bodies[0]?.title).toBe('Throughput: let the steps leave the mini in kept-ui')
  expect(bodies[0]?.text).toContain('`kept-ui build` with 234 runs')
  expect(bodies[0]?.text).toContain('docs/ci-patterns.md "Name every step"')

  // the step is named: its runs after the ship leave the mini
  await step({ repo: 'kept-ui', name: 'kept-ui build', at: new Date(shipped.getTime() + HOUR), ms: 1000 })
  now = new Date(shipped.getTime() + HOUR)
  await throughputPass(deps()) // marks the ship
  now = new Date(shipped.getTime() + 3 * DAY + HOUR)
  const read = await throughputPass(deps())
  expect(read.ok && read.value.ledger.find((l) => l.project === 'kept-ui')).toMatchObject({ status: 'moved', after: 0 })
})

test('kept-home minutes the newest 24 h left behind file nothing; those still over the target file', async () => {
  const at = new Date('2027-06-10T03:00:00Z')
  const why = 'the step "build" is not named in project.yaml steps'
  const runs = async (repo: string, hoursAgo: number, waitMs: number) => {
    const start = new Date(at.getTime() - hoursAgo * HOUR)
    await db.sql`
      INSERT INTO factory.step_placements (at, name, host, reason, why)
      SELECT ${start}::timestamptz + i * interval '1 minute', ${`${repo} build`}, 'mini', 'stays', ${why}
      FROM generate_series(1, 10) i`
    await db.sql`
      INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code)
      SELECT ${start}::timestamptz + i * interval '1 minute' + interval '1 second', ${`${repo} build`}, ${repo}, 1000, ${waitMs}, 0
      FROM generate_series(1, 10) i`
  }
  // two days back both kept steps home, the gone one more of them, so it ranks first; only the other still does
  await runs('kept-gone', 48, 3 * 3_600_000)
  await runs('kept-still', 48, 3_600_000)
  await runs('kept-gone', 12, 1000)
  await runs('kept-still', 12, 3_600_000)

  const filed: string[] = []
  const pass = await throughputPass({
    uow,
    clock: { now: () => at },
    tenants: { project: 'dotfiles', budgetMib: 6144 },
    projects: async () => ['kept-gone', 'kept-still'].map((project) => ({ project, repo: project, peakMib: null })),
    facts: (bounds, options) => readWindowFacts(db.sql, { ...bounds, ...options }),
    fates: async () => new Map(),
    file: (async (body: { repo?: string }) => {
      filed.push(body.repo ?? '')
      return ok({ outcome: 'dropped', detail: 'repeat', issue: null, signal: null })
    }) as never,
  })

  expect(pass.ok).toBe(true)
  expect(filed).toEqual(['kept-still'])
})

test("an old reason that today's remote: true overrides adds no kept-home minutes, an undeclared step's still does", async () => {
  const day = async (name: string, why: string) => {
    await db.sql`
      INSERT INTO factory.step_placements (at, name, host, reason, why)
      VALUES (${ago(12 * HOUR)}, ${name}, 'mini', 'held', ${why})`
    await db.sql`
      INSERT INTO factory.step_costs (at, name, repo, duration_ms, wait_ms, exit_code)
      VALUES (${new Date(ago(12 * HOUR).getTime() + 1000)}, ${name}, 'kept-site', 1000, 600000, 0)`
  }
  const steps = {
    site: { remote: true },
    build: { remote: true },
    fetch: { remote: true, needs: ['network'] },
    offline: { remote: true },
    two: { remote: true },
  }
  await db.sql`
    INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('kept-site', 'kept-site', 'file', ${{ steps }}::jsonb)`
  const byPath = (kind: string) =>
    `the step "${kind}" calls make by its path on this host and is not declared remote: true`
  const wrote = 'it wrote files off the mini (dist/a), which a step host does not return; held on the mini'
  const network = 'it needed the network off the mini (ENOTFOUND), which a step host gives only with needs: [network]'
  await day('kept-site site', byPath('site'))
  await day('kept-site build', wrote)
  await day('kept-site fetch', network)
  // the network still keeps it: its `remote: true` names no such need
  await day('kept-site offline', network)
  await day('kept-site lint', byPath('lint'))
  // two hosts, two reasons: only the one `remote: true` overrides goes
  const platform = 'the step "two" builds for linux/amd64 only'
  await day('kept-site two', `not on the VPS: ${wrote}; not on macbook: ${platform}`)

  const window = await readWindowFacts(db.sql, { from: ago(DAY), to: T0, baseline: false, peakBudgetMib: new Map() })
  expect(
    window.keptHome
      .filter((k) => k.project === 'kept-site')
      .map((k) => `${k.step}: ${k.why}`)
      .toSorted(),
  ).toEqual([
    `kept-site lint: ${byPath('lint')}`,
    `kept-site offline: ${network}`,
    `kept-site two: not on macbook: ${platform}`,
  ])
})

describe('the minutes ships lost', () => {
  const T2 = new Date('2027-03-10T03:00:00Z')
  const filed: { title: string; text: string; repo: string; from: string }[] = []
  const file = async (body: { title: string; text: string; repo?: string; from: string }) => {
    const issue = `issue_${19000 + filed.length}`
    filed.push({ title: body.title, text: body.text, repo: body.repo ?? '', from: body.from })
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${issue}, ${body.repo ?? ''}, 'queued', 1)`
    return ok({
      outcome: 'filed' as const,
      detail: 'filed' as never,
      issue: issue as never,
      signal: null as never,
      reason: null,
    })
  }
  const deps = () => ({
    uow,
    clock: { now: () => T2 },
    tenants: { project: 'dotfiles', budgetMib: 6144 },
    projects: async () =>
      ['dotfiles', 'software-factory'].map((project) => ({ project, repo: project, peakMib: null })),
    facts: (
      window: { from: Date; to: Date },
      options: { baseline: boolean; peakBudgetMib: ReadonlyMap<string, number> },
    ) => readWindowFacts(db.sql, { ...window, ...options }),
    fates: (ids: readonly string[]) => readIssueFates(db.sql, ids),
    file: file as never,
  })
  const ship = async (n: number, project: string) => {
    await uow.run(async ({ loops }) =>
      ok(
        await loops.recordWayTime({
          issue: `issue_${2000 + n}`,
          project,
          closedAt: new Date(T2.getTime() - n * HOUR),
          seconds: { ci: 600 },
          lost: { known_red: 120 },
        }),
      ),
    )
  }
  const lostFiled = async () => {
    const pass = await throughputPass(deps())
    expect(pass.ok).toBe(true)
    return pass.ok ? pass.value.filed.filter((f) => f.kpi === 'lost_minutes') : []
  }

  test('the third ship files one finding with the products it hit, the fourth none', async () => {
    await ship(1, 'alpha')
    await ship(2, 'beta')
    expect(await lostFiled()).toEqual([])
    await ship(3, 'alpha')
    expect((await lostFiled()).map((f) => [f.project, f.subject])).toEqual([['software-factory', 'known_red']])
    expect(filed.at(-1)).toMatchObject({ repo: 'software-factory', from: 'agent:software-factory' })
    expect(filed.at(-1)?.title).toContain('a known red waited for its agent')
    expect(filed.at(-1)?.text).toContain('alpha (2, 4 min), beta (1, 2 min)')
    await ship(4, 'alpha')
    expect(await lostFiled()).toEqual([])
  })

  test('a cause the newest days left behind files nothing; one still over its target there is filed', async () => {
    const lose = async (n: number, cause: 'same_red' | 'beside_free', daysAgo: number) =>
      uow.run(async ({ loops }) =>
        ok(
          await loops.recordWayTime({
            issue: `issue_${n}`,
            project: 'alpha',
            closedAt: new Date(T2.getTime() - daysAgo * DAY),
            seconds: { ci: 3600 },
            lost: { [cause]: 1800 },
          }),
        ),
      )
    for (const n of [1, 2, 3]) await lose(2100 + n, 'same_red', 4)
    for (const n of [1, 2, 3]) await lose(2200 + n, 'beside_free', 1)
    expect((await lostFiled()).map((f) => f.subject)).toEqual(['beside_free'])
  })
})

describe('CI got slower', () => {
  const filed: { title: string; text: string; repo: string }[] = []
  let counter = 0
  const file = async (body: { title: string; text: string; repo?: string }) => {
    counter++
    const id = `issue_${1300 + counter}`
    filed.push({ title: body.title, text: body.text, repo: body.repo ?? '' })
    await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${body.repo ?? ''}, 'queued', 1)`
    // the finder gate reads an Issue from its `filed` event
    await event(id, 'filed', now, { version: 1, to: 'queued' })
    return ok({
      outcome: 'filed' as const,
      detail: 'filed' as never,
      issue: id as never,
      signal: null as never,
      reason: null,
    })
  }
  const push = { push: true, workflow: 'ci.yml' }
  const deps = (): ThroughputDeps => ({
    uow,
    clock,
    tenants: { project: 'dotfiles', budgetMib: 6144 },
    projects: async () => [
      ...['gate-slow', 'gate-mild', 'gate-few', 'gate-wait'].map((project) => ({
        project,
        repo: project,
        peakMib: null,
        ci: push,
      })),
      { project: 'gate-pr', repo: 'gate-pr', peakMib: null, ci: { push: false, workflow: 'ci.yml' } },
    ],
    facts: (window, options) => readWindowFacts(db.sql, { ...window, ...options }),
    fates: (ids) => readIssueFates(db.sql, ids),
    file: file as never,
  })

  let runId = 0
  /** `count` runs of `minutes` each, spread over the `days` before `until`. */
  async function runs(input: {
    repo: string
    count: number
    minutes: number
    until: Date
    days?: number
    workflow?: string
    event?: string
    wait?: number
    stoodIn?: boolean
    job?: string
    title?: string
  }) {
    const span = (input.days ?? 7) * DAY
    for (let i = 0; i < input.count; i++) {
      const finished = new Date(input.until.getTime() - ((i + 0.5) * span) / input.count)
      const started = new Date(finished.getTime() - input.minutes * 60_000)
      runId++
      await db.sql`INSERT INTO factory.ci_runs (repo, run_id, workflow, workflow_file, event, head_sha, queued_at, started_at,
          finished_at, conclusion, runner_wait_seconds, slowest_job, slowest_job_minutes, stood_in)
        VALUES (${input.repo}, ${runId}, ${input.title ?? 'CI'}, ${input.workflow ?? 'ci.yml'}, ${input.event ?? 'push'}, 'abc', ${started}, ${started},
          ${finished}, 'success', ${Math.round((input.wait ?? 0.5) * 60)}, ${input.job ?? 'unit'}, ${input.minutes / 2},
          ${input.stoodIn ?? false})`
    }
  }
  const weekBefore = ago(7 * DAY)

  beforeAll(async () => {
    now = T0
    for (const [repo, count, minutes] of [
      ['gate-slow', 30, 9.5],
      ['gate-mild', 30, 8.5],
      ['gate-few', 19, 9.5],
    ] as const) {
      await runs({ repo, count, minutes: 6, until: weekBefore, job: 'lint' })
      await runs({ repo, count, minutes, until: T0, job: 'e2e' })
    }
    // runs whose matrix was skipped are in neither median
    await runs({ repo: 'gate-slow', count: 40, minutes: 0.5, until: T0, stoodIn: true })
    await runs({ repo: 'gate-wait', count: 30, minutes: 6, until: weekBefore, workflow: 'apple.yml' })
    await runs({ repo: 'gate-wait', count: 30, minutes: 9.5, until: T0, workflow: 'apple.yml', wait: 4.5 })
    // ships by pull request: its push runs and its other workflows are not compared
    await runs({ repo: 'gate-pr', count: 30, minutes: 6, until: weekBefore, event: 'pull_request' })
    await runs({ repo: 'gate-pr', count: 30, minutes: 6, until: T0, event: 'pull_request' })
    await runs({ repo: 'gate-pr', count: 30, minutes: 3, until: weekBefore })
    await runs({ repo: 'gate-pr', count: 30, minutes: 30, until: T0 })
    await runs({ repo: 'gate-pr', count: 30, minutes: 3, until: weekBefore, event: 'pull_request', workflow: 'e.yml' })
    await runs({ repo: 'gate-pr', count: 30, minutes: 30, until: T0, event: 'pull_request', workflow: 'e.yml' })
  })

  test('a median 1.5 times and 2 minutes above the week before files one Issue, with both weeks', async () => {
    const pass = await throughputPass(deps())
    // the finder is new, so it files one Issue at a time: gate-wait ranks beside it and waits
    expect(pass.ok && pass.value.filed.map((f) => [f.project, f.kpi, f.subject, f.costMinutes])).toEqual([
      ['gate-slow', 'ci_gate_minutes', 'ci.yml', 105],
    ])
    const ranked = rankCandidates(
      await readWindowFacts(db.sql, {
        from: ago(7 * DAY),
        to: T0,
        baseline: true,
        peakBudgetMib: new Map(),
        ci: new Map((await deps().projects()).flatMap((p) => (p.ci ? [[p.project, p.ci] as const] : []))),
      }),
    )
    // 8.5 is under 1.5 times, 19 runs are too few, gate-pr's pull request runs did not move
    expect(ranked.filter((c) => c.kpi === 'ci_gate_minutes').map((c) => c.project)).toEqual(['gate-slow', 'gate-wait'])
    const text = filed[0]?.text
    expect(filed[0]?.title).toBe('Throughput: cut the minutes until ci.yml answers in gate-slow')
    expect(text).toContain('takes 9.5 minutes against 6 the week before')
    expect(text).toContain('week before: median 6 minutes over 30 runs, slowest job `lint` 3 minutes')
    expect(text).toContain('newest week: median 9.5 minutes over 30 runs, slowest job `e2e` 4.8 minutes')
    expect(text).toContain('median runner wait 0.5 minutes')
    expect(text).toContain('Target: 6 minutes')
    expect(text).toContain('docs/ci-patterns.md')
    expect(text).not.toContain('runner wait alone')
  })

  const gateFacts = async (input: { epoch?: Date; project?: string }) => {
    const facts = await readWindowFacts(db.sql, {
      from: ago(7 * DAY),
      to: T0,
      baseline: true,
      peakBudgetMib: new Map(),
      epoch: input.epoch,
      ci: new Map([[input.project ?? 'gate-pr', { push: false, workflow: 'ci.yml' }]]),
    })
    return facts.ci ?? []
  }

  test('a week before that the epoch cuts to under three days is not compared', async () => {
    expect((await gateFacts({ epoch: ago(10 * DAY) })).map((f) => f.before !== null)).toEqual([true])
    expect((await gateFacts({ epoch: ago(9 * DAY) })).map((f) => f.before)).toEqual([null])
  })

  test('a pull request project compares only the workflow file it names', async () => {
    expect((await gateFacts({})).map((f) => f.workflow)).toEqual(['ci.yml'])
    // its only pull request runs are another file's: none of them is its CI
    await runs({ repo: 'gate-other', count: 30, minutes: 6, until: T0, event: 'pull_request', workflow: 'e.yml' })
    expect(await gateFacts({ project: 'gate-other' })).toEqual([])
  })

  test('batch runs are held to 15 minutes, by their own name', async () => {
    // a batch workflow that also runs for other events: only a dispatched run whose title names its commit is a batch run
    const gates = async (repo: string, minutes: number) => {
      const dispatched = { repo, until: T0, event: 'workflow_dispatch', workflow: 'apple.yml' }
      await runs({ ...dispatched, count: 5, minutes, title: `CI full run of ${'a'.repeat(40)}` })
      await runs({ ...dispatched, count: 9, minutes: 60 })
      const facts = await readWindowFacts(db.sql, {
        from: ago(7 * DAY),
        to: T0,
        baseline: true,
        peakBudgetMib: new Map(),
        ci: new Map([[repo, { push: false, workflow: 'ci.yml', batch: 'apple.yml' }]]),
      })
      return rankCandidates(facts).filter((c) => c.kpi === 'ci_gate_minutes' && c.project === repo)
    }
    // full.yml holds no other kind of run: its runs count whatever their title says
    await runs({
      repo: 'batch-full',
      count: 5,
      minutes: 20,
      until: T0,
      event: 'workflow_dispatch',
      workflow: 'full.yml',
    })
    const full = await readWindowFacts(db.sql, {
      from: ago(7 * DAY),
      to: T0,
      baseline: true,
      peakBudgetMib: new Map(),
      ci: new Map([['batch-full', { push: false, workflow: 'ci.yml', batch: 'full.yml' }]]),
    })
    expect(full.ci?.map((c) => [c.workflow, c.event, c.now.minutes])).toEqual([['full.yml', 'batch', 20]])
    const slow = await gates('batch-slow', 22)
    expect(slow.map((c) => [c.subject, c.value, c.target, c.costMinutes])).toEqual([['apple.yml batch', 22, 15, 35]])
    expect(await gates('batch-quick', 14)).toEqual([])
  })

  test('a second pass files no second', async () => {
    const before = filed.length
    const pass = await throughputPass(deps())
    expect(pass.ok && pass.value.filed).toEqual([])
    expect(filed.length).toBe(before)
  })

  /** The finding's Issue ships and closes done, and the pass marks it. */
  async function ship(project: string, at: Date) {
    const [row] = await db.sql`SELECT issue_id FROM factory.loop_findings
      WHERE loop = 'throughput' AND class = 'ci_gate_minutes' AND repo = ${project}`
    await event(row.issue_id, 'shipped', at, { version: 2, to: 'watching' })
    await db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = ${row.issue_id}`
    now = new Date(at.getTime() + HOUR)
    return throughputPass(deps())
  }

  const readings = async (at: Date) => {
    now = at
    const read = await throughputPass(deps())
    return read.ok
      ? read.value.ledger.filter((l) => l.kpi === 'ci_gate_minutes').map((l) => [l.project, l.status, l.after])
      : read.error
  }

  test('three days after the ship the finding has moved when the median is back, unmeasured under 20 runs', async () => {
    const first = new Date(T0.getTime() + HOUR)
    const next = await ship('gate-slow', first)
    // with one Issue closed, the rise that is runner wait alone is filed, and says so first
    expect(next.ok && next.value.filed.map((f) => f.project)).toEqual(['gate-wait'])
    expect(filed.at(-1)?.text.split('\n')[0]).toStartWith(
      'Why: the rise is runner wait alone: the median runner wait grew by 4 minutes, the median run by 3.5',
    )
    await runs({ repo: 'gate-slow', count: 20, minutes: 6, until: new Date(first.getTime() + 3 * DAY), days: 3 })
    expect(await readings(new Date(first.getTime() + 3 * DAY + HOUR))).toEqual([['gate-slow', 'moved', 6]])

    const second = new Date(first.getTime() + 4 * DAY)
    await ship('gate-wait', second)
    const until = new Date(second.getTime() + 3 * DAY)
    await runs({ repo: 'gate-wait', count: 19, minutes: 6, until, days: 3, workflow: 'apple.yml' })
    expect(await readings(new Date(until.getTime() + HOUR))).toEqual([['gate-wait', 'unmeasured', null]])
  })
})
