import {
  readIncidentResumes,
  kindOfPayload,
  DEFAULT_RESUME_RULES,
  type ErrorPoint,
  type Pending,
  OFFLINE_KIND,
  planResumes,
  type ResumeRules,
  resumePrefix,
  resumeText,
  sentCount,
  type Step,
} from '../domains/leads/apierror.ts'
import { leadKey } from '../domains/leads/names.ts'
import type { ApiErrorPorts, AuthMarkRow, LeadAttempt, LoginErrands, TranscriptTails } from '../domains/leads/ports.ts'
import { deriveSession, type HookFact, type SessionView } from '../domains/leads/session.ts'
import { ok } from '../kernel/result.ts'
import { type LeadDeps, loadIssue } from './leads.ts'
import { freshSession } from './leads-fresh.ts'
import { hostDown } from './leads-silence.ts'

/** The resume rules in force: the domain's, with the waits and the stagger the settings name. The steward reads the same ones. */
export const resumeRulesOf = (input: { delaysMs: readonly number[]; staggerMs: number }): ResumeRules => ({
  ...DEFAULT_RESUME_RULES,
  delaysMs: input.delaysMs,
  staggerMs: input.staggerMs,
})

/** The API-error path's ports from its parts and the settings: the rules (the waits, the stagger) are the domain's, the numbers the settings'. */
export function apiErrorPorts(input: {
  tails: TranscriptTails
  errands: LoginErrands
  delaysMs: readonly number[]
  staggerMs: number
  detectAfterMs: number
  probeEveryMs: number
  online?: () => Promise<boolean | null>
}): ApiErrorPorts {
  return {
    tails: input.tails,
    errands: input.errands,
    rules: resumeRulesOf(input),
    detectAfterMs: input.detectAfterMs,
    probeEveryMs: input.probeEveryMs,
    ...(input.online ? { online: input.online } : {}),
  }
}

/** What the API-error path of one pass did. */
export interface ApiErrorPass {
  /** sessions found through their transcript (no `StopFailure` hook told of them) */
  detected: number
  /** `continue` typed (or a draft submitted) */
  resumed: number
  /** leads given a fresh conversation because theirs refills after each compact */
  fresh: number
  /** accounts marked "not signed in", each with its Errand */
  marked: number
  /** account marks closed because the owner's Errand is done */
  cleared: number
  /** edge incidents recorded or grown */
  edges: number
  /** the owner's plan sessions on an API-error screen that were sent a `continue` once the line was back */
  plansResumed: number
}

/** A pass that found and did nothing. */
export const NO_API_ERRORS: ApiErrorPass = {
  detected: 0,
  resumed: 0,
  fresh: 0,
  marked: 0,
  cleared: 0,
  edges: 0,
  plansResumed: 0,
}

/** The recent errors that make an edge incident are read over this long. */
const POINT_HORIZON_MS = 30 * 60_000

/** What the path keeps between passes: when each session's transcript was last read. Losing it costs one read. */
export interface ApiErrorMemory {
  probed: Map<string, number>
  /** when the host's line was last seen down; a plan session is resumed only after one this recent */
  offlineAt: number | null
  /** the plan sessions already sent a `continue`: how many, and when the last */
  plans: Map<string, { count: number; at: number }>
}

export const apiErrorMemory = (): ApiErrorMemory => ({ probed: new Map(), offlineAt: null, plans: new Map() })

/** A plan session is resumed only after an offline incident this recent: the line it lost is the line that is back. */
const PLAN_OFFLINE_HORIZON_MS = 30 * 60_000

/** A plan session is sent one `continue`, and one more a minute on if its screen still shows the error: it is the owner's. */
const PLAN_RESUMES_MAX = 2

interface Entry {
  row: LeadAttempt
  name: string
  facts: HookFact[]
  view: SessionView
  /** this attempt's `continue` deliveries, as claimed: key, time, and when the terminal took the text */
  resumes: { key: string; at: Date; typedAt: Date | null }[]
}

interface Loaded {
  entries: Entry[]
  marks: AuthMarkRow[]
}

