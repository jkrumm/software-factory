import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { ErrandScreenAnswer } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { fakeAgw, keyedAgw } from '../support/agw.ts'
import { agwPort } from '../../src/adapters/agw/port.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresDeskStore } from '../../src/adapters/postgres/desk-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresReviewStore } from '../../src/adapters/postgres/review-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresVisitStore } from '../../src/adapters/postgres/visit-store.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { prReview } from '../../src/adapters/reviews/pr.ts'
import { awayCappedAgw } from '../../src/app/away-cap.ts'
import { casedAgw } from '../../src/app/case-agw.ts'
import { noteIssue } from '../../src/app/issue-owner.ts'
import { finishErrand, raiseErrand, requestErrand, turnBackErrand } from '../../src/app/checkpoints.ts'
import { syncPlaceErrands } from '../../src/app/checkpoints-sync.ts'
import { approveErrand } from '../../src/app/checkpoints-approve.ts'
import { checkErrandNow } from '../../src/app/checkpoints-check.ts'
import { screenErrands, endRequest, rescreenErrand } from '../../src/app/checkpoints-errands.ts'
import type { CheckpointLoopDeps } from '../../src/app/checkpoints-loop.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { deskLoop, deskPass } from '../../src/app/loops/desk.ts'
import { errandPusher } from '../../src/app/errand-push.ts'
import { joinErrands } from '../../src/app/errand-join.ts'
import { errandsPass } from '../../src/app/loops/errands.ts'
import { reviewsPass } from '../../src/app/loops/reviews.ts'
import { registerVisit } from '../../src/app/visit.ts'
import type { ScreenState } from '../../src/domains/errands/desk.ts'
import type { PushPort, SyncPort } from '../../src/domains/errands/ports.ts'
import { type CheckRun, KEYED_SETTLE_MS } from '../../src/domains/errands/request.ts'
import type { ReviewPort } from '../../src/domains/work/reviews.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { loadErrands } from '../../src/read/issues.ts'
import { readReachedErrands } from '../../src/read/errand-repeats.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'

/**
 * Errands converge (issue 1020) over a real Postgres: an Errand that asks the owner to approve a pull request is turned back
 * and the Issue waits on the pull request; the review poll wakes it when the (fake) `gh` says APPROVED; the orchestrator's
 * turn back ends an Errand wait; and the desk pass closes an Errand whose check exits 1 and pushes one command Errand.
 */
let db: TestCluster
const clock: FixedClock = fixedClock('2026-11-13T08:00:00Z')
const HOUR = 3_600_000
let deps: CheckpointLoopDeps
let checks: Record<string, CheckRun>
/** what the commands an approved Errand runs on the mini were given, and what they come to */
let ran: string[]
let commandRuns: Record<string, CheckRun>
let commandExit: CheckRun
let screened: string[]
let screenAnswer: () => Result<ErrandScreenAnswer>
let pushed: string[]
let pushExit: number
let probeUp: boolean
let probes: number
let screen: ScreenState
let screenLooks: number
let inFlight: number
let ghJson: string
let ghCalls: string[][]

const push: PushPort = {
  push: async (errand) => {
    expect(deps.uow.inTransaction()).toBe(false)
    // one dialog at a time: the next is pushed after this one was answered
    expect(inFlight).toBe(0)
    inFlight++
    pushed.push(errand)
    await Promise.resolve()
    inFlight--
    return ok({ exit: pushExit })
  },
  probe: () => {
    probes++
    return Promise.resolve(probeUp)
  },
  inUse: () => {
    expect(deps.uow.inTransaction()).toBe(false)
    screenLooks++
    return Promise.resolve(screen)
  },
}

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

const stores = (tx: Parameters<Parameters<typeof postgresUnitOfWork>[1]>[0]) => ({
  work: postgresWorkStore(tx),
  checkpoints: postgresCheckpointStore(tx),
  errands: postgresErrandStore(tx),
  later: postgresLaterStore(tx),
  planning: postgresPlanningStore(tx),
  reviews: postgresReviewStore(tx),
  desk: postgresDeskStore(tx),
  visits: postgresVisitStore(tx),
})
const uow = () => postgresUnitOfWork(db.sql, stores)

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock.set(new Date('2026-11-13T08:00:00Z'))
  checks = {}
  ran = []
  commandRuns = {}
  commandExit = { exit: 0, timedOut: false, output: 'released' }
  screened = []
  pushed = []
  pushExit = 75
  probeUp = false
  probes = 0
  screen = 'active'
  screenLooks = 0
  inFlight = 0
  ghCalls = []
  ghJson = JSON.stringify({
    state: 'OPEN',
    reviewDecision: 'REVIEW_REQUIRED',
    author: { login: 'me' },
    reviews: [],
    comments: [],
  })
  screenAnswer = () => ok({ verdict: 'pass', reason: 'a person must do it' })
  deps = {
    uow: uow(),
    clock,
    ids: sequentialIds(),
    blobs: { put: async () => err(portError('unreadable', 'x')), get: async () => err(portError('unreadable', 'x')) },
    consoleUrl: 'https://console.example.test',
    checks: {
      run: (command) => {
        expect(deps.uow.inTransaction()).toBe(false)
        return Promise.resolve(checks[command] ?? { exit: 0, timedOut: false, output: '' })
      },
    },
    commands: {
      run: (command) => {
        expect(deps.uow.inTransaction()).toBe(false)
        ran.push(command)
        return Promise.resolve(commandRuns[command] ?? commandExit)
      },
    },
    agw: fakeAgw({
      errandScreen: (request) => {
        expect(deps.uow.inTransaction()).toBe(false)
        screened.push(request.errand.id)
        return Promise.resolve(screenAnswer())
      },
    }),
    recheckAfterMs: 0,
  }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const record = async (issueId: IssueId, name: string, event: AnyIssueEvent) =>
  value(await recordIssueEvent(deps, { issueId, key: key('test', issueId, name), event }))

async function workingIssue(
  repo = '/w/work-repo-1',
  kind: 'feature' | 'incident' = 'feature',
  plan?: string,
): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo, title: 'ship the change', kind, origin: 'you', ...(plan ? { plan } : {}) },
        actor: 'factory',
      },
    }),
  )
  const id = filed.issue.id
  await record(id, 'settled', { kind: 'settled', payload: {}, actor: 'factory' })
  await record(id, 'admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
  await record(id, 'lead_started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' })
  return id
}

const raise = async (issueId: IssueId, raw: Record<string, unknown>) =>
  value(
    await raiseErrand(deps, {
      issueId,
      attempt: 1,
      raw: { need: 'hands', ...(raw.cmd ? {} : { host: 'portal' }), tried: 'looked for a route: none', ...raw },
    }),
  )
const issueRow = async (id: string) => (await db.sql`SELECT * FROM factory.issues WHERE id = ${id}`)[0]
const errandRow = async (id: string) => (await db.sql`SELECT * FROM factory.errands WHERE id = ${id}`)[0]
const noteEffects = async (id: string) =>
  Number(
    (
      await db.sql`SELECT count(*)::int AS n FROM factory.issue_effects WHERE issue_id = ${id} AND kind = 'note_lead'`
    )[0]?.n,
  )

/** `gh` as the fake the scenarios script: every call is recorded and answers `ghJson`. */
const fakeGh = prReview({
  run: (cmd) => {
    ghCalls.push(cmd)
    return Promise.resolve({ exitCode: 0, stdout: ghJson })
  },
})
const reviews = () => {
  const port: ReviewPort = fakeGh
  return { uow: deps.uow as never, clock, ids: deps.ids, port }
}

describe('an Errand that asks the owner to approve a pull request', () => {
  test('is turned away by the screen and the Issue waits on the pull request, not on the owner', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId, {
      summary: 'Approve and merge PR #91',
      detail: "The owner's approval or admin squash merge is needed on pull request #91.",
    })
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'turned_away' }])
    // the rule decided: the screen workflow was never asked, and the Errand never reached the owner
    expect(screened).toEqual([])
    expect(await issueRow(issueId)).toMatchObject({ state: 'waiting', wait_reason: 'external' })
    expect(await errandRow(raised.errand.id)).toMatchObject({ closed_kind: 'turned_away', reached_owner_at: null })
    expect((await readNeeds(db.sql, clock.now())).items).toEqual([])
    const [event] = await db.sql`
      SELECT actor, wait FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(event).toMatchObject({ actor: 'factory', wait: { reason: 'external', holds: { id: '#91' } } })
  })

  test('is woken by the review poll when gh reports APPROVED, and the lead is told', async () => {
    const issueId = await workingIssue()
    await raise(issueId, { summary: 'Approve and merge PR #91' })
    value(await screenErrands(deps))
    const effectsBefore = await noteEffects(issueId)

    // nothing yet: the PR is open and wants a review; the first look is the baseline
    expect(value(await reviewsPass(reviews()))).toMatchObject({ looked: 1, woken: [], problems: [] })
    expect(ghCalls.at(-1)?.join(' ')).toContain('pr view 91')

    // a comment by the author is not a reviewer's, and one by someone else is
    ghJson = JSON.stringify({
      state: 'OPEN',
      reviewDecision: 'REVIEW_REQUIRED',
      author: { login: 'me' },
      reviews: [],
      comments: [{ author: { login: 'me' } }],
    })
    expect(value(await reviewsPass(reviews())).woken).toEqual([])

    ghJson = JSON.stringify({
      state: 'OPEN',
      reviewDecision: 'APPROVED',
      author: { login: 'me' },
      reviews: [{ author: { login: 'them' }, state: 'APPROVED' }],
      comments: [],
    })
    expect(value(await reviewsPass(reviews())).woken).toEqual([issueId])
    expect(await issueRow(issueId)).toMatchObject({ state: 'working', wait_reason: null })
    expect(await noteEffects(issueId)).toBe(effectsBefore + 1)
    const [woken] = await db.sql`
      SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'woken'`
    expect(woken?.payload.detail).toBe('#91: the pull request was approved')
    // a replay wakes nothing twice
    expect(value(await reviewsPass(reviews())).looked).toBe(0)
  })

  test('a new review comment, a request for changes and a merge each wake it', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [
        { state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED', comments: [{ author: { login: 'them' } }] },
        'a reviewer commented',
      ],
      [{ state: 'OPEN', reviewDecision: 'CHANGES_REQUESTED' }, 'a reviewer requested changes'],
      [{ state: 'MERGED', reviewDecision: 'APPROVED' }, 'the pull request was merged'],
    ]
    for (const [body, reason] of cases) {
      await resetMigrated(db.sql)
      const issueId = await workingIssue()
      await raise(issueId, { summary: 'Approve PR #7' })
      value(await screenErrands(deps))
      // the first look is the baseline for comments, so a comment must come after it
      ghJson = JSON.stringify({
        author: { login: 'me' },
        reviews: [],
        comments: [],
        state: 'OPEN',
        reviewDecision: 'REVIEW_REQUIRED',
      })
      value(await reviewsPass(reviews()))
      ghJson = JSON.stringify({ author: { login: 'me' }, reviews: [], comments: [], ...body })
      expect(value(await reviewsPass(reviews())).woken).toEqual([issueId])
      const [woken] = await db.sql`SELECT payload FROM factory.issue_events WHERE kind = 'woken'`
      expect(woken?.payload.detail).toBe(`#7: ${reason}`)
    }
  })

  test('a pull request that cannot be read changes nothing and is named', async () => {
    const issueId = await workingIssue()
    await raise(issueId, { summary: 'Approve PR #91' })
    value(await screenErrands(deps))
    ghJson = 'not json'
    const pass = value(await reviewsPass(reviews()))
    expect(pass.woken).toEqual([])
    expect(pass.problems[0]).toContain('did not answer with JSON')
    expect(await issueRow(issueId)).toMatchObject({ state: 'waiting', wait_reason: 'external' })
  })
})

