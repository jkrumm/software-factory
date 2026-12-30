import type { Clock } from '../kernel/clock.ts'
import type { IdSource } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import type { TeamStore } from '../domains/team/ports.ts'
import {
  type EndState,
  openReferrals,
  type Pause,
  pausedBy,
  type PauseState,
  pauseState,
  PLANNING,
} from '../domains/team/record.ts'
import { runningShift } from '../domains/team/wakes.ts'
import { memberTranscript } from '../domains/team/keep.ts'
import { queueWake } from './team-wakes.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface TeamDeps {
  uow: UnitOfWork<{ team: TeamStore }>
  clock: Clock
  ids: IdSource
  /** `config/team.json`: shifts a member may begin in a host-local day */
  wakesPerDay: number
  /** the wake queue's budget check (`team-wakes.ts`): run before a referral wakes its receiver, outside the transaction */
  checkBudget?: (member: string) => Promise<unknown>
  /** the context size a transcript's last model call held; null when it does not read */
  contextTokens?: (transcript: string) => Promise<number | null>
  /** the chat holding the plan a referral to planning is about (`read/plan-holder.ts`), read outside the transaction */
  planHolder?: (about: string) => Promise<Result<PlanHolder | null, PortError>>
  log?: (message: string) => void
}

/** What the record refuses; the route turns each into its status. */
export type TeamError =
  | { kind: 'invalid'; detail: string }
  | { kind: 'unknown_referral'; referral: string }
  /** the referral is another member's to answer */
  | { kind: 'not_receiver'; referral: string; receiver: string }
  /** the receiver answered it the other way already */
  | { kind: 'answered'; referral: string; answer: 'taken' | 'declined' }

type PlanHolder = { chat: number; plan: string }

/** What a stored (or already open) referral answers. */
interface Referred {
  referral: string
  from: string
  to: string
  by: string
  woke: string | null
  wakesAt?: string
  holder?: PlanHolder
}

/** The reason a referral wakes its receiver; the referral's own key is the wake key (`wakes.ts`). */
const REFERRAL_WAKE = 'referral'

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
/** An instant with its offset. */
export const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/** A referral's by-date: a date is the end of that day UTC, an instant needs its offset; null when it is neither. */
function parseBy(text: string): Date | null {
  const instant = DATE_ONLY.test(text) ? `${text}T23:59:59.999Z` : WITH_OFFSET.test(text) ? text : null
  if (instant === null) return null
  const at = new Date(instant)
  return Number.isNaN(at.getTime()) ? null : at
}

