import {
  TEAM_IDLE_SHARE_MAX,
  type TeamFigure,
  type TeamMemberState,
  type TeamMemberView,
  type TeamModel,
} from '@software-factory/contract'
import { type DriftRecord, MAINTAINER } from '../domains/basalt/drift.ts'
import { actsOf, type FieldWrite } from '../domains/team/acts.ts'
import type { Spend } from '../domains/team/budget.ts'
import {
  BUDGET,
  foldTeam,
  idleShifts,
  pausedBy,
  shiftRunning,
  shiftStarts,
  type TeamEvent,
  type TeamFold,
} from '../domains/team/record.ts'
import { capHitAt } from '../domains/team/wakes.ts'
import { MEMBER_NAMES, type MemberName } from '../kernel/events.ts'

const DAY_MS = 86_400_000

/** An Issue id as the factory numbers them: anything else in a line's list is the writer's words (`idOf` takes any `issue_<word>`). */
const NUMBERED_ISSUE = /^issue_[1-9][0-9]*$/

/**
 * The Basalt Maintainer's figure from the drift job's stored runs, newest first. A run is stored only when something
 * moved, so a change has waited since the oldest run of the unbroken newest ones that saw one waiting.
 */
export function basaltFigure(
  latest: DriftRecord,
  history: NonNullable<TeamFacts['drift']>['history'],
  now: Date,
): TeamFigure {
  const lagDays = (library: string): number => {
    let since: Date | null = null
    for (const run of history) {
      const state = run.libraries[library]
      // another tag: a release lies between, so what waited there is out
      // a run stored before `fragments` counted since the tag holds the whole tree's count: the walk ends there
      if (!state?.fragments || !state.countsSinceTag || state.tag !== latest.parts.libraries[library]?.tag) break
      since = run.at
    }
    return since ? Math.floor((now.getTime() - since.getTime()) / DAY_MS) : 0
  }
  return {
    kind: 'basalt_drift',
    at: latest.at.toISOString(),
    libraries: Object.entries(latest.parts.libraries)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([library, state]) => ({
        library,
        npm: latest.parts.npm[library] ?? null,
        tag: state.tag,
        commitsPast: state.commitsPast,
        fragments: state.fragments,
        lagDays: lagDays(library),
      })),
    waiversWithoutUpstream: Object.values(latest.parts.waivers).reduce(
      (sum, waivers) => sum + Math.max(0, waivers.total - waivers.withUpstream - (waivers.noGap ?? 0)),
      0,
    ),
  }
}

export interface TeamFacts {
  now: Date
  /** the whole record */
  events: readonly TeamEvent[]
  /** every write of an act's field in the last 24 hours */
  writes: readonly FieldWrite[]
  staleWaits: { count: number; queueRead: boolean } | null
  /** step minutes waited on the mini in the last 24 hours and the 24 before, the Apple slot apart */
  stepWaits: {
    minutes: number | null
    before: number | null
    /** the Throughput Manager's figure; null: unread */
    landing?: Extract<TeamFigure, { kind: 'step_waits' }>['landing']
  } | null
  /** the drift job's newest run and the libraries of the stored ones, newest first; null before its first run */
  drift: {
    latest: DriftRecord
    history: readonly {
      at: Date
      libraries: Record<string, { tag: string | null; fragments: number; countsSinceTag?: boolean }>
    }[]
  } | null
  cap: number | null
  /** what each member spent; null when the usage record cannot be read */
  spend: Record<MemberName, Spend> | null
  /** the members `FACTORY_TEAM` names */
  running?: readonly string[]
  /** the read token: a member's words may name a work repo, so none is shown */
  redact: boolean
}

function stateOf(events: readonly TeamEvent[], member: string, pausedAs: string | null): TeamMemberState | null {
  if (pausedAs !== null) return pausedAs === BUDGET ? 'parked' : 'paused'
  const own = events.filter((event) => event.member === member)
  if (shiftRunning(own)) return 'in_shift'
  return own.some((event) => event.kind === 'shift_logged') ? 'warm' : null
}

const cents = (dollars: number): number => Math.round(dollars * 100) / 100

const listDollars = (spend: Spend | undefined): TeamMemberView['listDollars'] =>
  spend ? { today: cents(spend.today), week: cents(spend.week) } : { today: null, week: null }

function memberView(facts: TeamFacts, fold: TeamFold, member: MemberName, figure: TeamFigure | null): TeamMemberView {
  const { now, events, redact } = facts
  const words = (text: string): string | null => (redact ? null : text)
  const stop = pausedBy(fold.pause, member)
  const line = fold.lastLines[member]
  const { shifts, nothing } = idleShifts(events, member, now)
  const share = shifts === 0 ? null : nothing / shifts
  return {
    member,
    state: stateOf(events, member, stop?.by ?? null),
    pause: stop && { by: stop.by, at: stop.at.toISOString(), reason: words(stop.reason) },
    lastLine: line
      ? {
          at: line.at.toISOString(),
          shift: words(line.shift),
          endState: line.endState,
          line: words(line.line),
          issues: redact ? line.issues.filter((issue) => NUMBERED_ISSUE.test(issue)) : line.issues,
        }
      : null,
    shiftsToday: shiftStarts(events, member, now).length,
    capHitAt: facts.cap === null ? null : (capHitAt(events, member, now, facts.cap)?.toISOString() ?? null),
    wakesToday: fold.wakesToday[member] ?? { queued: 0, folded: 0, capped: 0 },
    idle: { shifts, nothing, share, tooLoose: share !== null && share > TEAM_IDLE_SHARE_MAX },
    referrals: fold.openReferrals
      .filter((referral) => referral.to === member)
      .map((referral) => ({
        referral: referral.key,
        from: referral.from,
        about: words(referral.about),
        ask: words(referral.ask),
        at: referral.at.toISOString(),
        by: referral.by.toISOString(),
        overdue: referral.overdue,
      })),
    acts: actsOf(facts.writes, member, now),
    figure,
    listDollars: listDollars(facts.spend?.[member]),
  }
}

/** Listed only once `FACTORY_TEAM` names them or the record has a line of theirs: a member not switched on yet shows nowhere. */
const LISTED_ONCE_ON: ReadonlySet<MemberName> = new Set(['throughput-manager'])

/** Every member as the record and the log show it. Pure over its facts, so a seeded week answers it. */
export function teamOf(facts: TeamFacts): TeamModel {
  const fold = foldTeam(facts.events, facts.now)
  const figures: Record<MemberName, TeamFigure | null> = {
    'queue-manager': facts.staleWaits && { kind: 'stale_waits', ...facts.staleWaits },
    [MAINTAINER]: facts.drift && basaltFigure(facts.drift.latest, facts.drift.history, facts.now),
    'throughput-manager': facts.stepWaits && { kind: 'step_waits', ...facts.stepWaits },
  }
  const listed = MEMBER_NAMES.filter(
    (member) =>
      !LISTED_ONCE_ON.has(member) ||
      (facts.running?.includes(member) ?? false) ||
      facts.events.some((event) => event.member === member),
  )
  return {
    at: facts.now.toISOString(),
    cap: facts.cap,
    members: listed.map((member) => memberView(facts, fold, member, figures[member])),
  }
}
