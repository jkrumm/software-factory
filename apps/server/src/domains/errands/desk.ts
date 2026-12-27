import { DESK_EVERY_MS, type ScreenWait } from '../../kernel/run.ts'
import { MAX_RUN_TRIES, needOf, splitsWithoutSecret } from './need.ts'
import type { ErrandRecord } from './ports.ts'
import { ASK_HUMAN_SOURCE } from './request.ts'

/** The owner is back at the desk after this long without a Console read. */
const PRESENCE_GAP_MS = 2 * 3_600_000
/** While he is away, a pushed command is pushed again no sooner than this (it waits in a dialog until then). */
const PUSH_AGAIN_MS = 6 * 3_600_000
/**
 * How long the push of `ask-human.sh ask` can still be open: its dialog (10 minutes) and then its command's run (15
 * minutes). It shows that dialog as soon as the factory holds its request, so a push beside it is a second dialog and a
 * second run.
 */
const ASKER_HOLD_MS = 30 * 60_000
/** Checks, re-screens and pushes one pass makes. */
export const DESK_CHECKS = 30
export const DESK_RESCREENS = 10

/** `ask-human.sh push`'s exit when the MacBook did not answer (ssh failed, or the answer made no sense). */
export const PUSH_UNREACHABLE = 69

/** `ask-human.sh push`'s exit when nothing ran and the request stays pending: its dialog went unanswered. */
export const PUSH_PENDING = 75

/** What the MacBook's `in-use` verb prints. */
export const SCREEN_STATES = ['active', 'idle', 'locked'] as const
export type ScreenState = (typeof SCREEN_STATES)[number]

/**
 * What an Errand whose push stayed pending waits for, from what the MacBook says right after: nothing when it is in use
 * (an unanswered dialog is not a matter of the screen, and pushing it again on the next tick would pile dialogs up), and
 * nothing when there is no MacBook to ask. A MacBook that did not say counts as locked.
 */
export const screenWaitOf = (seen: ScreenState | 'silent' | null): ScreenWait | null => {
  if (seen === 'silent') return 'locked'
  return seen === 'active' ? null : seen
}

/** Whether the screen an Errand waits for is back: in use now, or unlocked after it was locked. */
export const screenBack = (wait: ScreenWait, seen: ScreenState): boolean =>
  seen === 'active' || (wait === 'locked' && seen === 'idle')

/** The open Errands with a MacBook command that waits for the screen: while there is one, each tick asks the MacBook. */
export const waitingForScreen = (open: readonly ErrandRecord[]): (ErrandRecord & { screenWait: ScreenWait })[] =>
  open.filter(
    (errand): errand is ErrandRecord & { screenWait: ScreenWait } =>
      errand.screenWait !== null && pushable(errand, true),
  )

/** Whether the owner coming back is a new visit: the first ever, or a read this long after the last one. */
export const cameBack = (seenAt: Date | null, now: Date): boolean =>
  seenAt === null || now.getTime() - seenAt.getTime() >= PRESENCE_GAP_MS

/** `doneWhen` runs of one tick while he is at the desk. */
const DONE_WHEN_PER_TICK = 5

/** He is at the desk: a Console read within the gap that would make the next one a return. */
export const atDesk = (seenAt: Date | null, now: Date): boolean => seenAt !== null && !cameBack(seenAt, now)

/** The Errands whose `doneWhen` a tick runs: those on his list, the longest unchecked first. */
export const dueDoneWhen = (open: readonly ErrandRecord[]): ErrandRecord[] =>
  open
    .filter(
      (errand) =>
        errand.doneWhen !== null &&
        errand.reachedOwnerAt !== null &&
        errand.turnedAwayAt === null &&
        errand.runStatus !== 'running',
    )
    .toSorted((a, b) => (a.checkAt?.getTime() ?? 0) - (b.checkAt?.getTime() ?? 0))
    .slice(0, DONE_WHEN_PER_TICK)

/**
 * The owner is back for this pass: he asked for it (`force`, the Needs you button), or something that marks his return
 * (a Console read after two hours or more, the MacBook answering after it was unreachable) is newer than the last pass.
 */
export function isReturn(input: { lastPassAt: Date | null; returnedAt: Date | null; force?: boolean }): boolean {
  if (input.force) return true
  const { lastPassAt, returnedAt } = input
  return lastPassAt !== null && returnedAt !== null && returnedAt.getTime() > lastPassAt.getTime()
}

/**
 * The desk pass is due when it never ran, when the owner came back since it last ran (the MacBook answering again, or its
 * screen coming back for a command that waits for it, is that too), when he asked for it, and in any
 * case every `DESK_EVERY_MS`: one pass over the open Errands, so a list that grew while he was away is cleaned before he
 * reads it. An Errand with a MacBook command that reached him and was never pushed makes it due as well (`fresh`): the
 * dialog waits on his MacBook until he is there, so it goes when the Errand is raised, not when he next comes back.
 */
