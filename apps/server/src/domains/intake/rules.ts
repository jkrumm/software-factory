import { type IssueKind, type IssueOrigin, type Signal, textFacts } from '@software-factory/contract'
import { key, type Key } from '../../kernel/keys.ts'
import type { Alert, LoopFinding, OpenIssue, Received, RepoSignals } from './model.ts'

/** The sources whose alerts come through the door; a route in the registry is the owner's act of listening. */
const DOOR_SOURCES: readonly string[] = ['kuma', 'hyperdx']
/** The sources that correlate into an incident when they sit on one host. */
const CORRELATED_SOURCES: readonly string[] = ['kuma', 'hyperdx']

/** A door alert's subject: its monitor, and the group it fired for, so each container of one alert name is its own. */
export const alertSubjectOf = (monitor: string, group?: string | null): string =>
  group ? `${monitor} [${group}]` : monitor

/** The name a door route knows an alert by. */
export const monitorOf = (alert: Alert): string => alert.monitor ?? alert.subject

/** Where a source comes from, in the words a person uses (`docs/language.md`, Origin). */
export function originOf(source: string): IssueOrigin {
  if (source === 'kuma' || source === 'launchd') return 'infrastructure'
  if (source === 'hyperdx') return 'application'
  if (source === 'github' || source === 'checks') return 'github'
  if (source.startsWith('feedback:')) return 'feedback'
  if (source.startsWith('owner')) return 'you'
  return 'factory'
}

/**
 * What the Issue is when intake files it. Alerts of the monitoring sources are incidents (one root cause seen through
 * many signals); a failing check on the default branch is one too, since a red default branch stops every merge and
 * takes the urgent claim; a failing job is a bug; the rest is a request, which triage refines. Only a monitor stops a
 * repo: a signal of agent trust is never an incident, whatever kind it claims.
 */
export function issueKindOf(received: Received): IssueKind {
  const { signal } = received
  if (signal.kind === 'alert') return signal.source === 'launchd' || signal.trust === 'agent' ? 'bug' : 'incident'
  return signal.kind === 'remark' ? 'chore' : 'feature'
}

/** Whether a project hears this automatic source. The door's are routed; the rest its `signals:` lists. */
export function hears(info: RepoSignals, source: string): boolean {
  return DOOR_SOURCES.includes(source) || info.sources.includes(source)
}

export type Gate =
  | { pass: true }
  | { pass: false; detail: 'work_repo' | 'no_project' | 'not_listened' | 'no_repo'; reason: string }

/**
 * Who may put work in which repo (NL18): a work repo hears the owner and the lead of an Issue of any project (`byLead`:
 * it speaks for the owner), an unknown repo hears no one, and a project hears the automatic sources its `signals:`
 * lists. The owner and agents are never gated by `signals:`. `optedIn`: the hygiene loop's own finding in a work repo whose
 * project file names probes under `hygiene.only` (NL78): the owner's file is his signal for those probes.
 */
export function gate(signal: Signal, info: RepoSignals | null, byLead = false, optedIn = false): Gate {
  if (signal.repo === null) return { pass: false, detail: 'no_repo', reason: 'the signal names no repo' }
  if (info === null)
    return { pass: false, detail: 'no_project', reason: `${signal.repo} is not a project the factory knows` }
  if (info.work && signal.trust !== 'owner' && !((byLead || optedIn) && signal.trust === 'agent')) {
    return { pass: false, detail: 'work_repo', reason: `${signal.repo} is a work repo: it hears the owner only` }
  }
  if (signal.trust === 'machine' && !hears(info, signal.source)) {
    return {
      pass: false,
      detail: 'not_listened',
      reason: `${signal.repo} does not list ${signal.source} under signals`,
    }
  }
  return { pass: true }
}

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'not', 'when', 'into', 'its'])

const tokens = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 3 && !STOP.has(word)),
  )

/** How much two titles say the same: the share of their words they have in common, 0 to 1. */
export function overlap(a: string, b: string): number {
  const left = tokens(a)
  const right = tokens(b)
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared++
  return shared / (left.size + right.size - shared)
}

