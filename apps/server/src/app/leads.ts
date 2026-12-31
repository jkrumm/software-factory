import type { HookEventAnswer, OpenWhen } from '@software-factory/contract'
import type { Rung } from '../domains/leads/light.ts'
import type {
  ApiErrorPorts,
  LeadStore,
  Claims,
  Checks,
  BasaltUi,
  MergeGuard,
  FixedBefore,
  Repos,
  Roles,
  Seats,
  Terminals,
  Transcripts,
  Windows,
  Worktrees,
  LeadCheckouts,
  LeadLines,
  LeadSaves,
  LeadBranches,
  LiveFiles,
  QuiescePorts,
  LeadProgram,
} from '../domains/leads/ports.ts'
import type { QualityStore } from '../domains/quality/store.ts'
import type { AlertFiled } from './quality-ship.ts'
import type { Issue } from '../domains/work/issue.ts'
import { replay, type AppliedRecord } from '../domains/work/machine.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import { portError, type PortError, type Result } from '../kernel/result.ts'
import type { MemberName } from '../kernel/events.ts'
import type { SpoolLine } from '@software-factory/contract/spool'
import type { IssueWriteError } from './issues.ts'
import { type IdSource, type IssueId, issueId } from '../kernel/ids.ts'
import type { LeadGuard } from './lead-guard.ts'
import type { LeadRevivals } from './lead-revivals.ts'
import type { SessionEvents } from './session-events.ts'
import type { ThreadHooks } from './thread-hooks.ts'
import type { DeferStores } from './planning-chain.ts'
import type { UnitOfWork } from './unit-of-work.ts'
import type { HostSilence } from './leads-silence.ts'

/** The stores the leads' use cases use in one transaction: the Issue's events, the lead's own tables, and (read only) what the Issue shipped. */
export type LeadsUow = UnitOfWork<DeferStores & { leads: LeadStore; quality: QualityStore; intake: AlertFiled }>

/** Everything the leads' use cases need; `main.ts` composes it, the scenarios and tests bring fakes of the ports. */
export interface LeadDeps {
  /** what remote leads leave at their turn ends; unset, nothing is collected */
  saves?: LeadSaves
  /** what a silent lead host's attempts are ended by (`app/leads-silence.ts`); without it none is */
  silence?: HostSilence
  /** where the mini keeps their transcripts (`<data dir>/remote-transcripts`) */
  transcriptMirror?: string
  /** takes a hook line of a team member's session (`team-hooks.ts`); absent: it is dropped */
  memberHook?: (member: MemberName, line: SpoolLine) => Promise<Result<HookEventAnswer, PortError>>
  /** the hooks of a chat's agent (`thread-hooks.ts`); unset, its lines are dropped */
  threadHooks?: ThreadHooks
  uow: LeadsUow
  clock: Clock
  ids: IdSource
  terminals: Terminals
  /** held by a note, a start over a shell and quiescing: one instance for every pass of the process */
  guard: LeadGuard
  /** the limiter of the starts over shells: one instance for every pass of the process */
  revivals: LeadRevivals
  worktrees: Worktrees
  /** the checkouts and twins of leads on a lead host; unset, no lead runs on one */
  checkouts?: LeadCheckouts
  /** the sockets and forwards of leads on a lead host; unset with `checkouts` */
  lines?: LeadLines
  branches: LeadBranches
  repos: Repos
  /** what a finding names as already fixing it, for the brief; unset, the brief says nothing of it */
  fixedBefore?: FixedBefore
  /** the project's check tiers, for the brief */
  checks: Checks
  /** whether the repo has `make merge-guard`, for the brief */
  mergeGuard: MergeGuard
  /** whether a checkout's repo is private, for the brief; undefined is unknown; unset, the brief says nothing of it */
  repoPrivate?: (repo: string) => Promise<boolean | undefined>
  /** whether the repo has basalt-ui installed, for the brief */
  basaltUi: BasaltUi
  /** the live Console's address, for the brief of a lead on this repo's own changes; unset, the brief names none */
  consoleUrl?: string
  roles: Roles
  /** capacity's: the account, the claim, the window (package 3) */
  seats: Seats
  claims: Claims
  windows: Windows
  transcripts: Transcripts
  /** the live files of the leads' hooks; unset, the tick removes none */
  live?: LiveFiles
  /** the stories read from them; unset, none is kept */
  stories?: SessionEvents
  /** a note that waited this long for the lead's turn to end is typed into its working turn */
  forceNoteAfterMs: number
  /** a lead idle this long by its hooks may be typed to on the screen's word, whatever the core's status reads */
  idleScreenMs: number
  /** a terminal lost this soon after the lead started or last spoke is not yet called gone */
  graceMs: number
  /** the API-error path's ports; unset, a turn that ended on an API error is neither found nor answered */
  apiErrors?: ApiErrorPorts
  /** quiescing of waiting leads; unset, no lead is dormant */
  quiesce?: QuiescePorts
  /** the host's process table, read fresh (never cached); null when it cannot be read. Unset, no lead is held at the wall (`holdWalledLeads`), whatever quiescing is set to */
  processTable?: QuiescePorts['processes']
  /** whether triage's `small` starts on the light seat now (the tripwire, `read/kpis-seats.ts`); unset or failing, it does not */
  lightGate?: () => Promise<boolean>
  /** the open seat's readers (`startsOpen`); unset, no Issue starts on it */
  openSeat?: {
    /** the metered key's rolling 30-day spend in dollars; null: no snapshot, or a stale one */
    spend(now: Date): Promise<number | null>
    /** false only while the open seat of the rung is shown worse than the rung's Claude row; unmeasured is true */
    gate(rung: Rung): Promise<boolean>
    /** `FACTORY_OPEN_WHEN`; unset: `always` */
    when?: OpenWhen
    /** every Claude account is closed on its weekly window now; read only under `claude-short`, and unset reads as false */
    claudeShort?(): Promise<boolean>
  }
  /** what a lead's program says about its processes and hooks; unset or undefined: no helpers, every event */
  programTraits?: (program: string) => Pick<LeadProgram, 'helpers' | 'events' | 'backgroundIsProcess'> | undefined
  /** the section of the brief a program adds (`LeadProgram.brief`); unset or null: none */
  programBrief?: (program: string, input: { issue: number; worktree: string }) => string | null
  /** waits its turn before a note or nudge is typed into a lead: after a server start, one per 10 s; unset, no wait */
  typePace?: () => Promise<void>
}