describe("an owner's note on a review wait", () => {
  /** an Issue waiting on the review of PR #91, its lead's session never to be heard from again */
  const reviewWait = async (): Promise<IssueId> => {
    const issueId = await workingIssue()
    await raise(issueId, { summary: 'Approve and merge PR #91' })
    value(await screenErrands(deps))
    expect(await issueRow(issueId)).toMatchObject({ state: 'waiting', wait_reason: 'external' })
    return issueId
  }

  test('ends the wait at once and plans the note for the lead, which a started lead then reads', async () => {
    const issueId = await reviewWait()
    const effectsBefore = await noteEffects(issueId)
    const noted = value(
      await noteIssue(deps, {
        issueId,
        text: 'no human review is coming: rebase and merge',
        actor: 'owner',
        call: 'n1',
      }),
    )
    expect(noted.noted).toMatchObject({ result: 'applied', issue: { state: 'working' } })
    expect(await issueRow(issueId)).toMatchObject({ state: 'working', wait_reason: null })
    // the one note_lead carries the note: a lead that is gone or dormant is revived with it, never typed to no one
    expect(await noteEffects(issueId)).toBe(effectsBefore + 1)
    const [effect] = await db.sql`
      SELECT payload FROM factory.issue_effects WHERE issue_id = ${issueId} AND kind = 'note_lead' ORDER BY (payload->>'version')::int DESC LIMIT 1`
    expect(effect?.payload.version).toBe(noted.noted.issue.version)
  })

  test('with --wake is one wake, not a wake that failed on a working Issue', async () => {
    const issueId = await reviewWait()
    const noted = value(await noteIssue(deps, { issueId, text: 'go on', actor: 'owner', wake: true, call: 'w1' }))
    expect(noted.woken).not.toBeNull()
    expect(noted.woken?.result).toBe('applied')
    expect(noted.woken?.issue.state).toBe('working')
    const woken = await db.sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'woken'`
    expect(woken.length).toBe(0)
  })

  test('is carried without ending a wait for a member, the factory or a plain timer wait', async () => {
    const issueId = await reviewWait()
    value(await noteIssue(deps, { issueId, text: 'fyi', actor: 'factory', call: 'f1' }))
    value(await noteIssue(deps, { issueId, text: 'fyi', actor: 'team:queue-manager', call: 'm1' }))
    expect(await issueRow(issueId)).toMatchObject({ state: 'waiting', wait_reason: 'external' })
  })

  test('stored before the wake existed, it ends the wait on the next review pass without a look at the pull request', async () => {
    const issueId = await reviewWait()
    // a note the machine kept waiting (a member's), as the owner's was before the table ended the wait with it
    value(await noteIssue(deps, { issueId, text: 'rebase and merge it', actor: 'team:queue-manager', call: 'old' }))
    expect(value(await reviewsPass(reviews()))).toMatchObject({ woken: [], problems: [] })
    await db.sql`UPDATE factory.issue_events SET actor = 'owner' WHERE issue_id = ${issueId} AND kind = 'noted'`
    const calls = ghCalls.length
    const effectsBefore = await noteEffects(issueId)
    expect(value(await reviewsPass(reviews())).woken).toEqual([issueId])
    expect(ghCalls.length).toBe(calls)
    expect(await issueRow(issueId)).toMatchObject({ state: 'working', wait_reason: null })
    expect(await noteEffects(issueId)).toBe(effectsBefore + 1)
    const [woken] = await db.sql`
      SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'woken'`
    expect(woken?.payload.detail).toBe("the owner's note")
  })
})

describe('turning an Errand back', () => {
  test("the orchestrator's turn back ends the wait, closes it turned_back and the lead hears the note", async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId, { summary: 'Rotate the staging token in the portal' })
    value(await screenErrands(deps))
    const effectsBefore = await noteEffects(issueId)
    const turned = value(
      await turnBackErrand(deps, { errandId: raised.errand.id, note: 'a token can do it', by: 'orchestrator' }),
    )
    expect(turned).toMatchObject({ result: 'applied', issue: { state: 'working' } })
    expect(await errandRow(raised.errand.id)).toMatchObject({
      closed_kind: 'turned_back',
      closed_by: 'orchestrator',
      done_note: 'a token can do it',
    })
    expect(await noteEffects(issueId)).toBe(effectsBefore + 1)
    const [event] = await db.sql`
      SELECT actor, payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_turned_back'`
    expect(event).toMatchObject({ actor: 'orchestrator', payload: { note: 'a token can do it' } })
    expect(value(await turnBackErrand(deps, { errandId: raised.errand.id, note: 'again', by: 'owner' }))).toMatchObject(
      {
        result: 'replayed',
      },
    )
  })
})

