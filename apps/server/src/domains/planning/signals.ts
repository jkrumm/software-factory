import { durationMs, type ProjectFile } from '@software-factory/contract/project'
import { repoTextOf, type StoredProject } from './sync.ts'

/** One `heal:` rule: a `down` of the source waits `graceMs` for its `up`, after the runbook. */
export interface HealRuleView {
  /** `<source>.down` */
  when: string
  graceMs: number
  runbook: 'make restart' | null
  max: number
}

/**
 * What a project says to the intake about itself: which automatic sources it listens to. The shape is intake's
 * `RepoSignals` field for field, so the adapter that wires intake to planning is `projectSignals` below and nothing else.
 */
export interface RepoSignalsView {
  /** the repo as an Issue names it: its directory's name (`repoTextOf`) */
  repo: string
  /** the main checkout's path */
  checkout: string
  /** a repo without a `project.yaml`, or one that says `work: true`, is a work repo and hears the owner only */
  work: boolean
  /** the project file names probes under `hygiene.only`: the owner's own opt-in of a work repo to those probes (NL78) */
  hygieneOnly?: boolean
  /** the stored project's name (`agent:<name>` is the source of its own hygiene sweep) */
  name?: string
  /** the host named in its project.yaml */
  host: string | null
  /** the hosts its `deploy.targets` name, each once */
  targetHosts: string[]
  /** the automatic sources it hears: `github` and `launchd` as its `signals:` lists them, `checks` unless the file turns it off */
  sources: string[]
  github: { label: string; author: string | null; since: string | null } | null
  launchd: string[]
  heal: HealRuleView[]
}

export const isWork = (project: StoredProject): boolean => project.source !== 'file' || project.project.work

/**
 * Whether the intake watches the default branch's checks: every project but a work one (NL18), with or without a
 * `signals.github` block, until the file says `signals.github.checks: false`.
 */
const watchesChecks = (project: StoredProject): boolean =>
  !isWork(project) && project.project.signals.github?.checks !== false

/**
 * Whether the watch stands for the weekly `check` probe. It files only what CI reports, so only where the file says CI
 * runs the full gate, or asks for the watch itself; and where it has a `batch:` block, whose batch run the watch reads.
 */
export const watchOwnsRed = (project: StoredProject): boolean =>
  watchesChecks(project) &&
  (project.project.checks?.ci === true ||
    project.project.signals.github?.checks === true ||
    project.project.batch !== undefined)

export function signalsView(project: StoredProject): RepoSignalsView {
  const file: ProjectFile = project.project
  const github = file.signals.github
  const launchd = file.signals.launchd ?? []
  const sources = [
    ...(github ? ['github'] : []),
    ...(watchesChecks(project) ? ['checks'] : []),
    ...(launchd.length > 0 ? ['launchd'] : []),
  ]
  return {
    repo: repoTextOf(project),
    checkout: project.repo,
    work: isWork(project),
    hygieneOnly: file.hygiene.only.length > 0,
    name: project.name,
    host: file.host ?? null,
    targetHosts: [...new Set(file.deploy.targets.flatMap((target) => target.host ?? []))],
    sources,
    github: github ? { label: github.label, author: github.author ?? null, since: github.since ?? null } : null,
    launchd,
    heal: file.heal.map((rule) => ({
      when: rule.when,
      graceMs: durationMs(rule.grace) ?? 0,
      runbook: rule.runbook ?? null,
      max: rule.max,
    })),
  }
}