/** The Issue and its applied events, or null when there is no such Issue. */
export async function loadIssue(
  work: WorkStore,
  id: IssueId,
): Promise<{ issue: Issue; history: AppliedRecord[] } | null> {
  const history = await work.history(id)
  return history ? { issue: replay(id, history), history } : null
}

/**
 * The lead checkouts among `keys` (`<issue>-<attempt>`) whose attempt has ended: the Issue is closed, or it is on a later
 * attempt. A key that names no Issue (`0-1`) is skipped, and one whose Issue cannot be read is kept; the rest are still read.
 */
export async function endedLeadsAmong(
  keys: readonly string[],
  load: (id: IssueId) => Promise<{ issue: Pick<Issue, 'state' | 'attempt' | 'repo'> } | null>,
): Promise<{ key: string; repo: string }[]> {
  const out: { key: string; repo: string }[] = []
  for (const key of keys) {
    const [number, attempt] = key.split('-').map(Number)
    if (number === undefined || attempt === undefined) continue
    if (!Number.isSafeInteger(number) || number < 1) continue
    const loaded = await load(issueId(number))
    if (loaded && (loaded.issue.state === 'closed' || loaded.issue.attempt !== attempt))
      out.push({ key, repo: loaded.issue.repo })
  }
  return out
}

/**
 * A write that did not land, as the outbox reads it: the Issue moved under us (try again), or the database is gone;
 * anything else is a key the caller built wrong, which is a bug that must show.
 */
export function toPortError(error: IssueWriteError | PortError): PortError {
  if (!('kind' in error)) return portError('gone', 'unknown write error')
  switch (error.kind) {
    case 'timeout':
    case 'gone':
    case 'refused':
    case 'unreadable':
      return error
    case 'version_conflict':
      return portError('timeout', `Issue ${error.issueId} moved under the write; trying again`)
    case 'unknown_issue':
      return portError('gone', `no Issue ${error.issueId}`)
    case 'key_taken':
      throw new Error(`a key was built wrong: ${error.key} is ${error.detail}`)
    case 'filing_refused':
      throw new Error(`a filing was refused: ${error.detail}`)
    case 'forbidden':
      throw new Error(`a write was forbidden: ${error.detail}`)
  }
}