describe('the desk pass', () => {
  // a request whose dialog is the desk's to show; `ask-human` shows its own
  const macbook = (text: string, command: string, key: string, source = 'agent') =>
    requestErrand(deps, { raw: { source, text, command, key, where: 'macbook' } })

  /** An incident's command: the one whose dialog opens by itself. */
  const urgent = async (summary: string, cmd: string, check?: string) => {
    const raised = await raise(await workingIssue('example', 'incident'), {
      summary,
      cmd,
      host: 'macbook',
      ...(check ? { check } : {}),
    })
    value(await screenErrands(deps))
    return raised.errand.id
  }
  const run = async () => value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
  const later = (ms: number) => clock.set(new Date(clock.now().getTime() + ms))
  const sittingPages = async () =>
    (await db.sql`SELECT body, link FROM factory.checkpoint_pages WHERE checkpoint = 'sitting'`) as unknown[]
  /** He leaves the Console for three hours and comes back. */
  const comeBack = async () => {
    value(await registerVisit(deps.uow as never, clock.now()))
    later(3 * HOUR)
    value(await registerVisit(deps.uow as never, clock.now()))
    later(1_000)
  }

  test('a second look within the hour takes the first one’s answer, though the case file moved: no second model run', async () => {
    const raised = await raise(await workingIssue(), { summary: 'Press the button on the router' })
    value(await screenErrands(deps))
    expect((await errandRow(raised.errand.id)).reached_owner_at).not.toBeNull()

    const agw = await keyedAgw({ answer: { verdict: 'turn_away', reason: 'The lead can do it over ssh.' } })
    let reads = 0
    // as `main.ts` composes them: the away cap, the case file, the port
    const composed = awayCappedAgw(
      casedAgw(agwPort({ bin: agw.bin }), {
        read: async () => ({
          repo: 'work-repo-1',
          checkout: null,
          worktree: null,
          transcript: null,
          case: { plan: `the case as read ${++reads}` },
        }),
        agents: async () => ok(''),
        directoryThere: async () => false,
      }),
      { away: async () => ok(null), spend: async () => null, now: () => clock.now() },
    )
    // the first look was cut off by a restart after agw had the call, so its answer was never recorded
    let cut = true
    const agwOf: typeof composed = {
      run: async (...call) => {
        const answer = await composed.run(...call)
        if (!cut) return answer
        cut = false
        return err(portError('gone', 'the server stopped'))
      },
    }
    expect(value(await rescreenErrand({ ...deps, agw: agwOf }, raised.errand.id))).toBe('kept')
    later(10 * 60_000)
    expect(value(await rescreenErrand({ ...deps, agw: agwOf }, raised.errand.id))).toBe('turned_away')
    expect([reads, (await agw.runs()).length, (await agw.waits()).length]).toEqual([2, 1, 1])
  })

  test('no command opens a dialog by itself: at his return one notice, at most once in six hours', async () => {
    for (const [n, cmd] of ['make keys', 'make secrets-seed', 'make relogin'].entries())
      value(await macbook(`Step ${n}`, cmd, `k${n}`))
    value(await screenErrands(deps))
    await run()
    await comeBack()
    expect(await run()).toMatchObject({ returned: true, noticed: true, pushed: [] })
    later(HOUR)
    await comeBack()
    expect(await run()).toMatchObject({ returned: true, noticed: false, pushed: [] })
    expect(pushed).toEqual([])
    expect(await sittingPages()).toEqual([
      {
        body: 'Something waits for you here, whenever you like',
        link: 'https://console.example.test/yours/sitting',
      },
    ])
    later(4 * HOUR)
    await comeBack()
    expect(await run()).toMatchObject({ noticed: true })
  })

  test("an incident does not push beside the asker's own dialog", async () => {
    const asked = value(await macbook('Reload the keys with Touch ID', 'make keys', 'keys', 'ask-human'))
    later(KEYED_SETTLE_MS)
    value(await screenErrands(deps))
    const joined = await raise(await workingIssue('example', 'incident'), {
      summary: 'Reload the keys with Touch ID',
      cmd: 'make keys',
      host: 'macbook',
    })
    expect(joined).toMatchObject({ result: 'joined', errand: { id: asked.errand.id } })
    await run()
    expect(pushed).toEqual([])
  })

  test("an incident's command opens its dialog at once", async () => {
    const id = await urgent('Restart the tunnel', 'make tunnel')
    expect(await run()).toMatchObject({ pushed: [id] })
    expect(pushed).toEqual([id])
  })

  describe('his Run', () => {
    const pusher = (dialogs = new Set<string>()) =>
      errandPusher({ checkpoints: deps, desk: deps.uow as never, push, dialogs })

    test('shows the stored command once, also when pressed twice at once', async () => {
      const asked = value(await macbook('Renew the cache', 'make secrets-seed', 'reseal'))
      value(await screenErrands(deps))
      const press = pusher()
      const both = await Promise.all([press(asked.errand.id), press(asked.errand.id)])
      expect(both).toEqual([ok('shown'), ok('shown')])
      // the dialog opens in the background: wait for it, then a little, for a second one that must not come
      for (let i = 0; i < 200 && pushed.length === 0; i++) await Bun.sleep(10)
      await Bun.sleep(50)
      expect(pushed).toEqual([asked.errand.id])
    })

    test('leaves no wait for the screen behind: he presses it again, and no pass counts it as his return', async () => {
      const asked = value(await macbook('Renew the cache', 'make secrets-seed', 'reseal'))
      value(await screenErrands(deps))
      await run()
      screen = 'idle'
      pushExit = 75
      expect(await pusher()(asked.errand.id)).toEqual(ok('shown'))
      await Bun.sleep(100)
      expect(await errandRow(asked.errand.id)).toMatchObject({ screen_wait: null })
      // a wait stored before this rule makes no return either
      await db.sql`UPDATE factory.errands SET screen_wait = 'locked' WHERE id = ${asked.errand.id}`
      screen = 'active'
      screenLooks = 0
      expect((await run()).returned).toBe(false)
      expect(screenLooks).toBe(0)
    })

    test("refuses a command that exited 0, and one whose asker's own dialog may be open", async () => {
      const ran = value(await macbook('Renew the cache', 'make secrets-seed', 'reseal'))
      const asked = value(await macbook('Reload the keys with Touch ID', 'make keys', 'keys', 'ask-human'))
      later(KEYED_SETTLE_MS)
      value(await screenErrands(deps))
      await db.sql`UPDATE factory.errands SET run_status = 'done' WHERE id = ${ran.errand.id}`
      for (const id of [ran.errand.id, asked.errand.id]) {
        expect(await pusher()(id)).toMatchObject({ ok: false, error: { kind: 'invalid' } })
      }
      expect(pushed).toEqual([])
    })

    test('says locked or not reached and shows nothing', async () => {
      const asked = value(await macbook('Renew the cache', 'make secrets-seed', 'reseal'))
      value(await screenErrands(deps))
      screen = 'locked'
      expect(await pusher()(asked.errand.id)).toEqual(ok('locked'))
      screen = 'silent' as ScreenState
      expect(await pusher()(asked.errand.id)).toEqual(ok('not_reached'))
      expect(pushed).toEqual([])
    })

    test('the desk loop opens no second dialog for the one his Run holds open', async () => {
      const id = await urgent('Restart the collector', 'make collector')
      const dialogs = new Set<string>([id])
      const loop = deskLoop(
        { intervalMs: 0, said: () => undefined },
        { checkpoints: deps, desk: deps.uow as never, push, dialogs, sync: {} as SyncPort },
      )
      loop.force()
      value(await loop.spec.run())
      expect(pushed).toEqual([])
      dialogs.clear()
      loop.force()
      value(await loop.spec.run())
      expect(pushed).toEqual([id])
    })

    test('refuses an Errand without a command by name, and a closed one', async () => {
      const issueId = await workingIssue('example')
      const bare = await raise(issueId, { summary: 'Plug in the sensor' })
      const refused = await pusher()(bare.errand.id)
      expect(!refused.ok && 'detail' in refused.error ? refused.error.detail : '').toContain(
        'Plug in the sensor): it has no command',
      )
      value(await finishErrand(deps, { errandId: bare.errand.id, note: null }))
      const closed = await pusher()(bare.errand.id)
      expect(!closed.ok && 'detail' in closed.error ? closed.error.detail : '').toContain('closed already')
      expect(pushed).toEqual([])
    })
  })

  describe('the page of an Errand', () => {
    const pagesOf = async (id: string) =>
      (await db.sql`SELECT body FROM factory.checkpoint_pages WHERE checkpoint = ${id}`) as { body: string }[]
    const reachedFor = async (issueId: IssueId, summary: string) => {
      const raised = await raise(issueId, { summary })
      value(await screenErrands(deps))
      return raised.errand.id
    }

    test('a building plan that joins an Errand already with him pages it, once', async () => {
      const id = await reachedFor(await workingIssue('example'), 'Plug in the sensor')
      for (const plan of ['example/build', 'example/more']) {
        await raise(await workingIssue('example', 'feature', plan), { summary: 'Plug in the sensor' })
      }
      expect(await pagesOf(id)).toHaveLength(1)
    })

    test("an incident's page is filed under the incident, also when a building plan waits too", async () => {
      const incident = await workingIssue('example', 'incident')
      const first = await raise(incident, { summary: 'Plug in the sensor' })
      await raise(await workingIssue('example', 'feature', 'example/build'), { summary: 'Plug in the sensor' })
      value(await screenErrands(deps))
      const rows =
        (await db.sql`SELECT issue_id FROM factory.checkpoint_pages WHERE checkpoint = ${first.errand.id}`) as {
          issue_id: string
        }[]
      expect(rows).toEqual([{ issue_id: incident }])
    })

    test('an incident that joins a page still unsent takes it over, so quiet hours do not hold it', async () => {
      const id = await reachedFor(await workingIssue('example', 'feature', 'example/build'), 'Plug in the sensor')
      const incident = await workingIssue('example', 'incident')
      await raise(incident, { summary: 'Plug in the sensor' })
      const rows = await db.sql`SELECT issue_id FROM factory.checkpoint_pages WHERE checkpoint = ${id}`
      expect([...rows]).toEqual([{ issue_id: incident }])
    })

    test('Run refuses a command that has not passed the screen', async () => {
      const raised = await raise(await workingIssue('example'), {
        summary: 'Restart the collector',
        cmd: 'make collector',
        host: 'macbook',
      })
      const refused = await errandPusher({ checkpoints: deps, desk: deps.uow as never, push, dialogs: new Set() })(
        raised.errand.id,
      )
      expect(!refused.ok && 'detail' in refused.error ? refused.error.detail : '').toContain('not reached you yet')
      expect(pushed).toEqual([])
    })

    test('a corrected request that ends tonight sends no second page', async () => {
      const ask = (text: string) =>
        requestErrand(deps, {
          raw: { source: 'agent', text, key: 'renew', where: 'any', need: 'hands', expires: '2h' },
        })
      const first = value(await ask('Renew the certificate')).errand.id
      value(await screenErrands(deps))
      later(KEYED_SETTLE_MS)
      value(await screenErrands(deps))
      expect(await pagesOf(first)).toHaveLength(1)
      await db.sql`UPDATE factory.checkpoint_pages SET sent_at = ${clock.now()} WHERE checkpoint = ${first}`
      const second = value(await ask('Renew the certificate today')).errand.id
      later(KEYED_SETTLE_MS)
      value(await screenErrands(deps))
      expect(second).not.toBe(first)
      expect(await pagesOf(second)).toEqual([])
    })

    test('a matter paged under one Errand sends no second page when it is joined into another', async () => {
      const kept = await reachedFor(await workingIssue('example'), 'Plug in the sensor')
      const paged = await reachedFor(
        await workingIssue('example', 'feature', 'example/build'),
        'Connect the sensor to power',
      )
      expect(await pagesOf(paged)).toHaveLength(1)
      // a sent page stays sent through the join, an unsent one is cancelled and the survivor's replaces it
      await db.sql`UPDATE factory.checkpoint_pages SET sent_at = ${clock.now()} WHERE checkpoint = ${paged}`
      value(await joinErrands(deps, { errandId: paged, into: kept, by: 'orchestrator' } as never))
      expect(await pagesOf(kept)).toEqual([])
    })

    test('a survivor that reaches him only after the join still counts the page sent for the one it took over', async () => {
      const paged = await reachedFor(
        await workingIssue('example', 'feature', 'example/build'),
        'Connect the sensor to power',
      )
      await db.sql`UPDATE factory.checkpoint_pages SET sent_at = ${clock.now()} WHERE checkpoint = ${paged}`
      const late = (await raise(await workingIssue('example'), { summary: 'Plug in the sensor' })).errand.id
      value(await joinErrands(deps, { errandId: paged, into: late, by: 'orchestrator' } as never))
      value(await screenErrands(deps))
      expect(await pagesOf(late)).toEqual([])
    })

    test('nobody of a building plan waits: no page', async () => {
      const id = await reachedFor(await workingIssue('example'), 'Plug in the sensor')
      expect(await pagesOf(id)).toEqual([])
    })

    test('one that holds a plan pages once, with what stops', async () => {
      const issueId = await workingIssue('example', 'feature', 'example/build')
      const id = await reachedFor(issueId, 'Plug in the sensor')
      const [page] = await pagesOf(id)
      expect(page?.body).toContain('Plug in the sensor')
      expect(page?.body).toContain('“ship the change” waits for it.')
    })

    test('a paused plan pages nothing', async () => {
      await db.sql`INSERT INTO factory.plan_events (plan_id, kind, actor, at) VALUES ('example/build', 'paused', 'owner', ${clock.now()})`
      const id = await reachedFor(await workingIssue('example', 'feature', 'example/build'), 'Plug in the sensor')
      expect(await pagesOf(id)).toEqual([])
    })

    test('a plan in phase later pages nothing', async () => {
      await db.sql`INSERT INTO factory.plans (id, project, plan, title, blob, commit, synced_at, later)
        VALUES ('example/build', 'example', 'build', 'Build', 'b', 'c', ${clock.now()}, ${{ why: 'not yet' }})`
      const id = await reachedFor(await workingIssue('example', 'feature', 'example/build'), 'Plug in the sensor')
      expect(await pagesOf(id)).toEqual([])
    })

    test('a cancelled page that is planned again is filed under the Issue that stops now', async () => {
      const id = await reachedFor(await workingIssue('example', 'feature', 'example/build'), 'Plug in the sensor')
      await db.sql`UPDATE factory.checkpoint_pages SET cancelled_at = ${clock.now()} WHERE checkpoint = ${id}`
      const incident = await workingIssue('example', 'incident')
      await raise(incident, { summary: 'Plug in the sensor' })
      const rows = await db.sql`SELECT issue_id, cancelled_at FROM factory.checkpoint_pages WHERE checkpoint = ${id}`
      expect([...rows]).toEqual([{ issue_id: incident, cancelled_at: null }])
    })

    test('one that ends tonight pages, without an Issue', async () => {
      const asked = value(
        await requestErrand(deps, {
          raw: { source: 'agent', text: 'Sign before midnight', command: 'make sign', where: 'macbook', expires: '2h' },
        }),
      )
      const [page] = await pagesOf(asked.errand.id)
      expect(page?.body).toContain('It ends at')
    })
  })

  test('closes an Errand whose check exits 1, wakes its lead, and pushes one command Errand', async () => {
    const issueId = await workingIssue('example')
    const raised = await raise(issueId, { summary: 'The porch light is unreachable', check: 'home doctor' })
    value(await screenErrands(deps))
    checks['home doctor'] = { exit: 1, timedOut: false, output: 'all accessories respond' }
    const first = value(await macbook('Renew the cache', 'make secrets-seed', 'reseal'))
    const second = value(await macbook('Reload the keys with Touch ID', 'make keys', 'keys'))
    const effectsBefore = await noteEffects(issueId)

    const pass = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    expect(pass).toMatchObject({ ran: true, resolved: 1, returned: false, pushed: [] })
    expect(await errandRow(raised.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
    expect(await noteEffects(issueId)).toBe(effectsBefore + 1)
    expect(pushed).toEqual([])
    expect(await errandRow(second.errand.id)).toMatchObject({ pushed_at: null })
    expect(await errandRow(first.errand.id)).toMatchObject({ pushed_at: null })
  })

  const tick = async () => {
    clock.set(new Date(clock.now().getTime() + 60_000))
    return value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
  }
  const needLine = async () => (await readNeeds(db.sql, clock.now())).items[0]?.screenWait

  test('a push that met a locked screen waits, is no failed run, and goes once when the screen is back', async () => {
    const asked = { errand: { id: await urgent('Renew the cache', 'make secrets-seed') } }
    screen = 'locked'
    expect((await tick()).pushed).toEqual([asked.errand.id])
    expect(await errandRow(asked.errand.id)).toMatchObject({ done_at: null, run_attempts: 0, screen_wait: 'locked' })
    expect(await needLine()).toBe('waits for the MacBook to be unlocked')

    // still locked: one look, nothing due
    screenLooks = 0
    expect((await tick()).ran).toBe(false)
    expect(screenLooks).toBe(1)

    screen = 'active'
    pushExit = 0
    expect(await tick()).toMatchObject({ ran: true, returned: true, pushed: [asked.errand.id] })
    expect(await errandRow(asked.errand.id)).toMatchObject({ run_attempts: 0, screen_wait: null })
    screenLooks = 0
    expect((await tick()).ran).toBe(false)
    // nothing waits, so the MacBook is not asked
    expect(screenLooks).toBe(0)
    expect(pushed).toEqual([asked.errand.id, asked.errand.id])
  })

  test('a command that needs the MacBook in use waits while it is idle, and unlocking counts for a locked one', async () => {
    const asked = { errand: { id: await urgent('Log in again', 'make relogin') } }
    screen = 'idle'
    await tick()
    expect(await needLine()).toBe('waits for the MacBook to be in use')
    // idle as before is no return, so an idle MacBook is not pushed to on every tick
    expect((await tick()).ran).toBe(false)
    // locked, then unlocked: that is one
    screen = 'locked'
    expect((await tick()).ran).toBe(false)
    expect(await errandRow(asked.errand.id)).toMatchObject({ screen_wait: 'locked' })
    screen = 'idle'
    expect((await tick()).pushed).toEqual([asked.errand.id])
    expect(pushed).toHaveLength(2)
  })

  test('a dialog left unanswered on a MacBook in use does not wait for the screen', async () => {
    const asked = { errand: { id: await urgent('Reload the keys with Touch ID', 'make keys') } }
    await tick()
    expect(await errandRow(asked.errand.id)).toMatchObject({ screen_wait: null })
    expect((await tick()).ran).toBe(false)
  })

  test('two pushes the MacBook did not answer leave the Errand open with no failed run', async () => {
    const asked = { errand: { id: await urgent('Renew the cache', 'make secrets-seed') } }
    pushExit = 69
    await tick()
    probeUp = true
    await tick()
    expect(pushed).toEqual([asked.errand.id, asked.errand.id])
    expect(await errandRow(asked.errand.id)).toMatchObject({ done_at: null, run_attempts: 0, screen_wait: null })
  })

  test('a wait outlives a push that never arrived, so a place command still goes once the MacBook is back', async () => {
    const asked = { errand: { id: await urgent('Renew the cache', 'make secrets-seed') } }
    screen = 'locked'
    await tick()
    await db.sql`UPDATE factory.errands SET need = 'place' WHERE id = ${asked.errand.id}`
    screen = 'active'
    pushExit = 69
    expect((await tick()).pushed).toEqual([])
    expect(await errandRow(asked.errand.id)).toMatchObject({ screen_wait: 'locked' })
    probeUp = true
    pushExit = 0
    expect((await tick()).pushed).toEqual([asked.errand.id])
    expect(await errandRow(asked.errand.id)).toMatchObject({ screen_wait: null, run_attempts: 0 })
  })

  test('a run that came back ends the wait for the screen', async () => {
    const asked = { errand: { id: await urgent('Renew the cache', 'make secrets-seed') } }
    screen = 'locked'
    await tick()
    value(await finishErrand(deps, { errandId: asked.errand.id, note: null, run: { status: 'failed', exit: 2 } }))
    expect(await errandRow(asked.errand.id)).toMatchObject({ screen_wait: null, run_attempts: 1 })
  })

  test('a done the check overrules ends the wait for the screen', async () => {
    const asked = { errand: { id: await urgent('Renew the cache', 'make secrets-seed', 'sealed') } }
    screen = 'locked'
    await tick()
    expect(await errandRow(asked.errand.id)).toMatchObject({ screen_wait: 'locked' })
    value(await finishErrand(deps, { errandId: asked.errand.id, note: 'answered on the MacBook (exit 0): ran it' }))
    expect(await errandRow(asked.errand.id)).toMatchObject({ done_at: null, screen_wait: null })
  })

  test('a wake probe: not turned back while the host comes up, closed with its Issue told once it answers', async () => {
    const probe = 'ssh -o ConnectTimeout=10 devbox true'
    checks[probe] = { exit: 255, timedOut: false, output: '' }
    const issueId = await workingIssue('example')
    const raised = await raise(issueId, { summary: 'Wake the devbox: open its lid', check: probe })
    value(await screenErrands(deps))
    value(await finishErrand(deps, { errandId: raised.errand.id, note: null, run: { status: 'done', exit: 0 } }))
    value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
    expect(await errandRow(raised.errand.id)).toMatchObject({ done_at: null })

    checks[probe] = { exit: 0, timedOut: false, output: '' }
    value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
    expect(await errandRow(raised.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
    const told = await db.sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(told).toHaveLength(1)
  })

  test('a wake probe that passes at the raise stays open for the desk pass, which tells the Issue', async () => {
    const probe = 'ssh devbox true'
    checks[probe] = { exit: 0, timedOut: false, output: '' }
    const issueId = await workingIssue('example')
    const raised = await raise(issueId, { summary: 'Wake the devbox: open its lid', check: probe })
    expect(await errandRow(raised.errand.id)).toMatchObject({ done_at: null })
    value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
    expect(await errandRow(raised.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
    const told = await db.sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(told).toHaveLength(1)
  })

  test('an Errand whose Issue went on is closed with the reason, without him', async () => {
    const issueId = await workingIssue('example')
    const raised = await raise(issueId, { summary: 'Plug in the sensor' })
    value(await screenErrands(deps))
    // the Issue leaves the wait while the Errand stays open
    await record(issueId, 'went_on', {
      kind: 'errand_done',
      payload: { errand: raised.errand.id },
      actor: 'factory',
    })
    expect(await errandRow(raised.errand.id)).toMatchObject({ done_at: null })

    const pass = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
    expect(pass).toMatchObject({ ran: true, left: 1 })
    expect(await errandRow(raised.errand.id)).toMatchObject({
      done_note: 'No longer needed: the Issue no longer waits for it',
      closed_kind: 'not_needed',
      closed_by: 'loop',
    })
    expect(needsModel(await readNeeds(db.sql, clock.now()), { redact: false }).counts.yours).toBe(0)
  })

  test("a lead's check now closes an Errand its check answers and wakes the lead, with no desk pass", async () => {
    const issueId = await workingIssue('example')
    const raised = await raise(issueId, { summary: 'Install the sysctl profile', check: 'sysctl-done' })
    value(await screenErrands(deps))
    const effectsBefore = await noteEffects(issueId)

    // still needed: exit 0 keeps it open and says so
    const kept = value(await checkErrandNow(deps, { errandId: raised.errand.id }))
    expect(kept).toMatchObject({ outcome: 'needed' })
    expect(await errandRow(raised.errand.id)).toMatchObject({ done_at: null, check_at: clock.now() })

    checks['sysctl-done'] = { exit: 1, timedOut: false, output: 'value changed' }
    const closed = value(await checkErrandNow(deps, { errandId: raised.errand.id }))
    expect(closed.outcome).toBe('closed')
    expect(closed.note).toContain('value changed')
    expect(await errandRow(raised.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
    expect(await noteEffects(issueId)).toBe(effectsBefore + 1)

    // asked again it is a replay, never a second wake
    expect(value(await checkErrandNow(deps, { errandId: raised.errand.id })).outcome).toBe('already_closed')
    expect(await noteEffects(issueId)).toBe(effectsBefore + 1)
  })

  test('a check that cannot run is noted, and an Errand with no check says so', async () => {
    const issueId = await workingIssue('example')
    const checked = await raise(issueId, { summary: 'Plug it in', check: 'no-such-tool' })
    const otherIssue = await workingIssue('example')
    const bare = await raise(otherIssue, { summary: 'Click the portal' })
    value(await screenErrands(deps))
    checks['no-such-tool'] = { exit: null, timedOut: false, output: 'not found' }

    const unrunnable = value(await checkErrandNow(deps, { errandId: checked.errand.id }))
    expect(unrunnable.outcome).toBe('unrunnable')
    expect(unrunnable.note).toContain('could not run')
    expect(await errandRow(checked.errand.id)).toMatchObject({ done_at: null, check_fails: 1 })
    expect(value(await checkErrandNow(deps, { errandId: bare.errand.id })).outcome).toBe('no_check')
    const missing = await checkErrandNow(deps, { errandId: 'errand_missing' as never })
    expect(missing).toMatchObject({ ok: false, error: { kind: 'not_found' } })
  })

  test('issue show lists the Errands with when their check last ran and next runs', async () => {
    const issueId = await workingIssue('example')
    const raised = await raise(issueId, { summary: 'Install the profile', check: 'sysctl-done' })
    const otherIssue = await workingIssue('example')
    await raise(otherIssue, { summary: 'Click the portal' })
    value(await screenErrands(deps))

    // the raise ran it once; no desk pass yet: the next check is due at once
    const first = await loadErrands(db.sql, issueId, clock.now())
    expect(first.map((line) => line.summary)).toEqual(['Install the profile'])
    expect(first[0]).toMatchObject({
      state: 'open',
      hasCheck: true,
      lastCheckedAt: clock.now().toISOString(),
      nextCheckAt: clock.now().toISOString(),
    })
    expect((await loadErrands(db.sql, otherIssue, clock.now()))[0]).toMatchObject({
      hasCheck: false,
      nextCheckAt: null,
    })

    value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    const passAt = clock.now()
    clock.set(new Date(passAt.getTime() + 2 * HOUR))
    const waiting = await loadErrands(db.sql, issueId, clock.now())
    expect(waiting[0]).toMatchObject({
      lastCheckedAt: passAt.toISOString(),
      nextCheckAt: new Date(passAt.getTime() + 6 * HOUR).toISOString(),
    })

    checks['sysctl-done'] = { exit: 1, timedOut: false, output: 'changed' }
    value(await checkErrandNow(deps, { errandId: raised.errand.id }))
    const done = await loadErrands(db.sql, issueId, clock.now())
    expect(done[0]).toMatchObject({ state: 'closed', closedKind: 'not_needed', nextCheckAt: null })
  })

  test('is due when the owner comes back after two hours, and not for a short absence', async () => {
    value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    clock.set(new Date(clock.now().getTime() + 1 * HOUR))
    value(await registerVisit(deps.uow as never, clock.now()))
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push })).ran).toBe(true)
    // that read was the first visit, so it counted; a read 30 minutes on is a short absence
    clock.set(new Date(clock.now().getTime() + HOUR / 2))
    value(await registerVisit(deps.uow as never, clock.now()))
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push })).ran).toBe(false)
    clock.set(new Date(clock.now().getTime() + 2 * HOUR))
    value(await registerVisit(deps.uow as never, clock.now()))
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push })).ran).toBe(true)
  })

  test('screens the rest again and turns back what an agent can now do', async () => {
    const issueId = await workingIssue('example')
    const raised = await raise(issueId, { summary: 'Click the portal button' })
    value(await screenErrands(deps))
    expect(await errandRow(raised.errand.id)).not.toMatchObject({ reached_owner_at: null })
    screenAnswer = () => ok({ verdict: 'turn_away', reason: 'a token mints it now' })
    clock.set(new Date(clock.now().getTime() + 7 * HOUR))
    const pass = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    expect(pass).toMatchObject({ ran: true, turnedAway: 1 })
    expect(await errandRow(raised.errand.id)).toMatchObject({
      closed_kind: 'turned_away',
      done_note: 'a token mints it now',
    })
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
    expect(await finishErrandReplay(raised.errand.id)).toBe('replayed')
  })

  const reached = async (issueId: IssueId, raw: Record<string, unknown>) => {
    const raised = await raise(issueId, raw)
    value(await screenErrands(deps))
    return raised.errand.id
  }

  test("an incident's command is pushed when he comes back, and a second pending one after it", async () => {
    const issueId = await workingIssue('example', 'incident')
    // the away pass has run and found nothing to push yet
    value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    clock.set(new Date(clock.now().getTime() + HOUR))
    const queued = await reached(issueId, {
      summary: 'Approve the queued dialog with Touch ID',
      cmd: 'make maxvnodes-install',
      host: 'macbook',
    })
    const request = await urgent('Reload the keys with Touch ID', 'make keys')
    value(await screenErrands(deps))
    expect(await errandRow(queued)).toMatchObject({ command: 'make maxvnodes-install', host: 'macbook' })
    // away: a command that reached him is pushed at the next tick, not held for his return, one dialog per pass
    clock.set(new Date(clock.now().getTime() + HOUR))
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))).toMatchObject({
      ran: true,
      returned: false,
      pushed: [queued],
    })
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))).toMatchObject({
      ran: true,
      pushed: [request],
    })
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push })).ran).toBe(false)
    expect(pushed).toEqual([queued, request])

    // his read, two hours after the last
    clock.set(new Date(clock.now().getTime() + 3 * HOUR))
    value(await registerVisit(deps.uow as never, clock.now()))
    const pass = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    expect(pass).toMatchObject({ ran: true, returned: true, pushed: [queued, request] })
    expect(pushed).toEqual([queued, request, queued, request])
    // the return is spent: the next tick is not due
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push })).ran).toBe(false)
  })

  test('while his away record is active no dialog is pushed, unless he pressed the button', async () => {
    const issueId = await workingIssue('example')
    const queued = await reached(issueId, {
      summary: 'Approve the dialog with Touch ID',
      cmd: 'make keys',
      host: 'macbook',
    })
    deps.awayRead = async () => ({
      from: new Date(clock.now().getTime() - HOUR),
      until: new Date(clock.now().getTime() + 14 * 24 * HOUR),
      reach: 'letter',
      workRepos: 'park',
      freeze: [],
      creditCapUsd: null,
      creditBaselineUsd: null,
      signed: [],
      letterTz: 'UTC',
      setBy: 'owner',
      setAt: clock.now(),
      reason: null,
      endedAt: null,
      endedBy: null,
    })
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))).toMatchObject({
      ran: true,
      pushed: [],
    })
    expect(pushed).toEqual([])
    // nothing was pushed, so the never-pushed command does not make the next tick a full pass
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push })).ran).toBe(false)
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))).toMatchObject({
      ran: true,
      pushed: [queued],
    })
  })

  test('a command that ran (exit 0) while its check still says needed is stored, never pushed again, and turned back to its lead once', async () => {
    const issueId = await workingIssue('example')
    const id = await reached(issueId, {
      summary: 'Create the hyperdx item',
      cmd: 'op item create --title hyperdx',
      host: 'macbook',
      check: 'item-missing',
    })
    // the dialog ran it; ask-human.sh closes the Errand with these words, and the check still exits 0
    const done = value(
      await finishErrand(deps, { errandId: id, note: 'answered on the MacBook (exit 0): created hyperdx' }),
    )
    expect(done.errand).toMatchObject({ doneAt: null, runStatus: 'done', runExit: 0, runAttempts: 0 })
    expect(await errandRow(id)).toMatchObject({ done_at: null, run_status: 'done', run_exit: 0, run_attempts: 0 })
    expect((await errandRow(id))?.run_head).toBe('created hyperdx')

    checks['item-missing'] = { exit: 0, timedOut: false, output: 'More than one item matches' }
    const pass = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
    expect(pass).toMatchObject({ ran: true, ranBack: 1, pushed: [] })
    expect(pushed).toEqual([])
    expect(await errandRow(id)).toMatchObject({ closed_kind: 'turned_back', closed_by: 'loop' })
    expect((await errandRow(id))?.done_note).toContain('ran on the MacBook (exit 0)')
    expect((await errandRow(id))?.done_note).toContain('More than one item matches')
    const told = await db.sql`
      SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(told).toHaveLength(1)
    expect(told[0]?.payload.turnedAway).toContain('safe to repeat')

    // later passes find nothing to push and tell nobody again
    clock.set(new Date(clock.now().getTime() + 7 * HOUR))
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))).toMatchObject({
      looked: 0,
      ranBack: 0,
      pushed: [],
    })
    expect(
      await db.sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`,
    ).toHaveLength(1)
  })

  test('a command that ran while its check cannot answer is left open and not pushed again', async () => {
    const issueId = await workingIssue('example')
    const id = await reached(issueId, {
      summary: 'Create the item',
      cmd: 'op item create x',
      host: 'macbook',
      check: 'flaky',
    })
    value(await finishErrand(deps, { errandId: id, note: 'answered on the MacBook (exit 0)' }))
    checks.flaky = { exit: null, timedOut: true, output: '' }
    const pass = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
    expect(pass).toMatchObject({ ranBack: 0, pushed: [] })
    expect(await errandRow(id)).toMatchObject({ done_at: null, run_status: 'done' })
  })

  test('a command that failed once is pushed once more, and ended after the second failure', async () => {
    const issueId = await workingIssue('example')
    const id = await reached(issueId, { summary: 'Renew the cache', cmd: 'make secrets-seed', host: 'macbook' })
    value(await finishErrand(deps, { errandId: id, note: 'ran on the MacBook and failed (exit 2): vault is locked' }))
    expect(await errandRow(id)).toMatchObject({ done_at: null, run_status: 'failed', run_attempts: 1 })
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true })).pushed).toEqual([
      id,
    ])
    value(await finishErrand(deps, { errandId: id, note: 'ran on the MacBook and failed (exit 2): vault is locked' }))
    expect(await errandRow(id)).toMatchObject({ closed_kind: 'turned_back', run_attempts: 2 })
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true })).pushed).toEqual([])
  })

  test('his button runs the pass at once and shows every pending command', async () => {
    const issueId = await workingIssue('example')
    const queued = await reached(issueId, {
      summary: 'Approve the queued dialog with Touch ID',
      cmd: 'make x',
      host: 'macbook',
    })
    const request = value(await macbook('Reload the keys with Touch ID', 'make keys', 'keys')).errand.id
    value(await screenErrands(deps))
    value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    expect(pushed).toEqual([])
    const forced = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
    expect(forced).toMatchObject({ ran: true, returned: true, pushed: [queued, request] })
  })

  test('the MacBook answering after it was unreachable counts as his return', async () => {
    const issueId = await workingIssue('example', 'incident')
    const queued = await reached(issueId, {
      summary: 'Approve the queued dialog with Touch ID',
      cmd: 'make x',
      host: 'macbook',
    })
    const request = await urgent('Reload the keys with Touch ID', 'make keys')
    value(await screenErrands(deps))
    // the away pass pushes one; the MacBook does not answer, which ends the run and marks it down
    pushExit = 69
    const away = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    expect(pushed).toEqual([queued])
    // a dialog that never appeared is not counted as pushed, and the pass says why
    expect(away.pushed).toEqual([])
    expect(away.problems).toEqual([
      expect.objectContaining({
        level: 'warn',
        code: 'desk_macbook_unreachable',
        line: expect.stringContaining('the MacBook did not answer'),
      }),
    ])
    expect(probes).toBe(0)

    // still down: the probe says so, nothing is due
    clock.set(new Date(clock.now().getTime() + HOUR))
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push })).ran).toBe(false)
    expect(probes).toBe(1)

    // it answers: his return, so the pass runs at once and pushes every pending command
    probeUp = true
    pushExit = 75
    clock.set(new Date(clock.now().getTime() + HOUR))
    const pass = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
    expect(pass).toMatchObject({ ran: true, returned: true, pushed: [queued, request] })
    // up again: it is not probed any more, and the return is spent
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push })).ran).toBe(false)
    expect(probes).toBe(2)
  })

  test('a command the dialog cannot run is refused at raise, and the sudo -S form is raised and pushed', async () => {
    const issueId = await workingIssue('example', 'incident')
    const summary = 'Tune the homelab host with root'
    const refused = await raiseErrand(deps, {
      issueId,
      attempt: 1,
      raw: {
        need: 'hands',
        tried: 'looked for a way without root',
        summary,
        cmd: 'ssh -t homelab sudo sysctl -w vm.swappiness=10',
      },
    })
    expect(!refused.ok && refused.error).toMatchObject({ kind: 'invalid' })
    expect(!refused.ok && 'detail' in refused.error ? refused.error.detail : '').toContain('sudo -S')
    expect(await db.sql`SELECT id FROM factory.errands`).toHaveLength(0)

    const queued = await reached(issueId, {
      summary,
      cmd: `op read "op://Private/homelab-server/password" --account <account> | ssh homelab 'sudo -S sysctl -w vm.swappiness=10'`,
      host: 'macbook',
    })
    // raised and screened, it is on his MacBook at the next tick, with no return of his needed
    expect(value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))).toMatchObject({
      ran: true,
      returned: false,
      pushed: [queued],
    })
  })

  test('an Errand with no command beside a request the lead queued is refused with the verb to use', async () => {
    const issueId = await workingIssue('example')
    deps.queuedAsks = (issue) =>
      Promise.resolve(
        `issue_${issue}` === String(issueId)
          ? [{ id: '20261114T031243-30967', text: 'Raise kern.maxvnodes', cmd: 'make maxvnodes-install' }]
          : [],
      )
    const raw = {
      need: 'hands',
      host: 'portal',
      tried: 'looked for a route: none',
      summary: 'Approve the queued dialog',
    }
    const refused = await raiseErrand(deps, { issueId, attempt: 1, raw })
    expect(!refused.ok && refused.error).toMatchObject({ kind: 'invalid' })
    const detail = !refused.ok && 'detail' in refused.error ? refused.error.detail : ''
    expect(detail).toContain('factory errand raise')
    expect(detail).toContain("--cmd '<the command he runs>' --host macbook")
    expect(detail).toContain('20261114T031243-30967')
    expect(await db.sql`SELECT id FROM factory.errands`).toEqual([])
    // with the command it is raised
    const raised = value(
      await raiseErrand(deps, { issueId, attempt: 1, raw: { ...raw, host: 'macbook', cmd: 'make maxvnodes-install' } }),
    )
    expect(raised.errand).toMatchObject({ command: 'make maxvnodes-install', host: 'macbook' })
  })

  const finishErrandReplay = async (errandId: string) =>
    value(await finishErrand(deps, { errandId: errandId as never, note: null })).result
})