/** The leads the factory answers: a started attempt of a `working` or `watching` Issue, with its session derived and its resumes. */
async function load(deps: LeadDeps): Promise<Loaded | null> {
  const loaded = await deps.uow.run(async ({ work, leads }) => {
    const entries: Entry[] = []
    for (const row of await leads.followed()) {
      const issue = await loadIssue(work, row.issueId)
      if (!issue || issue.issue.attempt !== row.attempt || !row.terminal || hostDown(deps, row.host)) continue
      const { state } = issue.issue
      if (state !== 'working' && state !== 'watching') continue
      const name = leadKey(row.issueId, row.attempt)
      const facts = await leads.hookFacts(name)
      const resumes = (await leads.resumesOf(row.issueId, row.attempt)).map((d) => ({
        key: d.key,
        at: d.claimedAt,
        typedAt: d.typedAt,
      }))
      entries.push({ row, name, facts, view: deriveSession(facts), resumes })
    }
    return ok({ entries, marks: await leads.authMarks() })
  })
  return loaded.ok ? loaded.value : null
}

/**
 * A turn that ends on an API error fires `StopFailure`, not `Stop`; a session whose hook did not run (an install that
 * predates it, a hook that failed) shows a turn that never ends. A turn open and silent for `detectAfterMs` has the end of
 * its transcript read, at most every `probeEveryMs`, and an API error written after the turn began is recorded as the same
 * fact the hook would have stored. Returns how many it found.
 */
async function detect(deps: LeadDeps, entries: readonly Entry[], memory: ApiErrorMemory): Promise<number> {
  const ports = deps.apiErrors
  if (!ports) return 0
  const now = deps.clock.now().getTime()
  let found = 0
  for (const { row, name, view } of entries) {
    if (view.state !== 'working' || !view.turnStartedAt || !view.transcriptPath) continue
    const quiet = now - Math.max(view.lastEventAt?.getTime() ?? 0, view.turnStartedAt.getTime())
    if (quiet < ports.detectAfterMs) continue
    if (now - (memory.probed.get(name) ?? 0) < ports.probeEveryMs) continue
    memory.probed.set(name, now)
    const tail = await ports.tails.apiError(view.transcriptPath)
    if (!tail.ok || !tail.value || tail.value.at <= view.turnStartedAt) continue
    // A rate limit is the account's wall, which its own hook and stall answer; only the other errors are found here.
    if (tail.value.error === 'rate_limit') continue
    const { at, error, status, text } = tail.value
    const stored = await deps.uow.run(async ({ leads }) =>
      ok(
        await leads.appendHook({
          issue: row.issueId,
          attempt: row.attempt,
          session: name,
          // the turn and the error's own time: a replay of the same read is the same key
          fact: {
            key: `${name}:api_error:${view.turns}:tail:${at.getTime()}`,
            kind: 'api_error',
            at,
            payload: {
              ...(error ? { error } : {}),
              ...(status === null ? {} : { status }),
              message: text,
              source: 'transcript',
            },
          },
          receivedAt: deps.clock.now(),
        }),
      ),
    )
    if (stored.ok && stored.value) found++
  }
  return found
}

/** The errors of the last half hour that a burst is found in: transient ones only, one per fact. */
function pointsOf(entries: readonly Entry[], now: Date): ErrorPoint[] {
  const from = now.getTime() - POINT_HORIZON_MS
  return entries.flatMap(({ name, facts }) =>
    facts.flatMap((fact) =>
      fact.kind === 'api_error' && fact.at.getTime() >= from && kindOfPayload(fact.payload).name === 'transient'
        ? [{ session: name, key: fact.key, at: fact.at }]
        : [],
    ),
  )
}

function pendingOf(
  entries: readonly Entry[],
  marks: readonly AuthMarkRow[],
  at: { now: Date; rules: ResumeRules },
): Pending[] {
  return entries.flatMap(({ row, name, facts, view, resumes }) => {
    const incident = view.apiIncident
    // `idle`: a turn that started since is working again, and its own end or its next error is the next fact.
    if (!incident || view.state !== 'idle') return []
    const prefix = resumePrefix(name, incident.key)
    const mark = marks.find((m) => m.account === row.account)
    // A `continue` is typed, not yet taken: what became of each is read from the session's own hooks.
    const sent = readIncidentResumes({
      facts,
      deliveries: resumes.filter((r) => r.key.startsWith(prefix)).map((r) => ({ claimedAt: r.at, typedAt: r.typedAt })),
      firstAt: incident.firstAt,
      now: at.now,
      rules: at.rules,
    })
    return [
      {
        session: name,
        issue: row.issueId,
        attempt: row.attempt,
        account: row.account,
        incident,
        ...sent,
        mark: mark ? { markedAt: mark.markedAt, clearedAt: mark.clearedAt } : null,
      },
    ]
  })
}

