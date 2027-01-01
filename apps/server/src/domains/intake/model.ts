import type { Signal, SignalAck } from '@software-factory/contract'
import type { Actor } from '../../kernel/events.ts'
import type { IssueId } from '../../kernel/ids.ts'
import type { Key } from '../../kernel/keys.ts'

/**
 * What a source adds to the envelope when the thing it reports has a life: a monitor that goes down and comes up, a
 * GitHub issue, a failing check. `down` and `up` are one episode of the subject; `event` is a one-off that the
 * envelope's fingerprint dedups. The facts are the source's numbers, stored with the signal.
 */
export interface Alert {
  /** the monitor, `<owner>/<repo>#<n>`, `<owner>/<repo>:<check>`, the job's label, `<system>:<rule>` */
  subject: string
  /** the name a door route knows the alert by, when the subject says more than it (the group of a grouped alert) */
  monitor?: string
  /** the source's own id of this event: the same event sent twice is one effect */
  event: string
  status: 'down' | 'up' | 'event'
  facts: unknown
  /**
   * The workflow a failing Actions check ran in, `<owner>/<repo>:<branch>:<workflow id>` (`run-<id>` when the id was not
   * read): checks of one workflow are one Issue while it is open, whatever their names.
   */
  workflow?: string
}

/** One input: the envelope, and the alert detail when the source has one. */
export interface Received {
  signal: Signal
  alert: Alert | null
}

/** What `receive` answered, `docs/language.md` Triage. `detail` says why. */
/**
 * What a loop (friction, hygiene, selfwatch, throughput, the steward's drop) says its finding is about. With the signal's repo it is the
 * finding's key: intake matches a loop's signal by that key alone, never by its words or the triage workflow.
 */
export interface LoopFinding {
  loop: 'friction' | 'hygiene' | 'selfwatch' | 'throughput' | 'retro' | 'telemetry' | 'steward' | 'batch' | 'release'
  /** the kind of finding (a pattern group, a probe, a selfwatch kind, a KPI) */
  class: string
  /** what it is about inside its class (a pattern key, a probe key, a subject) */
  subject: string
  /**
   * How long after its Issue closed a repeat of this finding is dropped instead of filed anew. Absent: intake's
   * fingerprint window, counted from when the Issue was filed.
   */
  repeatWindowMs?: number
  /** the plan (`<project>/<plan>`) a new Issue of this finding joins */
  plan?: string
  /** who a new Issue of this finding is filed as; absent: the factory */
  actor?: Actor
  /** what production shows broken, filed as an incident; absent: the kind its signal says */
  kind?: 'incident'
}

/** A loop's finding with the key intake matches it by (`findingKeyOf`). */
export type KeyedFinding = LoopFinding & { key: Key }

export interface Triaged {
  outcome: SignalAck['outcome']
  detail: SignalAck['detail']
  issue: IssueId | null
  signal: string | null
  reason: string | null
}

/** How long a door route's `down` waits for its `up` before it files, unless the route says otherwise (0 files at once). */
export const DEFAULT_ROUTE_GRACE_MS = 600_000

/** A repeat of an alert on its open Issue writes a note at the first repeat, then at most this often. */
export const REPEAT_NOTE_MS = 3_600_000

/** One `heal:` rule of a project: a `down` of the source waits `graceMs` for its `up`, after the runbook. */
export interface HealRule {
  /** `<source>.down` */
  when: string
  graceMs: number
  runbook: 'make restart' | null
  max: number
}

/** What a repo's project says about itself to the intake, from its `project.yaml`. */
export interface RepoSignals {
  repo: string
  /** the main checkout's path; a project list that names none has it under the source root */
  checkout?: string
  /** a work repo hears the owner and the lead of an Issue (NL18) */
  work: boolean
  /** the owner's project file names probes under `hygiene.only`: the hygiene loop's findings of those probes are filed here (NL78) */
  hygieneOnly?: boolean
  /** the stored project's name, which the hygiene sweep files as `agent:<name>`; differs from `repo` for a second directory of a name */
  name?: string
  /** the host named in its project.yaml */
  host: string | null
  /** the hosts its `deploy.targets` name, each once */
  targetHosts?: readonly string[]
  /** the automatic sources it hears (`github`, `checks`, `launchd`); the door's sources come with a route */
  sources: readonly string[]
  github: { label: string; author: string | null; since: string | null } | null
  launchd: readonly string[]
  heal: readonly HealRule[]
}

/** An Issue that is not closed, as far as matching a new signal against it needs. */
export interface OpenIssue {
  id: IssueId
  title: string
  kind: string
  state: string
}

/** An Issue closed recently, with how it closed: what a restated ask is checked against ("already covered"). */
export interface ClosedIssue {
  id: IssueId
  title: string
  outcome: string
  reason: string | null
  closedAt: Date
}