const RELEASE = "ssh mini 'make -C ~/gate deploy-release SHA=78088f16'"

describe('a place Errand that is the dotfiles sync', () => {
  const SYNC = 'git -C ~/SourceRoot/dotfiles pull --ff-only && make herdr-app-setup'
  let syncCalls: number
  let syncAnswer: Result<{ exit: number; output: string }>
  const port: SyncPort = {
    sync: () => {
      expect(deps.uow.inTransaction()).toBe(false)
      syncCalls++
      return Promise.resolve(syncAnswer)
    },
  }
  beforeEach(() => {
    syncCalls = 0
    syncAnswer = ok({ exit: 0, output: 'dotfiles: level' })
  })
  const reachedSync = async (issueId: IssueId, extra: Record<string, unknown> = {}) => {
    const raised = await raise(issueId, { summary: 'Sync the MacBook dotfiles', cmd: SYNC, host: 'macbook', ...extra })
    value(await screenErrands(deps))
    return raised.errand.id
  }

  test('is closed by one call of the verb on exit 0, and the lead hears it', async () => {
    const issueId = await workingIssue('example')
    const first = await reachedSync(issueId)
    const second = value(
      await requestErrand(deps, {
        raw: { source: 'ask-human', text: 'Sync the MacBook dotfiles', command: SYNC, key: 'sync', where: 'macbook' },
      }),
    ).errand.id
    value(await screenErrands(deps))
    expect(await errandRow(first)).toMatchObject({ need: 'place' })
    const effects = await noteEffects(issueId)

    const pass = value(await syncPlaceErrands(deps, port))
    // the same command from a request joins the open Errand: one Errand, one call
    expect(second).toBe(first)
    expect(pass).toMatchObject({ looked: 1, synced: 1, problems: [] })
    expect(syncCalls).toBe(1)
    expect(await errandRow(first)).toMatchObject({ done_note: expect.stringContaining('dotfiles-sync (exit 0)') })
    expect((await errandRow(first))?.done_at).not.toBeNull()
    expect(await noteEffects(issueId)).toBeGreaterThan(effects)
    // nothing is open: the next tick makes no call
    expect(value(await syncPlaceErrands(deps, port)).looked).toBe(0)
    expect(syncCalls).toBe(1)
  })

  test('an Errand check that still says it is needed keeps it open', async () => {
    const issueId = await workingIssue('example')
    const id = await reachedSync(issueId, { check: 'dotfiles-behind' })
    checks['dotfiles-behind'] = { exit: 0, timedOut: false, output: 'behind' }
    expect(value(await syncPlaceErrands(deps, port))).toMatchObject({ looked: 1, synced: 0 })
    expect((await errandRow(id))?.done_at).toBeNull()
  })

  test('a refusal, an old gate or an unreachable MacBook leaves it on Needs you with the reason', async () => {
    const issueId = await workingIssue('example')
    const id = await reachedSync(issueId)
    for (const exit of [1, 126, 255]) {
      syncAnswer = ok({ exit, output: 'dirty tree' })
      const pass = value(await syncPlaceErrands(deps, port))
      expect(pass.synced).toBe(0)
      // ssh's 255 never reached the MacBook: a wait, not a fault
      const line = expect.stringContaining(`exited ${exit}`)
      expect(pass.problems[0]).toEqual(exit === 255 ? { level: 'warn', code: 'desk_macbook_unreachable', line } : line)
    }
    syncAnswer = err(portError('gone', 'ssh could not start'))
    expect(value(await syncPlaceErrands(deps, port)).problems[0]).toContain('ssh could not start')
    // it was never run on the MacBook as far as the Errand is concerned: no failed try is counted against it
    expect(await errandRow(id)).toMatchObject({ done_at: null, run_attempts: 0 })
    expect((await readNeeds(db.sql, clock.now())).items.map((item) => item.id)).toContain(id)
  })

  test('any other place command is left alone, and the desk pass never pushes the sync as a dialog', async () => {
    const issueId = await workingIssue('example')
    const other = await reachedSync(issueId, {
      cmd: 'git -C ~/SourceRoot/dotfiles pull --ff-only && make sudoers-install',
      summary: 'Another place',
    })
    expect(value(await syncPlaceErrands(deps, port)).looked).toBe(0)
    expect(syncCalls).toBe(0)
    expect((await errandRow(other))?.done_at).toBeNull()
  })
})