/** One `continue`: claimed first (the key is the delivery's, so a replay finds it), then typed into the lead's terminal. */
async function resume(deps: LeadDeps, step: Extract<Step, { kind: 'resume' }>): Promise<boolean> {
  const { pending, key, text } = step
  // A quiet window holds the `continue` too: it starts a turn.
  if (await deps.claims.quiet?.(pending.issue)) return false
  const claimed = await deps.uow.run(async ({ leads }) =>
    ok(
      await leads.claimDelivery({
        key,
        issueId: pending.issue,
        attempt: pending.attempt,
        kind: 'resume',
        text,
        claimedAt: deps.clock.now(),
      }),
    ),
  )
  if (!claimed.ok || !claimed.value) return false
  // Nothing typed is no resume: a lead with no live terminal, a screen that is not the API-error state ('busy') or a send the core
  // refused gives the claim back and the next pass looks again. A call that told us nothing ('uncertain') may have typed, so its
  // claim stays spent.
  const release = async (): Promise<false> => {
    await deps.uow.run(async ({ leads }) => {
      await leads.unclaimDelivery(key)
      return ok(undefined)
    })
    return false
  }
  const found = await deps.terminals.find(pending.session)
  const live = found.ok ? found.value.find((terminal) => terminal.live) : undefined
  if (!live) return release()
  await deps.typePace?.()
  const typed = await deps.terminals.resume({ terminal: live.address, text })
  if (typed.ok && typed.value === 'busy') return release()
  if (!typed.ok) return typed.error.detail.startsWith('uncertain') ? false : release()
  const at = deps.clock.now()
  await deps.uow.run(async ({ leads }) => {
    await leads.markTyped(key, at, true)
    return ok(undefined)
  })
  return true
}

/** An account whose login failed: the Errand is raised once (its key is the account's) and the account is marked. */
async function markAccount(deps: LeadDeps, step: Extract<Step, { kind: 'mark_account' }>): Promise<boolean> {
  const ports = deps.apiErrors
  if (!ports) return false
  const errandKey = `account-login:${step.account}`
  const raised = await ports.errands.raise({ account: step.account, key: errandKey, label: step.label })
  if (!raised.ok) return false
  const at = deps.clock.now()
  const marked = await deps.uow.run(async ({ leads }) => {
    await leads.markAuth({ account: step.account, at, errandKey, label: step.label })
    return ok(undefined)
  })
  return marked.ok
}

/** Marks whose Errand is no longer open close: the account answers again, and its leads are resumed as a transient error is. */
async function clearMarks(deps: LeadDeps, marks: readonly AuthMarkRow[]): Promise<number> {
  const ports = deps.apiErrors
  const open = marks.filter((mark) => mark.clearedAt === null)
  if (!ports || open.length === 0) return 0
  const errands = await ports.errands.open()
  if (!errands.ok) return 0
  let cleared = 0
  for (const mark of open) {
    if (errands.value.has(mark.errandKey)) continue
    const at = deps.clock.now()
    const done = await deps.uow.run(async ({ leads }) => {
      await leads.clearAuth(mark.account, at)
      return ok(undefined)
    })
    if (done.ok) cleared++
  }
  return cleared
}

/**
 * The API-error path of the lead tick: finds the sessions whose turn ended on an API error, answers each by its class, and
 * leaves the rest to the steward.
 *  - transient (a Cloudflare 403, 429, 5xx, a timeout): `continue` after 1 minute, then 3, then 10, five times at most; an
 *    edge incident (three or more leads within five minutes) shares one clock, is staggered and is one friction row;
 *  - auth (a 401, a revoked token): the account is marked, never admitted on again until its Errand is done, and the Errand
 *    "log in account X" is raised once per account; nothing is moved.
 *  - context (it refills after each compact): one fresh conversation, then the Issue waits (`leads-fresh.ts`).
 * Every step finds its own work done, so a pass twice in a row types nothing twice.
 */
