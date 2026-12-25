import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { fakeAgw } from '../support/agw.ts'
import { fileBlobStore } from '../../src/adapters/blobs/filesystem.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { askDecision, raiseErrand } from '../../src/app/checkpoints.ts'
import { awayParked, runSignedErrands } from '../../src/app/checkpoints-away.ts'
import { approveErrand } from '../../src/app/checkpoints-approve.ts'
import { screenErrands } from '../../src/app/checkpoints-errands.ts'
import { type CheckpointLoopDeps, tryAnswer, tryAnswerOpen } from '../../src/app/checkpoints-loop.ts'
import { type PageDeps, runCheckpointPass, sendDuePages } from '../../src/app/checkpoints-pages.ts'
import { checkpointUses } from '../../src/app/checkpoints-uses.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import type { Away } from '../../src/domains/capacity/away.ts'
import { awayLookDue, type DecisionForm } from '../../src/domains/checkpoints/decision.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { ok, type Result } from '../../src/kernel/result.ts'

/**
 * The owner's away record acting on the checkpoints (plan row pg-away-park): pages held and cancelled, look Decisions
 * taking their recommendation after a day, signed Errands run, the rest parked and listed. Real Postgres, the test clock.
 */
let db: TestCluster
let blobDir: string

beforeAll(async () => {
  db = await startMigratedCluster()
  blobDir = await mkdtemp('/tmp/factory-blobs-')
})
afterAll(async () => {
  await db.stop()
  await rm(blobDir, { recursive: true, force: true })
})

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** local noon, so the quiet hours never hold a page */
const NOON = new Date(2026, 2, 2, 12, 0)
const clock: FixedClock = fixedClock(NOON.toISOString())
const RELEASE = 'make -C ~/gate deploy-release SHA=78088f16'
const OTHER_RELEASE = 'make -C ~/gate deploy-release SHA=deadbeef'

let deps: CheckpointLoopDeps & PageDeps
let record: Away | null
let sent: string[]
let ran: string[]
/** what the approved command exits with */
let exit: number

const awayFrom = (from: Date, days: number, patch: Partial<Away> = {}): Away => ({
  from,
  until: new Date(from.getTime() + days * DAY),
  reach: 'letter',
  workRepos: 'park',
  freeze: [],
  creditCapUsd: null,
  creditBaselineUsd: null,
  signed: [],
  letterTz: 'UTC',
  setBy: 'owner',
  setAt: from,
  reason: null,
  endedAt: null,
  endedBy: null,
  ...patch,
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock.set(NOON)
  record = awayFrom(new Date(NOON.getTime() - HOUR), 14)
  sent = []
  ran = []
  exit = 0
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    checkpoints: postgresCheckpointStore(tx),
    errands: postgresErrandStore(tx),
    later: postgresLaterStore(tx),
  }))
  deps = {
    uow,
    clock,
    ids: sequentialIds(),
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'https://console.example.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    commands: {
      run: async (command) => {
        ran.push(command)
        return { exit, timedOut: false, output: 'released' }
      },
    },
    agw: fakeAgw({ errandScreen: () => Promise.resolve(ok({ verdict: 'pass', reason: 'a person must approve it' })) }),
    recheckAfterMs: 0,
    notifier: {
      send: (page) => {
        sent.push(page.key)
        return Promise.resolve(ok(undefined))
      },
    },
    awayRead: async () => record,
  }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

async function workingIssue(extra: { kind?: 'incident' } = {}): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo: 'example', title: 'the probe fails', kind: 'bug', origin: 'you', ...extra },
        actor: 'factory',
      },
    }),
  )
  const id = filed.issue.id
  const step = async (name: string, event: AnyIssueEvent) =>
    value(await recordIssueEvent(deps, { issueId: id, key: key('test', id, name), event }))
  await step('settled', { kind: 'settled', payload: {}, actor: 'factory' })
  await step('admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
  await step('lead_started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' })
  return id
}

const FORM = {
  class: 'look',
  whyYours: 'What he sees on the page is his taste.',
  question: 'Which header does the page get?',
  recommendation: 'compact',
  checked: 'Built both and looked at them.',
  options: [
    { label: 'compact', leadsTo: 'one line header', reversible: true, cost: 'a day to change' },
    { label: 'wide', leadsTo: 'two line header', reversible: true, cost: 'a day to change' },
  ],
  noAnswer: { consequence: 'The lead keeps the old header.' },
}