describe('an Errand that needs only his yes', () => {
  const reach = async (issueId: IssueId, extra: Record<string, unknown> = {}) => {
    const raised = await raise(issueId, {
      summary: "Release the colleague's commit 78088f16",
      cmd: RELEASE,
      check: 'gate-pending',
      ...extra,
    })
    return raised
  }

  test('a gate release is an approval by rule, never goes to the MacBook, and Approve runs it on the mini and closes it by its check', async () => {
    const issueId = await workingIssue()
    const raised = await reach(issueId)
    expect(value(await screenErrands(deps))).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
    // the shape decided: no model was asked, and the screen says what it is
    expect(screened).toEqual([])
    expect(await errandRow(raised.errand.id)).toMatchObject({ need: 'approval', screen_by: 'rule' })
    const [need] = (await readNeeds(db.sql, clock.now())).items
    expect(need).toMatchObject({ id: raised.errand.id, need: 'approval', command: RELEASE })

    // the desk pass, the owner back: nothing is pushed to the MacBook for it
    const pass = value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push, force: true }))
    expect(pass).toMatchObject({ ran: true, returned: true, pushed: [] })
    expect(pushed).toEqual([])

    // the gate has not released yet, then his Approve runs the command here and the check says it is done
    checks['gate-pending'] = { exit: 1, timedOut: false, output: 'released' }
    const approved = value(await approveErrand(deps, { errandId: raised.errand.id, relayedBy: 'orchestrator' }))
    expect(approved.errand).toMatchObject({
      approvedAt: expect.any(Date),
      approvalRelayedBy: 'orchestrator',
      runStatus: 'running',
    })
    await approved.done
    // `ssh mini '<x>'` ran as <x> here, never as an ssh to itself
    expect(ran).toHaveLength(1)
    expect(ran[0]).not.toContain('ssh')
    expect(ran[0]).toContain('make -C ~/gate deploy-release SHA=78088f16')
    expect(await errandRow(raised.errand.id)).toMatchObject({ closed_kind: 'done', closed_by: 'owner' })
    expect((await errandRow(raised.errand.id))?.done_note).toContain('its check exited 1')
    expect((await errandRow(raised.errand.id))?.done_note).toContain('relayed by the orchestrator')
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
    expect(pushed).toEqual([])
  })

  test('an Approve whose command ran but whose check still says it is needed leaves it open, with no run going', async () => {
    const issueId = await workingIssue()
    const raised = await reach(issueId)
    value(await screenErrands(deps))
    const approved = value(await approveErrand(deps, { errandId: raised.errand.id }))
    await approved.done
    expect(await errandRow(raised.errand.id)).toMatchObject({
      done_at: null,
      run_status: null,
      check_note: 'marked done but the check says still needed',
    })
  })

  test('Approve refuses a stored approval whose line splits, and a raise or request of one stores nothing', async () => {
    const issueId = await workingIssue()
    const raised = await reach(issueId)
    value(await screenErrands(deps))
    await db.sql`UPDATE factory.errands SET command = 'ssh mini make x && rm -rf ~/old' WHERE id = ${raised.errand.id}`
    expect(await approveErrand(deps, { errandId: raised.errand.id })).toMatchObject({
      ok: false,
      error: { kind: 'machine_refused', detail: expect.stringContaining('Quote the whole remote part') },
    })
    // the same for a second part hidden behind a comment
    const hidden = "ssh mini make x # it's gone\necho SECOND # that's it"
    await db.sql`UPDATE factory.errands SET command = ${hidden} WHERE id = ${raised.errand.id}`
    expect(await approveErrand(deps, { errandId: raised.errand.id })).toMatchObject({
      ok: false,
      error: { kind: 'machine_refused' },
    })
    expect(ran).toEqual([])

    const before = await db.sql`SELECT count(*)::int AS n FROM factory.errands`
    const command = 'ssh mini make x && rm -rf ~/old'
    expect(
      await requestErrand(deps, {
        raw: { source: 'ask-human', text: 'Clean up', command, key: 'split', where: 'macbook' },
      }),
    ).toMatchObject({ ok: false })
    expect(await db.sql`SELECT count(*)::int AS n FROM factory.errands`).toEqual(before)
  })

  test('Approve is refused for what is not an approval, for a closed Errand and while its command runs', async () => {
    const issueId = await workingIssue()
    const secret = await raise(issueId, { summary: 'Renew', cmd: 'make secrets-seed', host: 'macbook' })
    value(await screenErrands(deps))
    expect(await errandRow(secret.errand.id)).toMatchObject({ need: 'secret' })
    const refused = await approveErrand(deps, { errandId: secret.errand.id })
    expect(refused).toMatchObject({ ok: false, error: { kind: 'machine_refused' } })
    expect(ran).toEqual([])

    const other = await workingIssue()
    const gate = await reach(other, { check: undefined })
    // still unscreened: it has not reached the owner
    expect(await approveErrand(deps, { errandId: gate.errand.id })).toMatchObject({ ok: false })
    value(await screenErrands(deps))
    const first = value(await approveErrand(deps, { errandId: gate.errand.id }))
    // a second press while the first runs does not run it twice
    expect(await approveErrand(deps, { errandId: gate.errand.id })).toMatchObject({ ok: false })
    await first.done
    expect(ran).toHaveLength(1)
    expect(await errandRow(gate.errand.id)).toMatchObject({ closed_kind: 'done' })
    expect(await approveErrand(deps, { errandId: gate.errand.id })).toMatchObject({ ok: false })
  })

  test('a second Issue with the same command joins the open Errand: one Errand, one page, and both Issues hear it end', async () => {
    const first = await workingIssue()
    const second = await workingIssue()
    const raised = await reach(first)
    value(await screenErrands(deps))
    const joined = await reach(second, { summary: 'Release it for my Issue too' })
    expect(joined.result).toBe('joined')
    expect(joined.errand.id).toBe(raised.errand.id)
    expect(await issueRow(second)).toMatchObject({ state: 'waiting', wait_reason: 'errand' })
    expect((await db.sql`SELECT count(*)::int AS n FROM factory.errands`)[0]?.n).toBe(1)
    expect((await db.sql`SELECT count(*)::int AS n FROM factory.errand_joins`)[0]?.n).toBe(1)
    expect((await readNeeds(db.sql, clock.now())).items).toMatchObject([{ id: raised.errand.id, joined: 1 }])
    // a request with the same command is that Errand too
    const asked = value(
      await requestErrand(deps, {
        raw: { source: 'ask-human', text: 'Release 78088f16', command: RELEASE, key: 'gate' },
      }),
    )
    expect(asked).toMatchObject({ result: 'joined', errand: { id: raised.errand.id }, superseded: [] })

    checks['gate-pending'] = { exit: 1, timedOut: false, output: 'released' }
    const approved = value(await approveErrand(deps, { errandId: raised.errand.id }))
    await approved.done
    expect(await issueRow(first)).toMatchObject({ state: 'working' })
    expect(await issueRow(second)).toMatchObject({ state: 'working' })
  })

  test('the same ask joins, even with no command or check, whichever repo raised it', async () => {
    const first = await workingIssue('/w/work-repo-1')
    const same = await workingIssue('/w/work-repo-1')
    const other = await workingIssue('/w/work-repo-2')
    const raised = await raise(first, { summary: 'Set the census contact in the portal.' })
    expect(raised.result).toBe('applied')
    const joined = await raise(same, { summary: 'set the census contact in the Portal' })
    expect(joined).toMatchObject({ result: 'joined', errand: { id: raised.errand.id } })
    expect(await issueRow(same)).toMatchObject({ state: 'waiting', wait_reason: 'errand' })
    // one outage raised the same need from three repos: the raise compares the key without its repo
    expect(await raise(other, { summary: 'Set the census contact in the portal' })).toMatchObject({
      result: 'joined',
      errand: { id: raised.errand.id },
    })
    const billing = await raise(await workingIssue('/w/work-repo-2'), {
      summary: 'Set the billing contact in the portal',
    })
    expect(billing.result).toBe('applied')
    expect((await db.sql`SELECT count(*)::int AS n FROM factory.errands`)[0]?.n).toBe(2)
  })

  test('a need key joins an open Errand of another repo', async () => {
    const first = await workingIssue('/w/work-repo-1')
    const other = await workingIssue('/w/work-repo-2')
    const raised = await raise(first, { summary: 'Unlock the service', needKey: 'unlock-service' })
    const joined = await raise(other, { summary: 'The service is locked after my deploy', needKey: 'unlock-service' })
    expect(joined).toMatchObject({ result: 'joined', errand: { id: raised.errand.id } })
    const unlike = await raise(await workingIssue('/w/work-repo-2'), { summary: 'Unlock it', needKey: 'other-need' })
    expect(unlike.result).toBe('applied')
    expect(raised.errand.matchKey).toMatch(/^need:.+:unlock-service$/)
  })

  test('the same step URL in the detail joins an open Errand with no command: one Errand, both Issues wait, both wake', async () => {
    const link = 'https://mail.example.com/connect/google?account=work'
    const first = await workingIssue('/w/work-repo-1')
    const second = await workingIssue('/w/work-repo-2')
    const raised = await raise(first, { summary: 'Grant the mail consent', detail: `Open ${link} and accept.` })
    value(await screenErrands(deps))
    const joined = await raise(second, {
      summary: 'Google consent for the gateway',
      detail: `Visit the connect link (${link}), then confirm.`,
    })
    expect(joined).toMatchObject({ result: 'joined', errand: { id: raised.errand.id } })
    expect(await issueRow(second)).toMatchObject({ state: 'waiting', wait_reason: 'errand' })
    expect((await db.sql`SELECT count(*)::int AS n FROM factory.errands`)[0]?.n).toBe(1)
    expect((await readNeeds(db.sql, clock.now())).items).toMatchObject([{ id: raised.errand.id, joined: 1 }])

    // another URL, a bare host, or an Errand that runs a command is another step
    const other = await raise(await workingIssue('/w/work-repo-1'), {
      summary: 'Grant the calendar consent',
      detail: 'Open https://mail.example.com/connect/calendar',
    })
    expect(other.result).toBe('applied')
    const bare = await raise(await workingIssue('/w/work-repo-1'), {
      summary: 'Look at the portal home',
      detail: 'Open https://mail.example.com/ and read it',
    })
    expect(bare.result).toBe('applied')
    const again = await raise(await workingIssue('/w/work-repo-1'), {
      summary: 'Look at the portal home page',
      detail: 'Open https://mail.example.com and read it',
    })
    expect(again.result).toBe('applied')
    const command = await raise(await workingIssue('/w/work-repo-1'), {
      summary: 'Run the connect helper',
      detail: `It opens ${link}`,
      cmd: 'make connect-mail',
    })
    expect(command.result).toBe('applied')

    // one done wakes every Issue that waits on it
    const done = value(await finishErrand(deps, { errandId: raised.errand.id, note: null }))
    expect(done.errand.id).toBe(raised.errand.id)
    expect(await issueRow(first)).toMatchObject({ state: 'working' })
    expect(await issueRow(second)).toMatchObject({ state: 'working' })
  })

  test('a command-less raise does not join an Errand that has a command, whatever URL its detail holds', async () => {
    const link = 'https://mail.example.com/connect/outlook'
    const withCommand = await raise(await workingIssue('/w/work-repo-1'), {
      summary: 'Run the connect helper',
      detail: `It opens ${link}`,
      cmd: 'make connect-outlook',
    })
    const byHand = await raise(await workingIssue('/w/work-repo-1'), {
      summary: 'Grant the outlook consent',
      detail: `Open ${link}`,
    })
    expect(byHand.result).toBe('applied')
    expect(byHand.errand.id).not.toBe(withCommand.errand.id)
  })

  const openProject = (name: string) => db.sql`
    INSERT INTO factory.planning_projects (name, repo, source, project) VALUES (${name}, ${`/w/${name}`}, 'file', '{}'::jsonb)`

  test('an open repo does not join the Errand of a repo whose words stay there; the other direction joins', async () => {
    await openProject('work-repo-2')
    // work-repo-1 is no known project: its summary and closing note would be written on the open repo's Issue
    const shut = await raise(await workingIssue('/w/work-repo-1'), { summary: 'Unlock the service', needKey: 'unlock' })
    const open = await raise(await workingIssue('/w/work-repo-2'), { summary: 'Unlock mine', needKey: 'unlock' })
    expect(open.result).toBe('applied')
    expect(open.errand.id).not.toBe(shut.errand.id)
    // an open Errand's words may reach anyone
    const first = await raise(await workingIssue('/w/work-repo-2'), { summary: 'Set the contact', needKey: 'contact' })
    const joined = await raise(await workingIssue('/w/work-repo-1'), {
      summary: 'Contact is unset',
      needKey: 'contact',
    })
    expect(joined).toMatchObject({ result: 'joined', errand: { id: first.errand.id } })
  })

  test('the Errands that reached the owner come with the repo of the Issue that raised them, and a request has none', async () => {
    const issueId = await workingIssue('/w/work-repo-1')
    const raised = await raise(issueId, { summary: 'Set the portal contact', needKey: 'portal-contact' })
    const asked = value(
      await requestErrand(deps, { raw: { source: 'ask-human', need: 'hands', text: 'Copy the files' } }),
    )
    value(await screenErrands(deps))
    const reached = await readReachedErrands(db.sql, { now: clock.now(), days: 14 })
    expect(reached.map((e) => [e.id, e.matchKey?.split(':')[0], e.repo === null, e.open])).toEqual([
      [raised.errand.id, 'need', false, false],
      [asked.errand.id, 'ask', true, false],
    ])
    await openProject('work-repo-1')
    expect((await readReachedErrands(db.sql, { now: clock.now(), days: 14 })).map((e) => e.open)).toEqual([true, false])
    expect(
      await readReachedErrands(db.sql, { now: new Date(clock.now().getTime() + 15 * 86_400_000), days: 14 }),
    ).toEqual([])
  })

  test("a lead's need key joins another wording of the need, and a command differing in whitespace joins", async () => {
    const first = await workingIssue('/w/work-repo-1')
    const second = await workingIssue('/w/work-repo-1')
    const third = await workingIssue('/w/work-repo-1')
    const raised = await raise(first, { summary: 'Renew the cache', needKey: 'reseal-cache' })
    const keyed = await raise(second, { summary: 'The secrets cache is stale', needKey: 'reseal-cache' })
    expect(keyed).toMatchObject({ result: 'joined', errand: { id: raised.errand.id } })
    const command = await raise(third, { summary: 'Renew', cmd: 'make   secrets-seed ;' })
    expect(command.result).toBe('applied')
    const spaced = await raise(await workingIssue('/w/work-repo-2'), { summary: 'Renew it', cmd: 'make secrets-seed' })
    expect(spaced).toMatchObject({ result: 'joined', errand: { id: command.errand.id } })
  })

  test('Needs you names the Issues that joined, and one answer ends every wait', async () => {
    const first = await workingIssue('/w/work-repo-1')
    const second = await workingIssue('/w/work-repo-1')
    const third = await workingIssue('/w/work-repo-1')
    const raised = await raise(first, { summary: 'Set the census contact' })
    value(await screenErrands(deps))
    await raise(second, { summary: 'Set the census contact' })
    await raise(third, { summary: 'set the census contact!' })
    expect((await readNeeds(db.sql, clock.now())).items).toMatchObject([
      { id: raised.errand.id, joined: 2, joinedIssues: [second, third] },
    ])
    value(await finishErrand(deps, { errandId: raised.errand.id, note: 'set' }))
    for (const id of [first, second, third]) expect(await issueRow(id)).toMatchObject({ state: 'working' })
  })

  test('a request under the same key with another command replaces the open one; the same command joins', async () => {
    const ask = (command: string) =>
      requestErrand(deps, { raw: { source: 'test-agent', text: 'Release the commit', command, key: 'gate' } })
    const first = value(await ask(RELEASE))
    expect(first.result).toBe('applied')
    const corrected = value(await ask("ssh mini 'make -C ~/gate deploy-release SHA=feedbeef'"))
    expect(corrected).toMatchObject({ result: 'applied', superseded: [first.errand.id] })
    expect(value(await ask("ssh mini 'make -C ~/gate deploy-release SHA=feedbeef'")).result).toBe('replayed')
  })

  test('a command-less request under the same key with another detail or check replaces the open one', async () => {
    const ask = (text: string, check?: string) =>
      requestErrand(deps, {
        raw: { source: 'test-agent', need: 'hands', text, key: 'reseal', ...(check ? { check } : {}) },
      })
    const first = value(await ask('Renew the cache\nold detail'))
    expect(first.result).toBe('applied')
    const changed = value(await ask('Renew the cache\nnew detail', 'gate-pending'))
    expect(changed).toMatchObject({ result: 'applied', superseded: [first.errand.id] })
    expect(await errandRow(changed.errand.id)).toMatchObject({ check_command: 'gate-pending' })
  })

  test('a check that cannot find its command is broken: the owner and the lead are told, and his done closes it', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId, { summary: 'Raise the vnode limit', check: 'sysctl-check' })
    value(await screenErrands(deps))
    // `[ "$(sysctl -n kern.maxvnodes)" != 526336 ]` with no sysctl on the PATH: exit 0 and a not-found line
    checks['sysctl-check'] = { exit: 0, timedOut: false, output: 'sh: sysctl: command not found' }
    const checked = value(await checkErrandNow(deps, { errandId: raised.errand.id }))
    expect(checked.outcome).toBe('broken')
    expect(await errandRow(raised.errand.id)).toMatchObject({ done_at: null })
    expect((await errandRow(raised.errand.id))?.check_note).toContain(
      'the check is broken: sh: sysctl: command not found',
    )
    // the lead's Issue keeps waiting; the note is on its record for the turn it next gets, once however often the check runs
    value(await checkErrandNow(deps, { errandId: raised.errand.id }))
    const told = await db.sql`
      SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted'`
    expect(told).toHaveLength(1)
    expect(told[0]?.payload.text).toContain('is broken')
    const [need] = (await readNeeds(db.sql, clock.now())).items
    expect(need?.tried).toContain('the check is broken')
    // his done is accepted: the check says nothing
    const closed = value(await finishErrand(deps, { errandId: raised.errand.id, note: 'it is 526336' }))
    expect(closed.errand).toMatchObject({ closedKind: 'done' })
    expect(closed.errand.doneNote).toContain('the check is broken')
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
  })

  test('a command that failed twice is not offered a third time: the lead is told to correct it', async () => {
    const issueId = await workingIssue()
    const raised = await raise(issueId, { summary: 'Release it', cmd: RELEASE })
    value(await screenErrands(deps))
    commandExit = { exit: 2, timedOut: false, output: "error: 'abc' is not a commit" }
    const once = value(await approveErrand(deps, { errandId: raised.errand.id }))
    await once.done
    expect(await errandRow(raised.errand.id)).toMatchObject({ done_at: null, run_attempts: 1, run_status: 'failed' })
    expect((await readNeeds(db.sql, clock.now())).items[0]?.tried).toContain('is not a commit')
    const twice = value(await approveErrand(deps, { errandId: raised.errand.id }))
    await twice.done
    expect(await errandRow(raised.errand.id)).toMatchObject({ closed_kind: 'turned_back', closed_by: 'loop' })
    expect((await errandRow(raised.errand.id))?.done_note).toContain('raise it again with a corrected command')
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
    const [event] = await db.sql`
      SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'errand_done'`
    expect(event?.payload.turnedAway).toContain('failed 2 times')
    expect(ran).toHaveLength(2)
  })

  test('a request an Issue joined ends for that Issue when the errands loop closes it, when it is replaced, and a repeat of the join is one join', async () => {
    const asked = value(
      await requestErrand(deps, {
        raw: { source: 'test-agent', text: 'Release 78088f16', command: RELEASE, check: 'gate-pending', key: 'gate' },
      }),
    )
    const issueId = await workingIssue()
    const joined = await raise(issueId, { summary: 'Release it for me', cmd: RELEASE, call: 'one' })
    expect(joined).toMatchObject({ result: 'joined', errand: { id: asked.errand.id } })
    expect(await issueRow(issueId)).toMatchObject({ state: 'waiting', wait_reason: 'errand' })
    // the same call again: the same join, not a second one
    expect(await raise(issueId, { summary: 'Release it for me', cmd: RELEASE, call: 'one' })).toMatchObject({
      result: 'replayed',
    })
    expect((await db.sql`SELECT count(*)::int AS n FROM factory.errand_joins`)[0]?.n).toBe(1)

    // the loop's own finding closes the request, and the joined Issue hears it
    checks['gate-pending'] = { exit: 1, timedOut: false, output: 'released' }
    const pass = value(
      await errandsPass({
        uow: deps.uow,
        clock,
        checks: deps.checks,
        agw: fakeAgw({ errandNeeded: () => Promise.resolve(err(portError('gone', 'no look'))) }),
        end: async (errand, how) => {
          const ended = await endRequest(deps, errand.id, how)
          return ended.ok && ended.value
        },
      }),
    )
    expect(pass).toMatchObject({ checkedOut: 1 })
    expect(await errandRow(asked.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
  })

  test('a request replaced under its key ends for the Issues that joined it', async () => {
    const first = value(
      await requestErrand(deps, { raw: { source: 'test-agent', text: 'Release', command: RELEASE, key: 'gate' } }),
    )
    const issueId = await workingIssue()
    await raise(issueId, { summary: 'Release it for me', cmd: RELEASE })
    expect(await issueRow(issueId)).toMatchObject({ state: 'waiting' })
    const fixed = value(
      await requestErrand(deps, {
        raw: {
          source: 'test-agent',
          text: 'Release',
          command: "ssh mini 'make -C ~/gate deploy-release SHA=feedbeef'",
          key: 'gate',
        },
      }),
    )
    expect(fixed.superseded).toEqual([first.errand.id])
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
  })
})

