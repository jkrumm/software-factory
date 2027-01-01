import {
  type MakeCall,
  AccountLines,
  AccountModeAnswer,
  AwayLetterQuery,
  AwayLetterView,
  AwayQuery,
  AwaySetBody,
  AwayView,
  AccountModeBody,
  ShortOrderBody,
  ShortOrderView,
  AccountsView,
  AccountView,
  AdmitAnswer,
  CapacityView,
  ErrorBody,
  MergeWindow,
  QueueOrder,
  QueuePrioBody,
  QueueQuietBody,
  type QUEUE_REASONS,
  QueueSetBody,
  QueueStatesView,
  RefreshAnswer,
  type RemoteGrant,
  Slot,
  SlotHomeView,
  SlotBody,
  SlotRelease,
  StepCost,
  StepStart,
  GreenStep,
  GreenStepBody,
  StepAnswerBody,
  type StepHost,
  type AccountMode,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { CapacityLimits, HostInputs, PassResult, QueueEntry, QueueReasonKind } from '../app/capacity-admit.ts'
import type { AwayRead } from '../app/away.ts'
import type { HisWord } from '../app/capacity-queue.ts'
import type { AwayLetterRead } from '../app/away-letter.ts'
import { awayToRecord } from '../domains/capacity/away.ts'
import type { AccountState, CapacityState } from '../app/capacity-view.ts'
import { type QueueState, type QueueStates, WHOLE_QUEUE } from '../domains/capacity/queue-state.ts'
import type { OwnerActor } from '../kernel/events.ts'
import type { SlotView } from '../domains/capacity/slots.ts'
import type { PortError, Result } from '../kernel/result.ts'
import { ownerActorOf, threadOf } from './auth.ts'
import { type RemoteLead, remoteLeadOf } from './remote-lead.ts'
import { threadCallOf } from './thread-gate.ts'
import { errorResponses } from './errors.ts'
import { QUIET_LEAD_IN_MS, quietOpening } from '../domains/capacity/quiet-window.ts'

/** The contract's list of reasons and the server's are one list: a reason added on one side fails `tsc` until it is on the other. */
const queueReasonsMatch: [(typeof QUEUE_REASONS)[number]] extends [QueueReasonKind]
  ? [QueueReasonKind] extends [(typeof QUEUE_REASONS)[number]]
    ? true
    : never
  : never = true
queueReasonsMatch satisfies true

/** A project name the factory has not read: not a failure of a port, so it has its own kind. */
export interface UnknownProject {
  kind: 'unknown_project'
  detail: string
}

/** The use cases the routes call, bound in `main.ts`. */
export interface CapacityApi {
  limits: CapacityLimits & { slots: number }
  state(): Promise<Result<CapacityState, PortError>>
  /** the load and memory the gate reads, without the rest of `state` (`GET /v1/machine`) */
  machine(): Promise<Pick<HostInputs, 'load' | 'memory'>>
  refresh(): Promise<Result<AccountState[], PortError>>
  /** `GET /v1/accounts`: the package's status of every account with the factory's leads beside it */
  accounts(): Promise<Result<AccountsView, PortError>>
  /** `GET /v1/accounts/lines`: every account's past and forecast by the hour */
  accountLines(): Promise<Result<AccountLines, PortError>>
  /** sets a mode override through the package; a request it refuses is `refused` */
  setAccountMode(account: string, body: AccountModeBody): Promise<Result<AccountMode, PortError>>
  clearAccountMode(account: string): Promise<Result<AccountMode, PortError>>
  setShortOrder(change: ShortOrderBody): Promise<Result<ShortOrderView, PortError>>
  admit(): Promise<Result<PassResult, PortError>>
  /** `GET /v1/away`: the owner's away record and its state now; `log` adds the history */
  away(input: { log: boolean }): Promise<Result<AwayRead, PortError>>
  /** `GET /v1/away/letter`: the away letter of a date as the log kept it, else today's built now; sends nothing; a bad date is `refused` */
  awayLetter(input: { date: string | undefined }): Promise<Result<AwayLetterRead | null, PortError>>
  /** `PUT /v1/away`: replaces the record; a bad time or span is `refused`, its text the command that works */
  setAway(input: {
    from: string | null
    until: string
    reach: AwaySetBody['reach']
    workRepos: AwaySetBody['workRepos']
    freeze: string[]
    sign: string[]
    letterTz: string | null
    creditCapUsd: number | null
    reason: string | null
    by: OwnerActor
  }): Promise<Result<AwayRead, PortError>>
  /** `POST /v1/away/end`: the end mark; refused with no record or one that ended */
  endAway(input: { by: OwnerActor }): Promise<Result<AwayRead, PortError>>
  /** the queue in order, and how many woken leads wait for a place ahead of it */
  queue(): Promise<Result<{ queue: QueueEntry[]; notes: string[]; woken: number }, PortError>>
  /** `project` (a name or a path inside a source root) narrows the answer to that project; a path outside the roots is `refused` */
  queueStates(project?: string): Promise<Result<QueueStates, PortError>>
  /** `project` is a name or a path inside a source root; a path outside the roots is `refused` */
  setQueueState(input: {
    project: string | null
    state: QueueState
    by: OwnerActor
    reason: string | null
    until: string | null
    paused: boolean
    /** set for a chat's agent: the message of his it follows, null when it names none */
    onHisWord?: { his: HisWord | null }
  }): Promise<Result<{ states: QueueStates; notice: string | null }, PortError>>
  /** `project` is a name or a path inside a source root; the priority is -1000 to 1000, else `refused` */
  setProjectPrio(input: { project: string; prio: number }): Promise<Result<QueueStates, PortError | UnknownProject>>
  /** sets or clears (`window` null) the quiet window; a bad time is `refused` */
  setQuietWindow(input: {
    window: { project: string; at: string; minutes: number; reason: string | null } | null
    by: OwnerActor
  }): Promise<Result<QueueStates, PortError | UnknownProject>>
  touchSlot(
    input: {
      id: string
      name: string
      make: MakeCall | undefined
      cwd: string | undefined
      limitMs: number | undefined
      rssMib: number | undefined
      peakRssMib: number | undefined
      holding: boolean | undefined
      remote: boolean | undefined
      native: boolean | undefined
      stays: string | undefined
      installs: boolean | undefined
      hostTool: boolean | undefined
      browser: boolean | undefined
      repoBun: string | null | undefined
      branch: string | undefined
      pin: StepHost | undefined
      notOn: readonly StepHost[] | undefined
      offMini: boolean | undefined
      confirms: boolean | undefined
      runningOn: { host: StepHost; slot: number } | undefined
      landing: 'window' | undefined
      under: string | undefined
      relay: boolean | undefined
    },
    lead?: RemoteLead | null,
  ): Promise<Result<SlotView & { remote: RemoteGrant | null; relay?: true }, PortError>>
  // `lead`: the call came from a lead on another machine, whose steps have their own line (`app/lead-slots.ts`)
  giveSlotBack(id: string, lead?: RemoteLead | null): Promise<Result<boolean, PortError>>
  recordStepCost(cost: StepCost, lead?: RemoteLead | null): Promise<Result<true, PortError>>
  recordStepStart(run: StepStart, lead?: RemoteLead | null): Promise<Result<true, PortError>>
  greenStep(input: GreenStepBody, lead?: RemoteLead | null): Promise<Result<GreenStep, PortError>>
  recordStepAnswer(run: number, lead?: RemoteLead | null): Promise<Result<boolean, PortError>>
  /** what the switch that keeps test steps off the mini holds (`factory slot home`) */
  slotHome(): Promise<Result<SlotHomeView, PortError>>
  recordMergeWindow(window: {
    project: string
    cwd?: string | undefined
    requestedAt: Date
    acquiredAt: Date | null
    releasedAt: Date
    exitCode: number | null
    step: string | null
    head: string | null
    allowRed: boolean | null
    noCi: boolean | null
    enteredGreen: boolean | null
    ci: 'skipped-disjoint' | 'proven-tree' | 'batch-tree' | 'step-hosts' | null
  }): Promise<Result<true, PortError>>
}

const failure = (error: string, code: string): ErrorBody => ErrorBody.parse({ error, code })
const unavailable = (error: PortError): ErrorBody => failure(`unavailable: ${error.detail}`, 'unavailable')
const outsideRoots = (error: PortError): ErrorBody => failure(error.detail, 'repo_outside_roots')
/** A refused queue set: a bad `until` (its words name the field) or a path outside the roots. */
const refusedSet = (error: PortError): ErrorBody =>
  error.detail.startsWith('until ') ? failure(error.detail, 'invalid_until') : outsideRoots(error)
const iso = (at: Date | null): string | null => at?.toISOString() ?? null

const awayView = ({ record, state, credit, log }: AwayRead): AwayView =>
  AwayView.parse({
    state,
    record: record && awayToRecord(record),
    ...(credit ? { credit } : {}),
    ...(log
      ? {
          log: log.map((line) => ({
            at: line.at.toISOString(),
            kind: line.kind,
            by: line.by,
            record: awayToRecord(line.record),
            projects: [...line.projects],
          })),
        }
      : {}),
  })
const awayLetterView = (letter: AwayLetterRead | null): AwayLetterView =>
  AwayLetterView.parse({ letter: letter && { ...letter, sentAt: iso(letter.sentAt) } })
const awayRefused = (error: PortError): ErrorBody => failure(error.detail, 'invalid_away')

const accountView = (a: AccountState): AccountView =>
  AccountView.parse({
    account: a.reading.account,
    enabled: a.reading.enabled,
    authOk: a.reading.authOk,
    fiveHourUsed: a.reading.fiveHourUsed,
    weeklyUsed: a.reading.weeklyUsed,
    fiveHourResetsAt: iso(a.reading.fiveHourResetsAt),
    weeklyResetsAt: iso(a.reading.weeklyResetsAt),
    exhaustedUntil: iso(a.reading.exhaustedUntil),
    sampledAt: iso(a.reading.sampledAt),
    readAt: a.reading.readAt.toISOString(),
    fresh: a.fresh,
    open: a.open,
    why: a.why,
    opensAt: iso(a.opensAt),
    rank: a.rank,
    rankReason: a.rankReason,
    leads: a.leads,
  })

const reasonView = (reason: NonNullable<QueueEntry['reason']>) => ({
  kind: reason.kind,
  message: reason.message,
  opensAt: iso(reason.opensAt),
  ...(reason.cause ? { cause: reason.cause } : {}),
})

const entryView = (entry: QueueEntry) => ({
  issue: entry.issue,
  repo: entry.repo,
  project: entry.project,
  kind: entry.kind,
  prio: entry.prio,
  projectPrio: entry.projectPrio,
  byProjectPrio: entry.byProjectPrio,
  lineWaiting: entry.lineWaiting,
  reason: entry.reason ? reasonView(entry.reason) : null,
  reasons: entry.reasons?.map(reasonView),
  account: entry.account,
})

const statesView = (states: QueueStates, notice: string | null = null): QueueStatesView => {
  const switchView = (project: string) => {
    const set = states.switches.get(project)
    const state = project === WHOLE_QUEUE ? states.global : (states.projects.get(project) ?? 'run')
    return set
      ? {
          state,
          setAt: set.setAt.toISOString(),
          setBy: set.setBy,
          reason: set.reason,
          until: set.until?.toISOString() ?? null,
          lapsed: set.lapsed,
          paused: set.paused,
        }
      : null
  }
  return QueueStatesView.parse({
    global: states.global,
    projects: Object.fromEntries(states.projects),
    prios: Object.fromEntries(states.prios),
    switches: {
      queue: switchView(WHOLE_QUEUE),
      projects: Object.fromEntries(
        [...states.switches.keys()].filter((p) => p !== WHOLE_QUEUE).map((p) => [p, switchView(p)]),
      ),
    },
    quiet: states.quiet
      ? {
          project: states.quiet.project,
          from: quietOpening(states.quiet).toISOString(),
          until: states.quiet.endsAt.toISOString(),
          askedFrom: states.quiet.startsAt.toISOString(),
          endedAt: states.quiet.endedAt?.toISOString() ?? null,
          closedFrom: new Date(states.quiet.startsAt.getTime() - QUIET_LEAD_IN_MS).toISOString(),
          setBy: states.quiet.setBy,
          reason: states.quiet.reason,
        }
      : null,
    notice,
  })
}

const slotView = (slot: SlotView & { remote: RemoteGrant | null; relay?: true }): Slot => Slot.parse(slot)

/**
 * Capacity: the accounts, the host, who holds which claim, the queue states, the admission pass, and the test slots. The
 * routes exist whether or not the use cases are bound (unbound they answer 503), so the OpenAPI document is the same
 * everywhere. The slot routes are the `factory slot run` wrapper's own, hand-written in the CLI, so they stay out of the
 * document.
 */
export const capacityRoutes = (api?: CapacityApi) => {
  const unbound = failure('capacity is not wired in this process', 'unavailable')
  return new Elysia()
    .get(
      '/capacity',
      async ({ status }) => {
        if (!api) return status(503, unbound)
        const state = await api.state()
        if (!state.ok) return status(503, unavailable(state.error))
        const s = state.value
        return status(
          200,
          CapacityView.parse({
            accounts: s.accounts.map(accountView),
            host: {
              load: s.host.load,
              loadCeiling: api.limits.loadCeiling,
              memory: s.host.memory,
              memoryCeilings: api.limits.memoryCeilings,
              notes: s.host.notes,
            },
            claims: s.claims.map((claim) => ({
              issue: claim.issue,
              repo: claim.repo,
              account: claim.account,
              urgent: claim.urgent,
              takenAt: claim.takenAt.toISOString(),
            })),
            rank: s.rank && {
              lane: s.rank.lane,
              at: s.rank.at.toISOString(),
              readAt: s.rank.readAt.toISOString(),
              fresh: s.rankFresh,
              order: s.rank.order,
            },
            queue: statesView(s.states),
            slots: {
              total: api.limits.slots,
              held: s.slots.flatMap((row) =>
                row.slot !== null && row.grantedAt
                  ? [
                      {
                        slot: row.slot,
                        name: row.name,
                        grantedAt: row.grantedAt.toISOString(),
                        host: row.host ?? 'mini',
                      },
                    ]
                  : [],
              ),
              waiting: s.slots.filter((row) => row.slot === null).map((row) => row.name),
              lines: s.slotLines,
              holds: s.holds.map((hold) => ({
                ...hold,
                since: hold.since.toISOString(),
                until: hold.until.toISOString(),
              })),
            },
          }),
        )
      },
      {
        response: { 200: CapacityView, ...errorResponses(503) },
        detail: {
          operationId: 'capacity.get',
          summary:
            'the accounts and their windows, the host, who holds which claim, the queue states and the test slots',
        },
      },
    )
    .get(
      '/v1/accounts',
      async ({ status }) => {
        if (!api) return status(503, unbound)
        const view = await api.accounts()
        return view.ok ? status(200, AccountsView.parse(view.value)) : status(503, unavailable(view.error))
      },
      {
        response: { 200: AccountsView, ...errorResponses(503) },
        detail: {
          operationId: 'accounts.status',
          summary:
            'every account as the picker judges it (state, mode, limits, lanes, forecast, resets) with the leads running',
        },
      },
    )
    .get(
      '/v1/accounts/lines',
      async ({ status }) => {
        if (!api) return status(503, unbound)
        const lines = await api.accountLines()
        return lines.ok ? status(200, AccountLines.parse(lines.value)) : status(503, unavailable(lines.error))
      },
      {
        response: { 200: AccountLines, ...errorResponses(503) },
        detail: {
          operationId: 'accounts.lines',
          summary: "each account's weekly percent by the hour, 14 days back and 14 ahead, with its resets",
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/v1/accounts/short-order',
      async ({ body, status }) => {
        if (!api) return status(503, unbound)
        const set = await api.setShortOrder(body)
        if (set.ok) return status(200, ShortOrderView.parse(set.value))
        return set.error.kind === 'refused'
          ? status(422, failure(set.error.detail, 'refused'))
          : status(503, unavailable(set.error))
      },
      {
        body: ShortOrderBody,
        response: { 200: ShortOrderView, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'accounts.short-order',
          summary: 'turn the order for short weeks on or off, or store who stops first; claude-account order sees it',
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/v1/accounts/:id/mode',
      async ({ params, body, status }) => {
        if (!api) return status(503, unbound)
        const set = await api.setAccountMode(params.id, body)
        if (set.ok) return status(200, AccountModeAnswer.parse({ account: params.id, mode: set.value }))
        return set.error.kind === 'refused'
          ? status(422, failure(set.error.detail, 'refused'))
          : status(503, unavailable(set.error))
      },
      {
        params: z.object({ id: z.string().min(1) }),
        body: AccountModeBody,
        response: { 200: AccountModeAnswer, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'accounts.mode',
          summary:
            'set a mode override on an account: normal, drain, reserve (with for) or paused, until an ISO time or reset; claude-account sees it',
          'x-cli': { args: ['mode'] },
        },
      },
    )
    .delete(
      '/v1/accounts/:id/mode',
      async ({ params, status }) => {
        if (!api) return status(503, unbound)
        const cleared = await api.clearAccountMode(params.id)
        if (cleared.ok) return status(200, AccountModeAnswer.parse({ account: params.id, mode: cleared.value }))
        return cleared.error.kind === 'refused'
          ? status(422, failure(cleared.error.detail, 'refused'))
          : status(503, unavailable(cleared.error))
      },
      {
        params: z.object({ id: z.string().min(1) }),
        response: { 200: AccountModeAnswer, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'accounts.mode-clear',
          summary: "clear an account's mode override; the registry's mode applies again",
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/capacity/refresh',
      async ({ status }) => {
        if (!api) return status(503, unbound)
        const polled = await api.refresh()
        return polled.ok
          ? status(200, RefreshAnswer.parse({ accounts: polled.value.map(accountView) }))
          : status(503, unavailable(polled.error))
      },
      {
        response: { 200: RefreshAnswer, ...errorResponses(503) },
        detail: { operationId: 'capacity.refresh', summary: 'poll the account picker now and store the readings' },
      },
    )
    .post(
      '/capacity/admit',
      async ({ status }) => {
        if (!api) return status(503, unbound)
        const pass = await api.admit()
        if (!pass.ok) return status(503, unavailable(pass.error))
        return status(
          200,
          AdmitAnswer.parse({
            admitted: pass.value.admitted,
            queue: pass.value.queue.map(entryView),
            notes: pass.value.notes,
          }),
        )
      },
      {
        response: { 200: AdmitAnswer, ...errorResponses(503) },
        detail: {
          operationId: 'capacity.admit',
          summary: 'admit every queued Issue that nothing keeps out, one at a time, and say why the others stay queued',
        },
      },
    )
    .get(
      '/queue/order',
      async ({ status }) => {
        if (!api) return status(503, unbound)
        const view = await api.queue()
        return view.ok
          ? status(200, QueueOrder.parse({ queue: view.value.queue.map(entryView), notes: view.value.notes }))
          : status(503, unavailable(view.error))
      },
      {
        response: { 200: QueueOrder, ...errorResponses(503) },
        detail: {
          operationId: 'queue.order',
          summary: 'the queued Issues in the order they are looked at, each with the reason it stays queued',
        },
      },
    )
    .get(
      '/queue',
      async ({ query, status }) => {
        if (!api) return status(503, unbound)
        const states = await api.queueStates(query.project)
        if (states.ok) return status(200, statesView(states.value))
        return states.error.kind === 'refused'
          ? status(422, outsideRoots(states.error))
          : status(503, unavailable(states.error))
      },
      {
        query: z.object({ project: z.string().min(1).optional() }),
        response: { 200: QueueStatesView, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'queue.get',
          summary: 'the queue state per scope: run or drain, with who set it, when and why',
        },
      },
    )
    .get(
      '/v1/away',
      async ({ query, status }) => {
        if (!api) return status(503, unbound)
        const read = await api.away({ log: query.log === 'true' })
        return read.ok ? status(200, awayView(read.value)) : status(503, unavailable(read.error))
      },
      {
        query: AwayQuery,
        response: { 200: AwayView, ...errorResponses(400, 503) },
        detail: {
          operationId: 'away.get',
          summary:
            "the owner's away record and whether it is scheduled, active or ended now, the credit cap against the spend when one is set; --log adds the history",
        },
      },
    )
    .get(
      '/v1/away/letter',
      async ({ query, status }) => {
        if (!api) return status(503, unbound)
        const read = await api.awayLetter({ date: query.date })
        if (read.ok) return status(200, awayLetterView(read.value))
        return read.error.kind === 'refused'
          ? status(422, awayRefused(read.error))
          : status(503, unavailable(read.error))
      },
      {
        query: AwayLetterQuery,
        response: { 200: AwayLetterView, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'away.letter',
          summary:
            "the away letter of a date (default today) as the log kept it, how its send stands, or today's built now when none is kept yet; sends nothing",
        },
      },
    )
    .put(
      '/v1/away',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const set = await api.setAway({ ...body, by: ownerActorOf(request) })
        if (set.ok) return status(200, awayView(set.value))
        return set.error.kind === 'refused' ? status(422, awayRefused(set.error)) : status(503, unavailable(set.error))
      },
      {
        body: AwaySetBody,
        response: { 200: AwayView, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'away.set',
          summary:
            'set the owner away from now or a date until a date (at most 60 days after it): who may reach him, what work repos do, which projects freeze, and a cap on the metered API credit (dollars) for the whole window; replaces the record and logs both',
        },
      },
    )
    .post(
      '/v1/away/end',
      async ({ request, status }) => {
        if (!api) return status(503, unbound)
        const ended = await api.endAway({ by: ownerActorOf(request) })
        if (ended.ok) return status(200, awayView(ended.value))
        return ended.error.kind === 'refused'
          ? status(422, awayRefused(ended.error))
          : status(503, unavailable(ended.error))
      },
      {
        response: { 200: AwayView, ...errorResponses(400, 422, 503) },
        detail: { operationId: 'away.end', summary: 'end the away record now; the log keeps the end' },
      },
    )
    .put(
      '/queue',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        // a chat's agent switches only on a message of his, so the switch is his
        const chat = threadOf(request)
        const states = await api.setQueueState({
          project: body.project,
          state: body.state,
          by: chat === null ? ownerActorOf(request) : 'owner',
          reason: body.reason,
          until: body.until,
          paused: body.paused,
          ...(chat === null ? {} : { onHisWord: { his: threadCallOf(request)?.his ?? null } }),
        })
        if (states.ok) return status(200, statesView(states.value.states, states.value.notice))
        return states.error.kind === 'refused'
          ? status(422, refusedSet(states.error))
          : status(503, unavailable(states.error))
      },
      {
        body: QueueSetBody,
        response: { 200: QueueStatesView, ...errorResponses(400, 422, 503) },
        detail: {
          operationId: 'queue.set',
          summary:
            'set the queue state of the whole queue or one project: run or drain; a drain takes until (an ISO time up to a year ahead, when it ends by itself) and a reason; paused (one project, no end) starts nothing but security fixes',
          'x-cli': { args: ['state'] },
        },
      },
    )
    .put(
      '/queue/quiet',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const { project, at, minutes, reason, off } = body
        if (!off && (project === null || at === null || minutes === null))
          return status(
            422,
            failure('a quiet window takes a project, --at and --minutes; --off clears it', 'quiet_window'),
          )
        const states = await api.setQuietWindow({
          window: off ? null : { project: project as string, at: at as string, minutes: minutes as number, reason },
          by: ownerActorOf(request),
        })
        if (states.ok) return status(200, statesView(states.value))
        if (states.error.kind === 'unknown_project') return status(404, failure(states.error.detail, 'unknown_project'))
        return states.error.kind === 'refused'
          ? status(422, failure(states.error.detail, 'quiet_window'))
          : status(503, unavailable(states.error))
      },
      {
        body: QueueQuietBody,
        response: { 200: QueueStatesView, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'queue.quiet',
          summary:
            'set the quiet window of the dev host: from up to 30 minutes before --at (an ISO time or now) nothing new starts; it opens once the host is quiet (--at now opens at once), runs one lead of the project for --minutes and ends once the project has nothing running; --off clears it',
        },
      },
    )
    .put(
      '/queue/prio',
      async ({ body, status }) => {
        if (!api) return status(503, unbound)
        const states = await api.setProjectPrio(body)
        if (states.ok) return status(200, statesView(states.value))
        if (states.error.kind === 'unknown_project') return status(404, failure(states.error.detail, 'unknown_project'))
        return states.error.kind === 'refused'
          ? status(422, outsideRoots(states.error))
          : status(503, unavailable(states.error))
      },
      {
        body: QueuePrioBody,
        response: { 200: QueueStatesView, ...errorResponses(400, 404, 422, 503) },
        detail: {
          operationId: 'queue.prio',
          summary:
            "set a project's priority, the owner's: among queued Issues of one plan rank and Issue priority, a higher project starts first",
          'x-cli': { args: ['prio'] },
        },
      },
    )
    .get(
      '/slots/home',
      async ({ status }) => {
        if (!api) return status(503, unbound)
        const view = await api.slotHome()
        return view.ok ? status(200, SlotHomeView.parse(view.value)) : status(503, unavailable(view.error))
      },
      { response: { 200: SlotHomeView, ...errorResponses(503) }, detail: { hide: true, operationId: 'slots.home' } },
    )
    .put(
      '/slots/:id',
      async ({ params, body, request, status }) => {
        if (!api) return status(503, unbound)
        const touched = await api.touchSlot(
          {
            id: params.id,
            name: body.name,
            make: body.make,
            cwd: body.cwd,
            limitMs: body.limitMs,
            rssMib: body.rssMib,
            peakRssMib: body.peakRssMib,
            holding: body.holding,
            remote: body.remote,
            native: body.native,
            stays: body.stays,
            installs: body.installs,
            hostTool: body.hostTool,
            browser: body.browser,
            repoBun: body.repoBun,
            pin: body.pin,
            notOn: body.notOn,
            offMini: body.offMini,
            confirms: body.confirms,
            runningOn: body.runningOn,
            branch: body.branch,
            landing: body.landing,
            under: body.under,
            relay: body.relay,
          },
          remoteLeadOf(request),
        )
        return touched.ok ? status(200, slotView(touched.value)) : status(503, unavailable(touched.error))
      },
      {
        params: z.object({ id: z.string().min(1).max(200) }),
        body: SlotBody,
        response: { 200: Slot, ...errorResponses(400, 422, 503) },
        detail: { hide: true, operationId: 'slots.touch' },
      },
    )
    .delete(
      '/slots/:id',
      async ({ params, request, status }) => {
        if (!api) return status(503, unbound)
        const released = await api.giveSlotBack(params.id, remoteLeadOf(request))
        return released.ok
          ? status(200, SlotRelease.parse({ released: released.value }))
          : status(503, unavailable(released.error))
      },
      {
        params: z.object({ id: z.string().min(1).max(200) }),
        response: { 200: SlotRelease, ...errorResponses(503) },
        detail: { hide: true, operationId: 'slots.release' },
      },
    )
    .post(
      '/slots/:id/cost',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const recorded = await api.recordStepCost(body, remoteLeadOf(request))
        return recorded.ok
          ? status(200, SlotRelease.parse({ released: true }))
          : status(503, unavailable(recorded.error))
      },
      {
        params: z.object({ id: z.string().min(1).max(200) }),
        body: StepCost,
        response: { 200: SlotRelease, ...errorResponses(400, 503) },
        detail: { hide: true, operationId: 'slots.cost' },
      },
    )
    .post(
      '/slots/:id/start',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const recorded = await api.recordStepStart(body, remoteLeadOf(request))
        return recorded.ok
          ? status(200, SlotRelease.parse({ released: true }))
          : status(503, unavailable(recorded.error))
      },
      {
        params: z.object({ id: z.string().min(1).max(200) }),
        body: StepStart,
        response: { 200: SlotRelease, ...errorResponses(400, 503) },
        detail: { hide: true, operationId: 'slots.start' },
      },
    )
    .post(
      '/slots/green',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const found = await api.greenStep(body, remoteLeadOf(request))
        return found.ok ? status(200, GreenStep.parse(found.value)) : status(503, unavailable(found.error))
      },
      {
        body: GreenStepBody,
        response: { 200: GreenStep, ...errorResponses(400, 503) },
        detail: { hide: true, operationId: 'slots.green' },
      },
    )
    .post(
      '/slots/answered',
      async ({ body, request, status }) => {
        if (!api) return status(503, unbound)
        const recorded = await api.recordStepAnswer(body.run, remoteLeadOf(request))
        return recorded.ok
          ? status(200, SlotRelease.parse({ released: recorded.value }))
          : status(503, unavailable(recorded.error))
      },
      {
        body: StepAnswerBody,
        response: { 200: SlotRelease, ...errorResponses(400, 503) },
        detail: { hide: true, operationId: 'slots.answered' },
      },
    )
    .post(
      '/merge-windows',
      async ({ body, status }) => {
        if (!api) return status(503, unbound)
        const recorded = await api.recordMergeWindow({
          project: body.project,
          cwd: body.cwd,
          requestedAt: new Date(body.requestedAt),
          acquiredAt: body.acquiredAt === null ? null : new Date(body.acquiredAt),
          releasedAt: new Date(body.releasedAt),
          exitCode: body.exitCode,
          step: body.step ?? null,
          head: body.head ?? null,
          allowRed: body.allowRed ?? null,
          noCi: body.noCi ?? null,
          enteredGreen: body.enteredGreen ?? null,
          ci: body.ci ?? null,
        })
        return recorded.ok
          ? status(200, SlotRelease.parse({ released: true }))
          : status(503, unavailable(recorded.error))
      },
      {
        body: MergeWindow,
        response: { 200: SlotRelease, ...errorResponses(400, 503) },
        detail: { hide: true, operationId: 'mergeWindows.record' },
      },
    )
}
