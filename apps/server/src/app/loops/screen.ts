import type { Intake } from '../intake.ts'
import type { IntakeStore, OpenIssues, Screening, SignalRow } from '../../domains/intake/ports.ts'
import { checkScreen, SCREEN_BATCH, screenBackoffMs, screenRequest, screenTarget } from '../../domains/intake/screen.ts'
import type { Clock } from '../../kernel/clock.ts'
import type { AgwPort } from '../../kernel/agw.ts'
import type { Key } from '../../kernel/keys.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

export interface ScreenDeps {
  uow: UnitOfWork<{ intake: IntakeStore }>
  clock: Clock
  agw: AgwPort
  openIssues: OpenIssues
  /** planning's project reader: which repos are projects (and not work repos), and their names */
  projects: {
    find(repo: string): Promise<Result<{ work: boolean } | null, PortError>>
    names(): Promise<Result<string[], PortError>>
  }
  /** intake's own use cases: they open their transactions and look at the signal's state again */
  promote: Intake['promote']
  /** a dismissal, or the one notice to the owner about a monitor still down with no route */
  dismiss: Intake['turnAway']
  /** a duplicate of an open Issue becomes a note on it */
  join: Intake['join']
}

export interface ScreenPass {
  looked: number
  promoted: number
  dismissed: number
  /** a monitor down with no route: the owner was told instead of a dismissal */
  told: number
  /** a duplicate that became a note on the open Issue */
  joined: number
  /** the owner acted first */
  notHeld: number
  /** calls that failed or whose answer could not be acted on */
  failed: number
  /** of those, the ones whose call answered but promote or dismiss was refused */
  actFailed: number
  problems: string[]
}

type Out<T> = Promise<Result<T, PortError>>

const detailOf = (error: { kind: string } & Partial<{ detail: string }>): string =>
  `${error.kind}${error.detail ? `: ${error.detail}` : ''}`.slice(0, 300)

/** Records a screening while the signal is still held; the owner may have acted since the claim. */
async function record(deps: ScreenDeps, id: string, screening: Screening): Promise<string | null> {
  const stored = await deps.uow.run(async ({ intake }) => ok(await intake.setScreening(id, screening)))
  return stored.ok ? null : `${id}: ${stored.error.detail}`.slice(0, 300)
}

/** The call's key: `screen:<signal>:<attempt>`; a failed call is the next attempt. */
export const screenKey = (id: string, attempt: number): Key => WORKFLOWS.screen.key(id, attempt)

async function screenOne(deps: ScreenDeps, row: SignalRow, names: string[], pass: ScreenPass): Promise<void> {
  const signal = row.received.signal
  // A lead's finding for a work repo is released by the pass before any look and no workflow reads it: one whose release was
  // refused waits for the next pass.
  const home = signal.repo ? await deps.projects.find(signal.repo) : ok(null)
  if (!home.ok) {
    pass.problems.push(`${row.id}: ${home.error.detail}`.slice(0, 300))
    return
  }
  if (home.value?.work) {
    const problem = await record(deps, row.id, {
      ...row.screening,
      retryAt: new Date(deps.clock.now().getTime() + screenBackoffMs(0)),
    })
    if (problem) pass.problems.push(problem)
    return
  }
  const open = signal.repo ? await deps.openIssues.inRepo(signal.repo) : ok([])
  if (!open.ok) {
    pass.problems.push(`${row.id}: ${open.error.detail}`.slice(0, 300))
    return
  }

  const attempt = row.screening.attempts
  const answered = await deps.agw.run(
    'screen',
    screenRequest(row, open.value, names, scrub),
    screenKey(row.id, attempt),
  )
  // what the signal carries now: the stamp of the Judge's decision once there is one, which a refused act keeps
  let screening = row.screening
  const fail = async (why: string): Promise<void> => {
    pass.failed++
    pass.problems.push(`${row.id}: ${why}`.slice(0, 300))
    const now = deps.clock.now()
    const problem = await record(deps, row.id, {
      ...screening,
      attempts: attempt + 1,
      retryAt: new Date(now.getTime() + screenBackoffMs(attempt)),
    })
    if (problem) pass.problems.push(problem)
  }
  if (!answered.ok) return fail(`${answered.error.kind}: ${answered.error.detail}`)

  const target = screenTarget(signal.repo, answered.value)
  let repoKnown = false
  if (target !== null) {
    const found = await deps.projects.find(target)
    if (!found.ok) return fail(found.error.detail)
    repoKnown = found.value !== null && !found.value.work
  }
  // every screening ends in a decision: nothing waits on the owner
  const checked = checkScreen({ signalRepo: signal.repo, openIssues: open.value, repoKnown }, answered.value)

  // what the Judge decided is kept on the signal while it is still held (the case file's screen history reads it)
  const advice = answered.value.recommendation?.trim() || answered.value.reason.trim()
  screening = { ...row.screening, note: advice.slice(0, 600), at: deps.clock.now(), retryAt: null }
  const stamped = await record(deps, row.id, screening)
  if (stamped) pass.problems.push(stamped)

  const acted =
    checked.action === 'promote'
      ? await deps.promote(row.id, { repo: checked.repo }, 'screen', checked.steer)
      : checked.action === 'join'
        ? await deps.join(row.id, { issue: checked.issue, reason: checked.reason }, 'screen')
        : await deps.dismiss(row.id, { reason: checked.reason }, 'screen')
  if (acted.ok) {
    if (checked.action === 'promote') pass.promoted++
    // a duplicate whose Issue closed meanwhile was dismissed by the join, not noted
    else if (checked.action === 'join' && 'outcome' in acted.value && acted.value.outcome === 'amended') pass.joined++
    else if ('state' in acted.value && acted.value.state === 'told') pass.told++
    else pass.dismissed++
    return
  }
  if (acted.error.kind === 'not_held') {
    pass.notHeld++
    return
  }
  pass.actFailed++
  return fail(detailOf(acted.error))
}