describe('done when, for a lead', () => {
  const exit = (code: number): CheckRun => ({ exit: code, timedOut: false, output: '' })
  const desk = async () => value(await deskPass({ checkpoints: deps, desk: deps.uow as never, push }))
  const later = (minutes: number) => clock.set(new Date(clock.now().getTime() + minutes * 60_000))
  const visit = async () => value(await registerVisit(deps.uow as never, clock.now()))

  test('done at the raise raises nothing and the Issue never waits', async () => {
    const issueId = await workingIssue('example')
    const refused = await raiseErrand(deps, {
      issueId,
      attempt: 1,
      raw: { need: 'hands', host: 'portal', tried: 'looked', summary: 'Plug in the sensor', doneWhen: 'true' },
    })
    expect(JSON.stringify(refused)).toContain('this is done already, go on')
    expect(await db.sql`SELECT id FROM factory.errands`).toHaveLength(0)
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
  })

  test('the same raise repeated once the step is done is a replay, and another Issue with that command joins', async () => {
    checks['sensor-answers'] = exit(1)
    const issueId = await workingIssue('example')
    const first = await raise(issueId, { summary: 'Plug in the sensor', doneWhen: 'sensor-answers' })
    const other = await workingIssue('example')
    expect(await raise(other, { summary: 'Seat the porch cable', doneWhen: 'sensor-answers' })).toMatchObject({
      result: 'joined',
      errand: { id: first.errand.id },
    })
    checks['sensor-answers'] = exit(0)
    expect(await raise(issueId, { summary: 'Plug in the sensor', doneWhen: 'sensor-answers' })).toMatchObject({
      result: 'replayed',
    })
  })

  test('on his list it runs at a tick while he is at the desk, and the lead is told', async () => {
    checks['sensor-answers'] = exit(1)
    const issueId = await workingIssue('example')
    const raised = await raise(issueId, { summary: 'Plug in the sensor', doneWhen: 'sensor-answers' })
    value(await screenErrands(deps))
    await visit()
    expect((await desk()).ran).toBe(true)
    checks['sensor-answers'] = exit(0)
    later(15)
    await visit()
    expect(await desk()).toMatchObject({ ran: false, resolved: 1 })
    expect(await errandRow(raised.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
    expect(await issueRow(issueId)).toMatchObject({ state: 'working' })
  })

  test('a tick runs nothing while he is not at the desk, and at most five, the longest unchecked first', async () => {
    const ran: string[] = []
    deps = {
      ...deps,
      checks: {
        run: (command) => {
          ran.push(command)
          return Promise.resolve(exit(1))
        },
      },
    }
    for (let n = 1; n <= 6; n++) {
      const issueId = await workingIssue('example')
      await raise(issueId, { summary: `Plug in sensor ${n}`, about: `sensor ${n} cable`, doneWhen: `sensor-${n}` })
      later(1)
    }
    value(await screenErrands(deps))
    await desk()
    ran.length = 0
    later(15)
    expect((await desk()).ran).toBe(false)
    expect(ran).toEqual([])
    await visit()
    await desk()
    ran.length = 0
    later(15)
    await visit()
    await desk()
    expect(ran).toHaveLength(5)
  })

  const stalled = async (issueId: IssueId): Promise<number> => {
    await record(issueId, 'stalled', {
      kind: 'stalled',
      payload: { attempt: 1, cause: 'blocked', detail: 'the sensor is dark' },
      actor: 'lead',
    })
    return Number((await issueRow(issueId))?.version)
  }

  test("a steward's Errand keeps the words and runs nothing", async () => {
    const issueId = await workingIssue('example')
    const ran: string[] = []
    deps = {
      ...deps,
      checks: {
        run: async (command) => {
          ran.push(command)
          return exit(0)
        },
      },
    }
    const raised = value(
      await raiseErrand(deps, {
        issueId,
        attempt: 1,
        stall: { version: await stalled(issueId) },
        raw: { need: 'hands', host: 'portal', tried: 'looked', summary: 'Plug in the sensor', doneWhen: 'true' },
      }),
    )
    expect(ran).toEqual([])
    expect(raised.errand).toMatchObject({ doneWhen: null, checkCommand: null })
    expect(raised.errand.detail).toContain('exit 0 means done')
  })
})
