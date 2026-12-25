import {
  atDesk,
  dueDoneWhen,
  DESK_CHECKS,
  DESK_RESCREENS,
  deskDue,
  hasUnpushed,
  isReturn,
  PUSH_PENDING,
  PUSH_UNREACHABLE,
  pushQueue,
  screenBack,
  screenWaitOf,
  waitingForScreen,
} from '../../domains/errands/desk.ts'
import type { ErrandId } from '../../domains/errands/errand.ts'
import type { CheckRun } from '../../domains/errands/request.ts'
import { isReachabilityProbe, probeOf } from '../../domains/errands/request.ts'
import { exitedNote } from '../../kernel/run.ts'
import { MAX_RUN_TRIES } from '../../domains/errands/need.ts'
import type { DeskStore, ErrandRecord, PushPort, SyncPort } from '../../domains/errands/ports.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { activeAway } from '../checkpoints-away.ts'
import { restingIds } from '../matters-later.ts'
import {
  closeLeftErrand,
  rescreenErrand,
  resolveErrand,
  retireErrand,
  turnBackRan,
  turnBackRunItself,
} from '../checkpoints-errands.ts'
import { tellCheckBroken } from '../checkpoints.ts'
import { runCheck } from './errands.ts'
import type { CheckpointLoopDeps } from '../checkpoints-loop.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { syncPlaceErrands, syncSummary } from '../checkpoints-sync.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

/** the composition asks it before it starts a pass, and imports no domain code */
export { hasUnpushed }

export interface DeskDeps {
  checkpoints: CheckpointLoopDeps
  desk: UnitOfWork<{ desk: DeskStore }>
  push: PushPort
  /** the owner asked for it (the Needs you button): the pass runs now, as if he had just come back */
  force?: boolean
}

export interface DeskPass {
  /** false: the pass was not due */
  ran: boolean
  /** open Errands the pass looked at */
  looked: number
  /** closed because their Issue no longer waits for them */
  left: number
  /** closed because their check, once exit 0, exited 1..125 */
  resolved: number
  /** turned back by the second screen */
  turnedAway: number
  /** ended because their command failed twice */
  retired: number
  /** turned back because their command ran (exit 0) and their check still says the step is needed: never pushed again */
  ranBack: number
  /** he was back for this pass: every pending MacBook command was pushed, not one */
  returned: boolean
  /** the Errands whose command was pushed to the MacBook, in the order they were */
  pushed: string[]
  problems: string[]
}

type Out<T> = Promise<Result<T, PortError>>

/**
 * The desk pass: one pass over every open Errand, an Issue's and a request, when the owner is back at the desk (a Console
 * read after two hours or more away, the MacBook answering after it was unreachable, or his button) and in any case every
 * 6 hours; an Errand with a MacBook command that reached him and was never pushed makes one due too, so its dialog
 * is on his MacBook when it is raised. A return starts the pass at once (`app/visit.ts`); the loop's tick only asks whether one is due. In order, so
 * each step works on what the last left:
 *
 * 1. every `check` runs (outside any transaction): exit 1..125 of a check that has exited 0 before closes the Errand and tells
 *    its lead it is no longer needed;
 * 2. the rest are screened again: an Errand an agent can do now, or that asks the owner to approve a pull request, is turned
 *    away exactly as the first screen does it;
 * 3. the MacBook commands are pushed through `ask-human.sh push`, each a dialog he answers, which closes the Errand on its
 *    own. Back, every pending one, oldest first, the next after the last was answered or timed out (the push waits for the
 *    click); away, the one not pushed lately, so the dialogs do not pile up. A push the MacBook did not answer ends the
 *    run: the rest would find it down too, and the next sign of it answering is his return.
 *
 * A tick that is not due runs the `doneWhen` of the Errands on his list while he is at the desk (`dueDoneWhen`), so a step
 * that is done leaves the list within one tick.
 *
 * Before the checks, an Errand whose Issue no longer waits for it is closed with that reason.
 *
 * Before any of it, a MacBook known to be down is probed; the probe answering counts as his return. Else, while a command
 * waits for the screen (its push stayed pending and the MacBook was not in use), or a matter rests until the MacBook is in
 * use (`matter later --sign macbook`), the MacBook is asked whether it is in use, and the screen coming back counts as his
 * return too and ends that rest. One of the two calls a tick, outside any transaction. A resting matter's command is
 * neither pushed nor makes a pass due.
 */