const ask = async (issueId: IssueId, patch: Record<string, unknown> = {}) => {
  // a look can no longer be asked: seed one as a spend Decision, then store it as the look an earlier lead raised
  const { class: wanted = 'look', ...rest } = patch
  const asked = value(
    await askDecision(deps, {
      issueId,
      attempt: 1,
      form: { ...FORM, ...rest, class: wanted === 'look' ? 'spend' : wanted },
    }),
  )
  if (asked.decision === null) throw new Error(`expected a Decision, got: ${asked.say}`)
  if (wanted === 'look') await db.sql`UPDATE factory.decisions SET class = 'look' WHERE id = ${asked.decision.id}`
  return asked.decision
}

const decisionRow = async (id: string) => (await db.sql`SELECT * FROM factory.decisions WHERE id = ${id}`)[0]
const errandRow = async (id: string) => (await db.sql`SELECT * FROM factory.errands WHERE id = ${id}`)[0]
type PageRow = { key: string; sent_at: Date | null; cancelled_at: Date | null }
const pageRows = async (): Promise<PageRow[]> => {
  const rows: PageRow[] = await db.sql`SELECT key, sent_at, cancelled_at FROM factory.checkpoint_pages ORDER BY key`
  return rows
}

describe('a look Decision while he is away', () => {
  test('takes the recommendation at 24 hours and not at 23', async () => {
    const issueId = await workingIssue()
    const decision = await ask(issueId)
    clock.advance(23 * HOUR)
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'open', settledBy: null })
    clock.advance(HOUR)
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'answered', settledBy: 'default' })
    expect(await decisionRow(decision.id)).toMatchObject({
      answer: 'compact',
      settled_by: 'default',
      source: 'away: no answer within 24 hours, the recommendation taken',
    })
    const [note] = await db.sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted'`
    expect(JSON.stringify(note?.payload)).toContain(`factory issue note ${Number(issueId.slice('issue_'.length))}`)
    // the answer's page is cancelled with it, and nothing is paged
    expect(value(await sendDuePages(deps)).sent).toEqual([])
  })

  test('is left alone with no record, with an ended one, and when its recommendation is not reversible', async () => {
    const issueId = await workingIssue()
    const decision = await ask(issueId)
    record = null
    clock.advance(25 * HOUR)
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'open' })
    record = awayFrom(new Date(NOON.getTime() - HOUR), 1)
    expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'open' })

    const second = await workingIssue()
    const irreversible = await ask(second, {
      recommendation: 'wide',
      options: [
        { label: 'compact', leadsTo: 'one line header', reversible: true, cost: 'a day' },
        { label: 'wide', leadsTo: 'two line header', reversible: false, cost: 'gone for good' },
      ],
    })
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14)
    clock.advance(DAY)
    expect(value(await tryAnswer(deps, irreversible.id))).toMatchObject({ status: 'open' })
  })

  test('is never taken for a class that parks: spend, direction, irreversible, people, security', async () => {
    const decisions = []
    for (const decisionClass of ['spend', 'direction', 'irreversible', 'people', 'security']) {
      decisions.push(await ask(await workingIssue(), { class: decisionClass }))
    }
    clock.advance(10 * DAY)
    for (const decision of decisions) {
      expect(value(await tryAnswer(deps, decision.id))).toMatchObject({ status: 'open', settledBy: null })
    }
    expect(value(await tryAnswerOpen(deps)).every((outcome) => outcome.status === 'open')).toBe(true)
  })

  test('awayLookDue reads the form alone', () => {
    const form = {
      ...FORM,
      exhibit: null,
      artifact: null,
      noAnswer: { ...FORM.noAnswer, default: null, waitMinutes: null },
    }
    const at = (hours: number) => new Date(NOON.getTime() + hours * HOUR)
    expect(awayLookDue(form as unknown as DecisionForm, at(0), at(24))).toBe('compact')
    expect(awayLookDue(form as unknown as DecisionForm, at(0), at(23))).toBeNull()
    const own = { ...form, noAnswer: { ...form.noAnswer, default: 'wide', waitMinutes: 60 } }
    expect(awayLookDue(own as unknown as DecisionForm, at(0), at(48))).toBeNull()
  })
})

