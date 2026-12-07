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
import { BUDGET, foldTeam, pausedBy, shiftRunning, type TeamEvent, type TeamFold } from '../domains/team/record.ts'
import { localDay } from '../kernel/clock.ts'
import { MEMBER_NAMES, type MemberName } from '../kernel/events.ts'

const DAY_MS = 86_400_000
const IDLE_WINDOW_MS = 7 * DAY_MS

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
      if (!state?.fragments || state.tag !== latest.parts.libraries[library]?.tag) break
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
      (sum, waivers) => sum + Math.max(0, waivers.total - waivers.withUpstream),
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
  /** the drift job's newest run and the libraries of the stored ones, newest first; null before its first run */
  drift: {
    latest: DriftRecord
    history: readonly { at: Date; libraries: Record<string, { tag: string | null; fragments: number }> }[]
  } | null
  cap: number | null
  /** what each member spent; null when the usage record cannot be read */
  spend: Record<MemberName, Spend> | null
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
  const from = now.getTime() - IDLE_WINDOW_MS
  const closed = events.flatMap((event) =>
    event.member === member && event.kind === 'shift_logged' && event.at.getTime() >= from
      ? [event.payload.endState]
      : [],
  )
  const nothing = closed.filter((endState) => endState === 'nothing').length
  const share = closed.length === 0 ? null : nothing / closed.length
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
    shiftsToday: fold.days[localDay(now)]?.[member]?.started ?? 0,
    wakesToday: fold.wakesToday[member] ?? { queued: 0, folded: 0, capped: 0 },
    idle: { shifts: closed.length, nothing, share, tooLoose: share !== null && share > TEAM_IDLE_SHARE_MAX },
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

/** Every member as the record and the log show it. Pure over its facts, so a seeded week answers it. */
/** Every member as the record and the log show it. Pure over its facts, so a seeded week answers it. */
export function teamOf(facts: TeamFacts): TeamModel {
  const fold = foldTeam(facts.events, facts.now)
  const figures: Record<MemberName, TeamFigure | null> = {
    'queue-manager': facts.staleWaits && { kind: 'stale_waits', ...facts.staleWaits },
    [MAINTAINER]: facts.drift && basaltFigure(facts.drift.latest, facts.drift.history, facts.now),
  }
  return {
    at: facts.now.toISOString(),
    cap: facts.cap,
    members: MEMBER_NAMES.map((member) => memberView(facts, fold, member, figures[member])),
  }
}