export async function deskPass(deps: DeskDeps): Out<DeskPass> {
  const { checkpoints } = deps
  const now = checkpoints.clock.now()
  const pass: DeskPass = {
    ran: false,
    looked: 0,
    left: 0,
    resolved: 0,
    turnedAway: 0,
    retired: 0,
    ranBack: 0,
    returned: false,
    pushed: [],
    problems: [],
  }
  const down = await deps.desk.run(async ({ desk }) => ok((await desk.macbookUp()) === false))
  if (!down.ok) return down
  let macbookDown = down.value
  if (macbookDown && (await deps.push.probe())) {
    await deps.desk.run(async ({ desk }) => ok(await desk.setMacbook(true, now)))
    macbookDown = false
  }
  const read = await checkpoints.uow.run(async ({ errands }) => ok(await errands.openErrands(500)))
  if (!read.ok) return read
  // the probe above was this tick's call to a MacBook known to be down
  if (!down.value) {
    const seen = await lookAtScreen(deps, read.value, now)
    if (!seen.ok) return seen
  }
  const state = await deps.desk.run(async ({ desk }) =>
    ok({ lastPassAt: await desk.lastPassAt(), returnedAt: await desk.returnedAt() }),
  )
  if (!state.ok) return state
  const force = deps.force === true
  // while his away record is active no dialog is pushed: nobody is at the MacBook, and a dialog that waits there is answered
  // late or never. The Errands stay open, listed by `awayParked`; a signed one runs by itself (`runSignedErrands`). His button
  // is the exception: he is at the desk.
  const away = force ? null : await activeAway(checkpoints)
  const resting = await checkpoints.uow.run(async ({ errands, later }) => ok(await restingIds({ errands, later }, now)))
  if (!resting.ok) return resting
  const awake = (errand: ErrandRecord): boolean => !resting.value.has(errand.id)
  // a command Errand never pushed goes at once; not to a MacBook known to be down, which the probe above asks again each tick,
  // and with nothing pushed while he is away it would make every tick a full pass
  const fresh = !macbookDown && away === null && hasUnpushed(read.value.filter(awake), now)
  // the errands loop's own check step, with an Issue's Errand closed through its wait
  const checked = { kept: 0, checkedOut: 0, unrunnable: 0, problems: pass.problems }
  // the checks this pass saw say "still needed" (exit 0), with what they printed
  const stillNeeded = new Map<string, CheckRun>()
  const checkDeps = {
    stillNeeded: (errand: ErrandRecord, run: CheckRun) => void stillNeeded.set(errand.id, run),
    uow: checkpoints.uow,
    clock: checkpoints.clock,
    checks: checkpoints.checks,
    resolve: async (errand: { id: ErrandId }, why: string) => {
      const closed = await resolveErrand(checkpoints, errand.id, why)
      if (!closed.ok) pass.problems.push(`${errand.id}: ${JSON.stringify(closed.error)}`.slice(0, 300))
      return closed.ok && closed.value
    },
    broken: async (errand: ErrandRecord, line: string) => {
      const told = await tellCheckBroken(checkpoints, errand, line)
      if (!told.ok) pass.problems.push(`${errand.id}: ${JSON.stringify(told.error)}`.slice(0, 300))
    },
  }
  if (!deskDue({ now, ...state.value, force, fresh })) {
    // not due: while he is at the desk, what says it is done leaves his list at the next tick, not the next pass
    if (away !== null) return ok(pass)
    const seenAt = await deps.desk.run(async ({ desk }) => ok(await desk.seenAt()))
    if (!seenAt.ok) return seenAt
    if (!atDesk(seenAt.value, now)) return ok(pass)
    for (const errand of dueDoneWhen(read.value)) await runCheck(checkDeps, errand, checked)
    pass.resolved = checked.checkedOut
    return ok(pass)
  }
  await deps.desk.run(async ({ desk }) => ok(await desk.recordPass(now)))
  pass.ran = true
  pass.returned = isReturn({ ...state.value, force })

  pass.looked = read.value.length
  let checks = 0
  let rescreens = 0
  const rest = []
  for (const errand of read.value) {
    // its Issue went on without it: nothing to check, screen or push. A command that is running is left to finish.
    if (errand.issueId !== null && errand.runStatus !== 'running') {
      const closed = await closeLeftErrand(checkpoints, errand.id)
      if (!closed.ok) pass.problems.push(`${errand.id}: ${JSON.stringify(closed.error)}`.slice(0, 300))
      else if (closed.value) {
        pass.left++
        continue
      }
    }
    // an approval of what any agent on the mini may run: back to whoever raised it
    if (errand.need === 'approval') {
      const back = await turnBackRunItself(checkpoints, errand.id)
      if (!back.ok) pass.problems.push(`${errand.id}: ${JSON.stringify(back.error)}`.slice(0, 300))
      else if (back.value) {
        pass.ranBack++
        continue
      }
    }
    if (probeOf(errand) !== null && checks < DESK_CHECKS) {
      checks++
      const before = checked.checkedOut
      await runCheck(checkDeps, errand, checked)
      if (checked.checkedOut > before) {
        pass.resolved++
        continue
      }
    }
    rest.push(errand)
  }

  const stillOpen = []
  for (const errand of rest) {
    // its command came back unsuccessful twice: it is not offered again, and whoever raised it is told to correct it
    // its command ran and exited 0, and the check this pass just ran still says the step is needed: it is not pushed again,
    // and whoever raised it is told once with what the check printed
    const seen = stillNeeded.get(errand.id)
    // a wake probe that does not answer yet after its command ran is a host still coming up, not a command that did nothing
    if (errand.runStatus === 'done' && seen && !isReachabilityProbe(probeOf(errand) ?? '')) {
      const back = await turnBackRan(checkpoints, errand.id, exitedNote(seen.exit, seen.output))
      if (!back.ok) pass.problems.push(`${errand.id}: ${JSON.stringify(back.error)}`.slice(0, 300))
      else if (back.value) {
        pass.ranBack++
        continue
      }
    }
    if (
      errand.runAttempts >= MAX_RUN_TRIES &&
      errand.runStatus !== null &&
      errand.runStatus !== 'running' &&
      errand.runStatus !== 'done'
    ) {
      const retired = await retireErrand(checkpoints, errand.id)
      if (!retired.ok) pass.problems.push(`${errand.id}: ${JSON.stringify(retired.error)}`.slice(0, 300))
      else if (retired.value) {
        pass.retired++
        continue
      }
    }
    if (errand.reachedOwnerAt !== null && rescreens < DESK_RESCREENS) {
      rescreens++
      const screened = await rescreenErrand(checkpoints, errand.id)
      if (!screened.ok) pass.problems.push(`${errand.id}: ${JSON.stringify(screened.error)}`.slice(0, 300))
      else if (screened.value === 'turned_away') {
        pass.turnedAway++
        continue
      }
    }
    stillOpen.push(errand)
  }

  const queue =
    away === null
      ? pushQueue(stillOpen.filter(awake), checkpoints.clock.now(), pass.returned, { includePlace: force })
      : []
  for (const next of queue) {
    await checkpoints.uow.run(async ({ errands }) => ok(await errands.recordPush(next.id, checkpoints.clock.now())))
    const pushed = await deps.push.push(next.id)
    if (!pushed.ok) {
      pass.problems.push(`${next.id}: push: ${pushed.error.detail}`.slice(0, 300))
      break
    }
    const up = pushed.value.exit !== PUSH_UNREACHABLE
    await deps.desk.run(async ({ desk }) => ok(await desk.setMacbook(up, null)))
    if (!up) {
      pass.problems.push(
        `${next.id}: the MacBook did not answer (exit ${PUSH_UNREACHABLE}); the push waits for its return`,
      )
      break
    }
    pass.pushed.push(next.id)
    // the wait ends here, not before: a queue that broke off keeps it, so the next look pushes what never arrived
    const wait = pushed.value.exit === PUSH_PENDING ? screenWaitOf(await deps.push.inUse()) : null
    await checkpoints.uow.run(async ({ errands }) => ok(await errands.recordScreenWait(next.id, wait)))
  }
  return ok(pass)
}