describe('an Errand while he is away', () => {
  const raise = async (issueId: IssueId, cmd: string) =>
    value(
      await raiseErrand(deps, {
        issueId,
        attempt: 1,
        raw: { summary: 'Release it', need: 'hands', tried: 'looked for a route: none', cmd },
      }),
    ).errand

  test('with a signed command runs once, and one with another command does not', async () => {
    // whitespace and a trailing ";" are no difference, a different SHA is
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14, { signed: [RELEASE] })
    const signed = await raise(await workingIssue(), `${RELEASE.replace('make -C', 'make  -C')} ;`)
    const other = await raise(await workingIssue(), OTHER_RELEASE)
    expect(value(await screenErrands(deps)).map((screened) => screened.outcome)).toEqual([
      'reached_owner',
      'reached_owner',
    ])

    const started = value(await runSignedErrands(deps))
    expect(started.map((run) => run.errand.id)).toEqual([signed.id])
    expect(started[0]?.errand.approvalRelayedBy).toBe('away')
    await Promise.all(started.map((run) => run.done))
    expect(ran).toHaveLength(1)
    expect(ran[0]).toContain('SHA=78088f16')
    expect(await errandRow(signed.id)).toMatchObject({ closed_kind: 'done', approval_relayed_by: 'away' })
    expect((await errandRow(signed.id))?.done_note).toContain('run by away')
    expect(await errandRow(other.id)).toMatchObject({ done_at: null, approved_at: null, run_status: null })

    // once: another pass runs nothing, and the other one never runs
    expect(value(await runSignedErrands(deps))).toEqual([])
    expect(ran).toHaveLength(1)
  })

  test('whose command holds a newline is never matched to a signed one', async () => {
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14, { signed: ['make deploy'] })
    const second = await raise(await workingIssue(), 'make\ndeploy')
    value(await screenErrands(deps))
    expect(value(await runSignedErrands(deps))).toEqual([])
    expect(ran).toEqual([])
    expect(await errandRow(second.id)).toMatchObject({ approved_at: null })
  })

  test('runs by the checkpoints pass, and not with the record inactive or nothing signed', async () => {
    const issueId = await workingIssue()
    const errand = await raise(issueId, RELEASE)
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14, { signed: [RELEASE] })
    clock.advance(15 * DAY)
    const report = value(await runCheckpointPass(deps))
    expect(report.errands).toEqual([{ errand: errand.id, outcome: 'reached_owner' }])
    expect(report.signed).toEqual([])
    expect(ran).toEqual([])

    clock.set(NOON)
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14, { signed: [] })
    expect(value(await runSignedErrands(deps))).toEqual([])
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14, { signed: [RELEASE] })
    const passed = value(await runCheckpointPass(deps))
    expect(passed.signed).toEqual([errand.id])
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(ran).toHaveLength(1)
  })
})

describe('the loop alone, with no caller of the pass', () => {
  const raise = async (cmd: string) =>
    value(
      await raiseErrand(deps, {
        issueId: await workingIssue(),
        attempt: 1,
        raw: { summary: 'Release it', need: 'hands', tried: 'looked for a route: none', cmd },
      }),
    ).errand
  /** the tick never waits for the command, so the test does: until no run is marked as going */
  const settled = async () => {
    for (let i = 0; i < 200; i++) {
      const [row] =
        await db.sql`SELECT count(*)::int AS n FROM factory.errands WHERE run_status = 'running' AND done_at IS NULL`
      if (row?.n === 0) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('the approved run did not end')
  }

  test('a signed command runs once while he is away, not before and not on the next tick; another SHA never', async () => {
    record = awayFrom(new Date(NOON.getTime() + HOUR), 14, { signed: [RELEASE] })
    const signed = await raise(RELEASE)
    const other = await raise(OTHER_RELEASE)
    const uses = checkpointUses(deps)
    exit = 1
    expect(value(await uses.look()).signed).toEqual([])
    expect(await errandRow(signed.id)).toMatchObject({ approved_at: null, run_status: null })

    clock.advance(2 * HOUR)
    expect(value(await uses.look()).signed).toEqual([signed.id])
    await settled()
    // it failed, so the Errand is still open: only the approval keeps the next tick from it
    expect(await errandRow(signed.id)).toMatchObject({ done_at: null, run_status: 'failed' })
    expect(value(await uses.look()).signed).toEqual([])
    expect(ran).toHaveLength(1)
    expect(ran[0]).toContain('SHA=78088f16')
    expect(await errandRow(other.id)).toMatchObject({ approved_at: null, run_status: null })
  })

  test('a pass whose list was read before the first run is refused; his own Approve runs it again', async () => {
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14, { signed: [RELEASE] })
    const errand = await raise(RELEASE)
    exit = 1
    value(await checkpointUses(deps).look())
    await settled()

    const late = await approveErrand(deps, { errandId: errand.id, relayedBy: 'away' })
    expect(late).toMatchObject({ ok: false, error: { kind: 'machine_refused' } })
    expect(ran).toHaveLength(1)
    expect(await errandRow(errand.id)).toMatchObject({ run_status: 'failed', run_attempts: 1 })

    exit = 0
    await value(await approveErrand(deps, { errandId: errand.id })).done
    expect(ran).toHaveLength(2)
    expect(await errandRow(errand.id)).toMatchObject({ closed_kind: 'done', approval_relayed_by: null })
  })

  test('a failing first step is reported and leaves the later ones running, the Spec step among them', async () => {
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14, { signed: [RELEASE] })
    const errand = await raise(RELEASE)
    let specsAsked = 0
    const broken: typeof deps = {
      ...deps,
      away: {
        clock,
        get uow(): never {
          throw new Error('the away stores are gone')
        },
      } as unknown as NonNullable<PageDeps['away']>,
      uow: {
        ...deps.uow,
        run: (work) =>
          deps.uow.run((stores) =>
            work({
              ...stores,
              checkpoints: {
                ...stores.checkpoints,
                undecidedSpecs: (now, limit) => {
                  specsAsked++
                  return stores.checkpoints.undecidedSpecs(now, limit)
                },
              },
            }),
          ),
      },
    }
    const looked = await checkpointUses(broken).look()
    expect(looked).toMatchObject({ ok: false, error: { kind: 'refused' } })
    expect(JSON.stringify(looked)).toContain('the away stores are gone')
    expect(specsAsked).toBe(1)
    await settled()
    expect(ran).toHaveLength(1)
    expect(await errandRow(errand.id)).toMatchObject({ approval_relayed_by: 'away' })
  })
})