/** The quarantined signals a pass reads when it looks for a lead's finding the owner no longer has to promote. */
const RELEASE_SCAN = 200

/**
 * A lead's finding for a work repo is no longer quarantined (the lead speaks for the owner): one quarantined before that is filed the
 * way a promoted signal is, oldest first, so its words never wait for the owner and a later duplicate joins its Issue.
 * No workflow reads it. A refusal is a problem of the pass; the signal stays quarantined and is tried again on the next.
 */
async function releaseWorkRepoFindings(deps: ScreenDeps, pass: ScreenPass): Promise<void> {
  const held = await deps.uow.run(async ({ intake }) => ok(await intake.heldFromAgents(RELEASE_SCAN)))
  if (!held.ok) {
    pass.problems.push(held.error.detail.slice(0, 300))
    return
  }
  for (const row of held.value) {
    const { signal } = row.received
    if (!signal.repo) continue
    const home = await deps.projects.find(signal.repo)
    if (!home.ok) {
      pass.problems.push(`${row.id}: ${home.error.detail}`.slice(0, 300))
      continue
    }
    if (!home.value?.work) continue
    const filed = await deps.promote(row.id, { repo: signal.repo }, 'screen')
    if (filed.ok) pass.promoted++
    else if (filed.error.kind === 'not_held') pass.notHeld++
    else pass.problems.push(`${row.id}: ${detailOf(filed.error)}`.slice(0, 300))
  }
}

/**
 * One pass of the screen loop: first a lead's finding quarantined for a work repo is released, then the Judge looks at up to ten
 * quarantined signals (oldest first), one `factory-screen` call each, and the answer is checked against what it was shown
 * before the signal is promoted, joined to an open Issue or dismissed with a reason: the first look decides, a `leave`
 * included. The list is read and committed first, the call is made outside any transaction, and promote, join and dismiss
 * open their own and look at the state again, so a replayed pass cannot act twice (the call's key is
 * `screen:<signal>:<attempt>`). A failed call leaves the signal held and records the attempt with a backoff of at most six
 * hours; it is tried again with no end, and the pass itself still ends ok.
 */
export async function screenPass(deps: ScreenDeps): Out<ScreenPass> {
  const pass: ScreenPass = {
    looked: 0,
    promoted: 0,
    dismissed: 0,
    told: 0,
    joined: 0,
    notHeld: 0,
    failed: 0,
    actFailed: 0,
    problems: [],
  }
  await releaseWorkRepoFindings(deps, pass)
  const due = await deps.uow.run(async ({ intake }) => ok(await intake.screenable(deps.clock.now(), SCREEN_BATCH)))
  if (!due.ok) return due
  if (due.value.length === 0) return ok(pass)
  const names = await deps.projects.names()
  if (!names.ok) return names
  for (const row of due.value) {
    pass.looked++
    await screenOne(deps, row, names.value, pass)
  }
  return ok(pass)
}

export function screenSummary(pass: ScreenPass): string {
  if (pass.looked === 0 && pass.promoted === 0 && pass.problems.length === 0) return 'no quarantined signal to screen'
  if (pass.looked === 0) {
    const problems = pass.problems.length
      ? `; ${pass.problems.length} problem(s): ${pass.problems.slice(0, 3).join(' | ')}`
      : ''
    return `released ${pass.promoted} lead finding(s) quarantined for a work repo${problems}`
  }
  const done = `looked at ${pass.looked} held; promoted ${pass.promoted}, joined ${pass.joined}, dismissed ${pass.dismissed}, told ${pass.told}, owner first ${pass.notHeld}`
  if (pass.failed === pass.looked) {
    const what = pass.actFailed === pass.failed ? 'acting failed' : 'screen workflow unavailable'
    return `${what}: ${pass.failed} call(s) failed${pass.problems[0] ? ` (${pass.problems[0]})` : ''}`
  }
  const problems = pass.problems.length
    ? `; ${pass.problems.length} problem(s): ${pass.problems.slice(0, 3).join(' | ')}`
    : ''
  return `${done}${pass.failed ? `, failed ${pass.failed}` : ''}${problems}`
}

/** The screen loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const SCREEN_LOOP = declareLoop({
  name: 'screen',
  leastMs: 10 * 60_000,
})

/** The Judge looks at quarantined signals: file, join to an open Issue or dismiss with a reason. Interval only: a newly quarantined signal waits for the next pass. */
export const screenLoop = (wiring: LoopWiring, deps: ScreenDeps): LoopSpec =>
  passLoop(wiring, {
    loop: SCREEN_LOOP,
    pass: () => screenPass(deps),
    problems: (pass) => pass.problems,
    summary: screenSummary,
  })