/**
 * Asks the MacBook about its screen while a command waits for it. Back: the return is recorded, so this tick's pass is due
 * and pushes every pending command; each wait stays until its own push has arrived. Not back: an idle MacBook that is locked
 * now is remembered, so its unlock counts.
 */
async function lookAtScreen(deps: DeskDeps, open: readonly ErrandRecord[], now: Date): Out<null> {
  const rest = await deps.checkpoints.uow.run(async ({ errands, later }) =>
    ok({
      signed: (await later.open(now)).some((row) => row.sign === 'macbook'),
      ids: await restingIds({ errands, later }, now),
    }),
  )
  if (!rest.ok) return rest
  const waiting = waitingForScreen(open.filter((errand) => !rest.value.ids.has(errand.id)))
  if (waiting.length === 0 && !rest.value.signed) return ok(null)
  const seen = await deps.push.inUse()
  if (seen === null || seen === 'silent') return ok(null)
  if (rest.value.signed && seen === 'active') {
    const ended = await deps.checkpoints.uow.run(async ({ later }) => ok(await later.endSign('macbook', now)))
    if (!ended.ok) return ended
  }
  if (waiting.some((errand) => screenBack(errand.screenWait, seen))) {
    return deps.desk.run(async ({ desk }) => {
      await desk.setMacbook(true, now)
      return ok(null)
    })
  }
  if (seen !== 'locked') return ok(null)
  return deps.checkpoints.uow.run(async ({ errands }) => {
    for (const errand of waiting) if (errand.screenWait !== seen) await errands.recordScreenWait(errand.id, seen)
    return ok(null)
  })
}