export function deskDue(input: {
  now: Date
  lastPassAt: Date | null
  returnedAt: Date | null
  force?: boolean
  /** a MacBook command reached the owner and was never pushed (`hasUnpushed`): its dialog goes now, not at the next due pass */
  fresh?: boolean
}): boolean {
  const { now, lastPassAt } = input
  if (lastPassAt === null || input.fresh === true || isReturn(input)) return true
  return now.getTime() - lastPassAt.getTime() >= DESK_EVERY_MS
}

/**
 * The MacBook commands the pass pushes, in order: an open Errand, Issue's or request, that reached the owner with a command
 * to run on the MacBook and needs him there (`secret`, `hands`). An `approval` never is one (Needs you has its button), and a
 * `place` is pushed only on his own button (`button`) or for an incident (`includePlace`): no secret, no reason to page him. One whose pushed run is still
 * going in a MacBook terminal is left (a second push would run it again), one whose command already ran and exited 0 is
 * never pushed again (the desk pass turns it back to its lead), and one whose command came back unsuccessful
 * `MAX_RUN_TRIES` times is not offered unchanged.
 *
 * He is back: every one (a `place` too when it waits for the screen: his button pushed it), oldest raised first, to be
 * pushed one dialog at a time (the next after the last was answered or timed out). He is away: the one never pushed,
 * oldest first, else the one pushed longest ago, and none within `PUSH_AGAIN_MS` of its last push; a pile of dialogs is
 * what he would come back to.
 *
 * A request whose asker shows the dialog itself (`ask-human`) is left while that dialog or its run can still be open, then
 * offered like any other; one whose run came back by then counts as pushed at that run. His button (`button`) does
 * not wait, an incident does.
 */
export function pushQueue(
  open: readonly ErrandRecord[],
  now: Date,
  returned: boolean,
  options: { includePlace?: boolean; button?: boolean } = {},
): ErrandRecord[] {
  const button = options.button === true
  const place = button || options.includePlace === true
  const pending = open.filter(
    (errand) =>
      pushable(errand, place || (returned && errand.screenWait !== null)) && (button || !askerHolds(errand, now)),
  )
  // a stable sort: among equals the list's order stays
  if (returned) return pending.toSorted((a, b) => a.raisedAt.getTime() - b.raisedAt.getTime())
  const pushedAt = (errand: ErrandRecord): number => lastPush(errand)?.getTime() ?? 0
  const due = pending.filter((errand) => {
    const last = lastPush(errand)
    return last === null || now.getTime() - last.getTime() >= PUSH_AGAIN_MS
  })
  const first = due.toSorted((a, b) => pushedAt(a) - pushedAt(b))[0]
  return first ? [first] : []
}

/** When its command last went to the MacBook: the desk's push, else the run its asker's own push came back with. */
const lastPush = (errand: ErrandRecord): Date | null =>
  errand.pushedAt ?? (errand.source === ASK_HUMAN_SOURCE ? errand.runAt : null)

/** Whether the asker's own push of this request may still be open on the MacBook. */
const askerHolds = (errand: ErrandRecord, now: Date): boolean =>
  errand.source === ASK_HUMAN_SOURCE &&
  errand.pushedAt === null &&
  now.getTime() - errand.raisedAt.getTime() < ASKER_HOLD_MS

/** Whether the pass may push this Errand's command: it reached the owner, is not done, and is a MacBook command that needs him. */
function pushable(errand: ErrandRecord, includePlace: boolean): boolean {
  const need = errand.need ?? needOf(errand)
  const dialog = need === 'secret' || need === 'hands' || (need === 'place' && includePlace)
  // an older row may hold a line for the mini whose other part would run on the MacBook
  const split = errand.command !== null && splitsWithoutSecret(errand.command)
  return (
    !split &&
    errand.doneAt === null &&
    errand.reachedOwnerAt !== null &&
    errand.command !== null &&
    errand.host === 'macbook' &&
    errand.runStatus !== 'running' &&
    errand.runStatus !== 'done' &&
    errand.runAttempts < MAX_RUN_TRIES &&
    dialog
  )
}

/** Why the owner's Run cannot show this Errand's command, in words; null when it can. */
export function pushRefusal(errand: ErrandRecord, now: Date): string | null {
  if (errand.doneAt !== null) return 'it is closed already'
  if (errand.command === null) return 'it has no command to run'
  if (errand.reachedOwnerAt === null) return 'it has not reached you yet: the second screen reads it first'
  if (splitsWithoutSecret(errand.command))
    return 'part of its command would run on the MacBook that belongs on the mini'
  if (errand.need === 'approval') return 'it needs your yes, not the MacBook: Approve runs it on the mini'
  if (errand.host !== 'macbook') return 'its command does not run on the MacBook'
  if (errand.runStatus === 'running') return 'its command is still running in a MacBook terminal'
  if (errand.runStatus === 'done') return 'its command ran already and exited 0'
  if (askerHolds(errand, now)) return 'the request shows its own dialog, which may still be open on the MacBook'
  return null
}

/** An open Errand whose MacBook command was never pushed: raised and screened since the last pass, its dialog is owed now. */
export const hasUnpushed = (open: readonly ErrandRecord[], now: Date, includePlace = false): boolean =>
  open.some((errand) => lastPush(errand) === null && !askerHolds(errand, now) && pushable(errand, includePlace))