/** At or above this a title is the same ask. */
const MATCH_AT = 0.6
/** Between this and `MATCH_AT` a person would have to look: the triage workflow does. */
const UNSURE_AT = 0.3

export type Match = { kind: 'match'; issue: OpenIssue } | { kind: 'unsure'; candidates: OpenIssue[] } | { kind: 'none' }

/** Deterministic amend-or-new against the open Issues of the repo: one clear match, nothing near, or unsure. */
export function matchOpen(title: string, open: readonly OpenIssue[]): Match {
  const scored = open
    .map((issue) => ({ issue, score: overlap(title, issue.title) }))
    .filter((entry) => entry.score >= UNSURE_AT)
    .sort((a, b) => b.score - a.score || a.issue.id.localeCompare(b.issue.id))
  const best = scored[0]
  if (!best) return { kind: 'none' }
  const second = scored[1]
  // A clear match is both high and well ahead of the next candidate.
  if (best.score >= MATCH_AT && (!second || second.score < MATCH_AT)) return { kind: 'match', issue: best.issue }
  return { kind: 'unsure', candidates: scored.slice(0, 5).map((entry) => entry.issue) }
}

/**
 * The drill case a `Drill: <case> failed` title names (`make drill` files one per failed case), lower-cased; null for any
 * other title. A failure of a case joins only an open Issue of that same case.
 */
export function drillCaseOf(title: string): string | null {
  const match = /^Drill: (.+) failed$/.exec(title.trim())
  return match?.[1]?.trim().toLowerCase() ?? null
}