export async function handleApiErrors(deps: LeadDeps, memory: ApiErrorMemory): Promise<ApiErrorPass> {
  const pass: ApiErrorPass = { ...NO_API_ERRORS }
  const ports = deps.apiErrors
  if (!ports) return pass
  let loaded = await load(deps)
  if (!loaded) return pass
  pass.detected = await detect(deps, loaded.entries, memory)
  if (pass.detected > 0) loaded = (await load(deps)) ?? loaded
  pass.cleared = await clearMarks(deps, loaded.marks)
  if (pass.cleared > 0) loaded = (await load(deps)) ?? loaded

  const now = deps.clock.now()
  const pending = pendingOf(loaded.entries, loaded.marks, { now, rules: ports.rules })
  const offlineLeads = pending.some((p) => p.incident.kind.offline && p.incident.kind.name === 'transient')
  if (offlineLeads) memory.offlineAt = now.getTime()
  // Whether the host has its line: asked only while an offline incident is on, or was within the half hour.
  const watching =
    offlineLeads || (memory.offlineAt !== null && now.getTime() - memory.offlineAt < PLAN_OFFLINE_HORIZON_MS)
  const online = watching && ports.online ? await ports.online() : null
  if (online === false) memory.offlineAt = now.getTime()
  const plan = planResumes({ now, pending, points: pointsOf(loaded.entries, now), rules: ports.rules, online })
  // The owner's plan sessions hit the same edge: counted with the incident (they are his, not the factory's, so only a lost line,
  // never the edge's own errors, has one typed into them: see `resumePlans`).
  const plans = plan.edges.length > 0 ? await deps.terminals.planErrors() : null
  const planCount = plans?.ok ? plans.value.length : 0
  for (const edge of plan.edges) {
    const recorded = await deps.uow.run(async ({ leads }) => {
      await leads.recordEdge({
        key: edge.key,
        firstAt: edge.from,
        lastAt: edge.to,
        leads: edge.sessions.length,
        plans: planCount,
        at: now,
      })
      return ok(undefined)
    })
    if (recorded.ok) pass.edges++
  }
  for (const step of plan.steps) {
    if (step.kind === 'resume') {
      if (await resume(deps, step)) pass.resumed++
    } else if (step.kind === 'fresh') {
      if ((await freshSession(deps, step.pending)) === 'started') pass.fresh++
    } else if (await markAccount(deps, step)) pass.marked++
  }
  // The line is back when linewatch says so; where it cannot say, once every offline incident has had its first `continue`.
  const lineBack =
    online === true || (online === null && !pending.some((p) => p.incident.kind.offline && sentCount(p) === 0))
  if (watching && lineBack && memory.offlineAt !== null) {
    pass.plansResumed = await resumePlans(deps, memory, { now, rules: ports.rules })
  }
  return pass
}

/**
 * The owner's own plan sessions that sat at the same error when the line was lost: once it is back one `continue` goes into
 * each, the leads' backoff apart, and never over a draft of his. One per pass, so the line is not hit by them all at once. A
 * plan session that errors on anything but a lost line is his to answer, as before.
 */
async function resumePlans(
  deps: LeadDeps,
  memory: ApiErrorMemory,
  at: { now: Date; rules: ResumeRules },
): Promise<number> {
  const errored = await deps.terminals.planErrors()
  if (!errored.ok) return 0
  const now = at.now.getTime()
  for (const name of memory.plans.keys()) if (!errored.value.includes(name)) memory.plans.delete(name)
  for (const name of errored.value) {
    const done = memory.plans.get(name)
    const count = done?.count ?? 0
    if (count >= PLAN_RESUMES_MAX || (done && now - done.at < (at.rules.delaysMs[0] ?? 60_000))) continue
    // Counted before the send: a pass beside this one reads the memory while the send runs.
    memory.plans.set(name, { count: count + 1, at: now })
    const sent = await deps.terminals.resumePlan({
      name,
      text: resumeText(OFFLINE_KIND, count + 1, PLAN_RESUMES_MAX),
    })
    // A send that may have typed (the adapter's "uncertain" timeout) is counted like one that did, so the cap and the minute between
    // hold; a refusal or a failure before it typed anything is not.
    const mayHaveTyped = !sent.ok && sent.error.kind === 'timeout' && sent.error.detail.startsWith('uncertain')
    if (sent.ok ? sent.value !== 'continued' : !mayHaveTyped) {
      if (done) memory.plans.set(name, done)
      else memory.plans.delete(name)
      continue
    }
    return sent.ok ? 1 : 0
  }
  return 0
}