/** The team record's use cases: each one a transaction over the one event table. */
export function teamUses(deps: TeamDeps) {
  const { uow, clock, ids, wakesPerDay } = deps
  const run = <T>(work: (team: TeamStore) => Promise<Result<T, TeamError>>) =>
    uow.run<T, TeamError>(({ team }) => work(team))

  /** Read before the closing line's transaction opens: a port is never called inside one. */
  const contextOf = async (member: string): Promise<number | null> => {
    if (!deps.contextTokens) return null
    const path = await uow.run(async ({ team }) => ok(memberTranscript(await team.events(), member)))
    return path.ok && path.value ? deps.contextTokens(path.value) : null
  }

  /** An unreadable one leaves the answer without a holder: the referral is stored all the same. */
  const holderOf = async (about: string) => {
    const read = await deps.planHolder?.(about)
    if (!read) return {}
    if (!read.ok) {
      deps.log?.(`the chat holding the plan of a referral did not read: ${read.error.detail}`)
      return {}
    }
    return read.value ? { holder: read.value } : {}
  }

  return {
    /**
     * A shift's closing line. The same shift logged twice is one line (the first stays). A line that names no shift closes
     * the member's running one (the shift the server sent it), else it stands alone.
     */
    log: async (input: {
      member: string
      shift: string | undefined
      endState: EndState
      line: string
      issues: string[]
      byServer?: boolean
    }) => {
      const contextTokens = input.endState === 'failed' ? null : await contextOf(input.member)
      return run(async (team) => {
        // a member reads the number off the line or the packet's file name and may write `shift-3`: that is shift `3`
        const named = input.shift?.replace(/^shift[- ]?(?=\d+$)/i, '')
        const shift = named ?? runningShift(await team.events(), input.member)?.shift ?? ids.next('shift')
        const stored = await team.append({
          key: key('shift', input.member, shift, 'logged'),
          member: input.member,
          at: clock.now(),
          kind: 'shift_logged',
          payload: {
            shift,
            endState: input.endState,
            line: input.line,
            issues: input.issues,
            ...(contextTokens === null ? {} : { contextTokens }),
            ...(input.byServer ? { byServer: true } : {}),
          },
        })
        return ok({ member: input.member, shift, endState: input.endState, replayed: !stored })
      })
    },

    /**
     * A referral to one member or to planning. To a member it queues a wake of the receiver and no one else's, unless the
     * receiver is paused; a parked one keeps the wake until its park ends. To planning it wakes nobody, names the chat
     * that holds the plan, and an open one about the same subject is answered again rather than doubled: a stateless shift
     * sees the same dry queue every time.
     */
    refer: async (input: {
      from: string
      to: string
      about: string
      ask: string
      by: string
      evidence: string | undefined
    }) => {
      const toPlanning = input.to === PLANNING
      if (!toPlanning) await deps.checkBudget?.(input.to)
      const holder = toPlanning ? await holderOf(input.about) : {}
      return run<Referred>(async (team) => {
        const now = clock.now()
        const by = parseBy(input.by)
        if (!by)
          return err({
            kind: 'invalid',
            detail: `by is ${input.by}: give a date (2026-12-08) or an instant with its offset`,
          })
        if (by.getTime() <= now.getTime()) {
          return err({
            kind: 'invalid',
            detail: `by is ${input.by}, which is not ahead: a referral's date is checkable`,
          })
        }
        if (toPlanning) {
          const open = openReferrals(await team.events(), now, PLANNING).find((r) => r.about === input.about)
          if (open) {
            const { key: referral, from, to } = open
            return ok({ referral, from, to, by: open.by.toISOString(), woke: null, ...holder })
          }
        }
        const referral = key('referral', ids.next('referral'))
        await team.append({
          key: referral,
          member: input.from,
          at: now,
          kind: 'referred',
          payload: {
            to: input.to,
            about: input.about,
            ask: input.ask,
            by: by.toISOString(),
            ...(input.evidence ? { evidence: input.evidence } : {}),
          },
        })
        const wake = toPlanning
          ? 'refused'
          : await queueWake(team, {
              member: input.to,
              wake: referral,
              reason: REFERRAL_WAKE,
              now,
              cap: wakesPerDay,
              ownerTyping: false,
              keptWhileParked: true,
            })
        const woke = wake === 'refused' ? null : input.to
        // only a budget park has an end; a pause someone set hides it (`pauseState`)
        const until = woke === null ? undefined : pausedBy(pauseState(await team.events(), now), woke)?.until
        const wakesAt = until ? { wakesAt: until.toISOString() } : {}
        return ok({ referral, from: input.from, to: input.to, by: by.toISOString(), woke, ...wakesAt, ...holder })
      })
    },

    /** The receiver answers a referral; the same answer twice is one, the other answer is refused. */
    answer: (
      input:
        | { referral: string; member: string; answer: 'taken'; reason?: undefined }
        | {
            referral: string
            member: string
            answer: 'declined'
            reason: string
          },
    ) =>
      run(async (team) => {
        const events = await team.events()
        const referred = events.find((event) => event.kind === 'referred' && event.key === input.referral)
        if (referred?.kind !== 'referred') return err({ kind: 'unknown_referral', referral: input.referral })
        if (referred.payload.to !== input.member) {
          return err({ kind: 'not_receiver', referral: input.referral, receiver: referred.payload.to })
        }
        const earlier = events.find(
          (event) =>
            (event.kind === 'taken' || event.kind === 'declined') &&
            event.payload.referral === input.referral &&
            event.member === input.member,
        )
        if (earlier && earlier.kind !== input.answer && (earlier.kind === 'taken' || earlier.kind === 'declined')) {
          return err({ kind: 'answered', referral: input.referral, answer: earlier.kind })
        }
        const referral = referred.key
        const common = { key: key(input.answer, input.referral), member: input.member, at: clock.now() }
        const stored = await team.append(
          input.answer === 'taken'
            ? { ...common, kind: 'taken', payload: { referral } }
            : { ...common, kind: 'declined', payload: { referral, reason: input.reason } },
        )
        return ok({ referral: input.referral, member: input.member, answer: input.answer, replayed: !stored })
      }),

    /** Free words; the write wakes no one (the team loop finds the owner's, `app/loops/team.ts`). */
    note: (input: { member: string; text: string }) =>
      run(async (team) => {
        await team.append({
          key: key('note', ids.next('note')),
          member: input.member,
          at: clock.now(),
          kind: 'noted',
          payload: { text: input.text },
        })
        return ok({ member: input.member, noted: true as const })
      }),

    /** Stops a member or the whole team (`ALL`); the setter and the reason are in the event. */
    pause: (input: { member: string; target: string; reason: string; by: string }) =>
      run(async (team) => {
        await team.append({
          key: key('pause', ids.next('pause')),
          member: input.member,
          at: clock.now(),
          kind: 'paused',
          payload: { target: input.target, reason: input.reason, by: input.by },
        })
        return ok(pauseState(await team.events(), clock.now()))
      }),

    /** Lifts a member's stop, or every stop (`ALL`). */
    resume: (input: { member: string; target: string; by: string }) =>
      run(async (team) => {
        await team.append({
          key: key('resume', ids.next('resume')),
          member: input.member,
          at: clock.now(),
          kind: 'resumed',
          payload: { target: input.target, by: input.by },
        })
        return ok(pauseState(await team.events(), clock.now()))
      }),

    /** The stop that applies to a member now (its own, else the whole team's), or null; what `auth` asks on every member request. */
    pausedFor: async (member: string): Promise<Result<(Pause & { all: boolean }) | null, PortError>> => {
      const read = await uow.run<PauseState, never>(async ({ team }) =>
        ok(pauseState(await team.events(), clock.now())),
      )
      if (!read.ok) return read
      const stop = pausedBy(read.value, member)
      return ok(stop && { ...stop, all: read.value.members[member] === undefined })
    },
  }
}

export type TeamUses = ReturnType<typeof teamUses>