/** The GitHub Actions run ids a text names, each once: a `/actions/runs/<id>` link, or "run <id>" (eight digits or more). */
export function runIdsOf(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(/\/actions\/runs\/(\d{6,})/g)) found.add(match[1] as string)
  for (const match of text.matchAll(/\bruns?[ \t]+#?(\d{8,})(?!\d)/gi)) found.add(match[1] as string)
  return [...found]
}

/** The Actions run a check's link names (`/actions/runs/<id>`), or null. */
export const runOfUrl = (url: string): string | null => /\/actions\/runs\/(\d+)/.exec(url)?.[1] ?? null

/**
 * A signal that states its own `acceptance:` is work of its own: as the key lines `textFacts` reads, or run on in one
 * line, as filers write it.
 */
export const statesAcceptance = (text: string): boolean => {
  const stated = textFacts(text).acceptance ?? /\bacceptance:[ \t]+(\S.*)/i.exec(text)?.[1] ?? ''
  return !/^(?:none\b|$)/i.test(stated)
}

/** Every subject row a loop's finding keeps starts with this: an Issue with one answers its key alone. */
export const FINDING_PREFIX = 'finding:'

/** A loop's finding as one subject: the loop, the class, the repo and the subject, never the words. */
export const findingKeyOf = (finding: LoopFinding, repo: string | null): Key =>
  key('finding', finding.loop, finding.class, repo ?? '-', finding.subject)

const VERSION = /(?<![\d.])v?(\d{1,3}\.\d{1,3}\.\d{1,3}(?:-[0-9a-z][0-9a-z.]*)?)(?!\.?\d)/giu

/** The release versions a title names (`3.39.0`, `v1.2.3-rc.1`), lower-cased, without the `v`, sorted, each once. */
export const versionsOf = (title: string): string[] =>
  [...new Set([...title.matchAll(VERSION)].map((m) => (m[1] as string).toLowerCase()))].sort()

/** An Issue, open or closed, can take an ask only when they name the same versions; a side that names none agrees. */
export const sameVersions = (a: string, b: string): boolean => {
  const [x, y] = [versionsOf(a), versionsOf(b)]
  return x.length === 0 || y.length === 0 || x.join(' ') === y.join(' ')
}

/**
 * The same ask under another day's words: the repo and the title lower-cased, digits and punctuation out. A release
 * version is kept: a bump to 3.39.0 is not the bump to 3.28.3.
 */
export function fingerprintOf(repo: string | null, title: string): string {
  const versions = versionsOf(title)
  const normalized = title
    .toLowerCase()
    .replace(VERSION, ' ')
    .replace(/[\p{N}\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return new Bun.CryptoHasher('sha256')
    .update(
      versions.length === 0 ? `${repo ?? ''}\n${normalized}` : `${repo ?? ''}\n${normalized}\n${versions.join(' ')}`,
    )
    .digest('hex')
    .slice(0, 16)
}

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const DAY = '\\d{1,2}(?:st|nd|rd|th)?'
/** What changes between one night's issue of a workflow and the next: a date, a time, a run or an attempt number. */
const VARYING = new RegExp(
  [
    '\\d{4}-\\d{2}-\\d{2}(?:[t ]\\d{2}:\\d{2}(?::\\d{2})?(?:\\.\\d+)?z?)?',
    '\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}',
    `${DAY}\\.?\\s+${MONTH}\\.?,?(?:\\s+\\d{4})?`,
    `${MONTH}\\.?\\s+${DAY},?(?:\\s+\\d{4})?`,
    '\\d{1,2}:\\d{2}(?::\\d{2})?',
    '(?:run|attempt|build|job)\\s*#?\\d+',
    '#\\d+',
  ].join('|'),
  'gu',
)

/**
 * The subject of an issue the repo's own Actions bot opened: the repo and the title without dates, times and run numbers, so
 * one workflow's failures on different nights are one subject, and one investigation.
 */
export function workflowSubject(repo: string, title: string): string {
  const text = title
    .toLowerCase()
    .replace(VARYING, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/(?:\s+(?:on|at|for|from|of))+$/, '')
    .replace(/^[\s\-:–—,.|/]+|[\s\-:–—,.|/]+$/g, '')
  return `${repo}:actions:${text || 'untitled'}`.slice(0, 300)
}

/** What the lead reads of a signal: the title, then its text. Outside text is fenced as data wherever it is shown. */
export function fence(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

/** What a project says of where it runs. */
type HostNames = Pick<RepoSignals, 'host' | 'targetHosts'>

export interface Topology {
  /** the host whose own repo this is, from `config/infra.json`'s hosts */
  hostOfRepo: ReadonlyMap<string, string>
  /** the further repos `config/infra.json` lists on a host */
  hostOfListed: ReadonlyMap<string, string>
  /** every host of `config/infra.json` */
  hosts: ReadonlySet<string>
}

/** The names a project writes for a machine the infra table calls by another name: `mini` is the Mac mini, `macmini`. */
const HOST_ALIASES: ReadonlyMap<string, string> = new Map([['mini', 'macmini']])

/**
 * The host a project's repo runs on: its `host:`, else the one host its deploy targets name, else the infra table's
 * list, which is only for a project that names none. A host the table does not know, and targets on two hosts, are none.
 */
function hostOfProject(topology: Topology, repo: string, project: HostNames): string | null {
  const named = project.host ? [project.host] : (project.targetHosts ?? [])
  if (named.length === 0) return topology.hostOfListed.get(repo) ?? null
  const name = named.length === 1 ? named[0]?.toLowerCase() : undefined
  const host = name ? (topology.hosts.has(name) ? name : (HOST_ALIASES.get(name) ?? name)) : undefined
  return host && topology.hosts.has(host) ? host : null
}

/**
 * The incident an alert would belong to: alerts on one host or dependency join one root cause. Kuma and HyperDX alert in the
 * repo whose host it is: the infra table's host for the repo, else the project's (`hostOfProject`). Null when the alert
 * sits on no known host.
 */
export function groupOf(topology: Topology, received: Received, repo: string, project: HostNames): string | null {
  if (received.signal.kind !== 'alert' || !CORRELATED_SOURCES.includes(received.signal.source)) return null
  const host = topology.hostOfRepo.get(repo) ?? hostOfProject(topology, repo, project)
  return host ? `host:${host}` : null
}

/** The group key of a failing check's workflow: its subjects join one open Issue. No incident row stands for it. */
export const workflowGroupOf = (alert: Alert): string | null => (alert.workflow ? `workflow:${alert.workflow}` : null)

/** One word for an Issue's number in a sentence a lead reads. */
export const noteOf = (received: Received, extra?: string): string => {
  const head = received.signal.title
  const body = received.signal.text
  return [extra ? `${extra}: ${head}` : head, body ? fence(body.slice(0, 2000)) : ''].filter(Boolean).join('\n')
}