describe('pages while he is away', () => {
  test('only an incident is sent, and a page planned in the window is cancelled at its end', async () => {
    // a page planned before the window began is no part of it
    record = awayFrom(new Date(NOON.getTime() + HOUR), 14)
    const before = await ask(await workingIssue())
    value(await tryAnswerOpen(deps))
    clock.advance(2 * HOUR)
    const ordinary = await ask(await workingIssue(), { question: 'Which footer does the page get?' })
    const incident = await ask(await workingIssue({ kind: 'incident' }), { class: 'direction' })
    value(await tryAnswerOpen(deps))
    expect(await pageRows()).toHaveLength(3)

    expect(value(await sendDuePages(deps)).sent).toEqual([key('page', 'decision', incident.id)])
    expect(value(await sendDuePages(deps)).sent).toEqual([])

    clock.set(new Date(record.until.getTime() + HOUR))
    expect(value(await sendDuePages(deps)).sent).toEqual([key('page', 'decision', before.id)])
    const rows = await pageRows()
    const byKey = new Map(rows.map((row) => [row.key, row]))
    expect(byKey.get(key('page', 'decision', ordinary.id))?.cancelled_at).not.toBeNull()
    expect(byKey.get(key('page', 'decision', ordinary.id))?.sent_at).toBeNull()
    expect(byKey.get(key('page', 'decision', incident.id))?.cancelled_at).toBeNull()
    expect(sent).toEqual([key('page', 'decision', incident.id), key('page', 'decision', before.id)])
  })

  test('the end mark cancels them the same way, and with no record every page goes', async () => {
    const ordinary = await ask(await workingIssue())
    value(await tryAnswerOpen(deps))
    expect(value(await sendDuePages(deps)).sent).toEqual([])
    record = awayFrom(new Date(NOON.getTime() - HOUR), 14, {
      endedAt: new Date(NOON.getTime() + HOUR),
      endedBy: 'owner',
    })
    clock.advance(2 * HOUR)
    expect(value(await sendDuePages(deps)).sent).toEqual([])
    expect((await pageRows())[0]?.cancelled_at).not.toBeNull()

    record = null
    const next = await ask(await workingIssue(), { question: 'Which sidebar does the page get?' })
    value(await tryAnswerOpen(deps))
    expect(value(await sendDuePages(deps)).sent).toEqual([key('page', 'decision', next.id)])
    expect(ordinary.id).not.toBe(next.id)
  })
})

describe('what parks', () => {
  test('is listed with its age, and so are the defaults taken', async () => {
    const parked = await ask(await workingIssue(), { class: 'spend' })
    const look = await ask(await workingIssue(), { question: 'Which button style does the page get?' })
    const errandIssue = await workingIssue()
    const errand = value(
      await raiseErrand(deps, {
        issueId: errandIssue,
        attempt: 1,
        raw: { summary: 'Release it', need: 'hands', tried: 'none', cmd: OTHER_RELEASE },
      }),
    ).errand
    value(await screenErrands(deps))
    clock.advance(25 * HOUR)
    value(await tryAnswerOpen(deps))

    const listed = value(await awayParked(deps))
    expect(listed.decisions.map((d) => [d.decision, d.class, d.ageMinutes])).toEqual([[parked.id, 'spend', 25 * 60]])
    expect(listed.errands.map((e) => [e.errand, e.signed, e.need])).toEqual([[errand.id, false, 'approval']])
    expect(listed.defaultsTaken.map((d) => [d.decision, d.answer])).toEqual([[look.id, 'compact']])
    expect(listed.defaultsTaken[0]?.ageMinutes).toBe(0)
  })
})