const deskSummary = (pass: DeskPass): string =>
  pass.ran
    ? `${pass.looked} open Errands: ${pass.left} closed because their Issue went on, ${pass.resolved} closed by their check, ${pass.turnedAway} turned back by the second screen, ${pass.retired} ended after a command failed twice, ${pass.ranBack} turned back after their command ran and the check still said needed, ${pass.pushed.length > 0 ? `${pass.pushed.length} pushed${pass.returned ? ' (he was back)' : ''}` : 'none pushed'}${
        pass.problems.length ? `: ${pass.problems.slice(0, 3).join(' | ')}` : ''
      }`
    : pass.resolved > 0
      ? `not due: ${pass.resolved} closed by their --done-when`
      : 'not due'

/** The desk loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const DESK_LOOP = declareLoop({
  name: 'desk',
  fixedMs: 15 * 60_000,
  askedIn: ['app/checkpoints-errands.ts'],
})

/**
 * The desk pass over the open Errands, when the owner is back after two hours or more (his Console read starts it at once;
 * so does the MacBook answering after it was down, or his button) and every six hours: checks, a second screen, and the
 * MacBook commands pushed, every pending one when he is back, one per pass while he is away, and a command that reached him
 * and was never pushed makes one due (the checkpoints loop starts it). The loop asks every 15 minutes whether one is due.
 * `force()` is the owner's button: the next pass runs as if he had just come back.
 */
export function deskLoop(
  wiring: LoopWiring,
  deps: Omit<DeskDeps, 'force'> & { sync: SyncPort },
): { spec: LoopSpec; force(): void } {
  let forced = false
  const spec = passLoop(wiring, {
    loop: DESK_LOOP,
    pass: async () => {
      const force = forced
      forced = false
      // a `place` Errand that is exactly the dotfiles sync is run through the MacBook's verb on every tick, not only when the pass is due
      const synced = await syncPlaceErrands(deps.checkpoints, deps.sync)
      if (synced.ok) wiring.said('desk sync', synced.value.problems)
      const pass = await deskPass({ checkpoints: deps.checkpoints, desk: deps.desk, push: deps.push, force })
      return pass.ok ? ok({ pass: pass.value, sync: synced.ok ? syncSummary(synced.value) : '' }) : pass
    },
    problems: ({ pass }) => pass.problems,
    summary: ({ pass, sync }) => (sync === '' ? deskSummary(pass) : `${deskSummary(pass)}; ${sync}`),
  })
  return {
    spec,
    force: () => {
      forced = true
    },
  }
}
