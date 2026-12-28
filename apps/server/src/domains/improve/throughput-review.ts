/**
 * The Throughput Engineer's review, with no I/O: the packet the throughput loop hands `agw factory-throughput` (the ranked costs,
 * the failing steps, the step peaks, the improvements at their read-after day and the factory's own deploys), when a deploy is a
 * rollout of the lead brief, a program or a hook, how many calls a day may be made, and the signal an item of the answer files.
 * `app/loops/throughput.ts` reads, calls and files.
 */
import * as z from 'zod'
import type { WorkflowAnswer, WorkflowRequest } from '../../kernel/workflows.ts'
import {
  figureKey,
  figureOf,
  heldSubjects,
  rankedSince,
  subjectKey,
  type Candidate,
  type FindingRow,
  type ThroughputKpi,
  type WindowFacts,
  RANK_DAYS,
  THROUGHPUT_KPIS,
} from './throughput.ts'

export type ReviewPacket = WorkflowRequest<'throughputReview'>
export type ReviewAnswer = WorkflowAnswer<'throughputReview'>
export type ReviewItem = ReviewAnswer['items'][number]
export type ReviewTrigger = 'nightly' | 'rollout'

/** The most calls of the review a UTC day holds, nightly and rollout together (the team plan's wake cap, D7). */
export const REVIEW_CALLS_PER_DAY = 12
/** The one scope of the review's calls in the call ledger. */
export const REVIEW_SCOPE = 'factory'
/** The repos a packet lists: each is a checkout the agent reads, so the most costly ones only. */
const REVIEW_MAX_REPOS = 8
/** How far back the deploys of a first call reach. */
const FIRST_DEPLOYS_DAYS = 1

const DAY_MS = 86_400_000

/** The paths a deploy changes that make it a rollout: what every lead's session is briefed with, the programs it runs in and its hooks. */
const ROLLOUT_PATHS = {
  brief: ['apps/server/src/domains/leads/brief.ts'],
  program: ['apps/server/src/adapters/programs/'],
  hook: [
    'integrations/claude-code/hooks.json',
    'integrations/claude-code/bin/',
    'integrations/opencode/factory-lead/server.js',
    'apps/cli/src/hook.ts',
  ],
} as const
type RolloutKind = keyof typeof ROLLOUT_PATHS

const KINDS = Object.keys(ROLLOUT_PATHS) as RolloutKind[]

/** One commit the factory deployed, with the paths it changed. */
export interface DeployedCommit {
  commit: string
  at: Date
  paths: readonly string[]
}

/** The kinds of rollout a path belongs to (a path may be none). */
const rolloutKindsOf = (path: string): RolloutKind[] =>
  KINDS.filter((kind) => ROLLOUT_PATHS[kind].some((prefix) => path === prefix || path.startsWith(prefix)))

/** The newest deployed commit that changed the brief, a program or a hook, with the kinds the deploys changed; null when none did. */
export function rolloutOf(deploys: readonly DeployedCommit[]): { commit: string; kinds: RolloutKind[] } | null {
  const touching = deploys
    .map((d) => ({ d, kinds: new Set(d.paths.flatMap(rolloutKindsOf)) }))
    .filter((entry) => entry.kinds.size > 0)
  const newest = touching.toSorted((a, b) => b.d.at.getTime() - a.d.at.getTime())[0]
  if (!newest) return null
  return { commit: newest.d.commit, kinds: KINDS.filter((kind) => touching.some((entry) => entry.kinds.has(kind))) }
}

/** The calls claimed since the UTC day began. */
export const reviewsToday = (calls: readonly { claimedAt: Date }[], now: Date): number => {
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return calls.filter((call) => call.claimedAt.getTime() >= dayStart).length
}

/** When the review last answered: the deploys of the next call count from there (the last day, for a first call). */
export function deploysSince(calls: readonly { outcome: string | null; finishedAt: Date | null }[], now: Date): Date {
  const answered = calls.flatMap((call) => (call.outcome === 'answered' && call.finishedAt ? [call.finishedAt] : []))
  const last = answered.toSorted((a, b) => b.getTime() - a.getTime())[0]
  return last ?? new Date(now.getTime() - FIRST_DEPLOYS_DAYS * DAY_MS)
}

/** What a figure of the packet stands for in the ledger: the project, KPI and subject `figureOf` reads again, the unit as filed. */
export interface FigureSubject {
  project: string
  kpi: ThroughputKpi
  subject: string
  unit: string
  /** the packet's number for it: an item's `before` names the figure, since two subjects of one KPI share a unit */
  value: number
  costMinutes: number
}

/** The packet's lists before the repos' checkouts are known, and the ledger subject of each figure in them. */
export interface ReviewContent {
  candidates: ReviewPacket['candidates']
  failingTests: ReviewPacket['failingTests']
  steps: ReviewPacket['steps']
  improvements: ReviewPacket['improvements']
  deploys: ReviewPacket['deploys']
  /** the projects the lists name, most costly first, at most `REVIEW_MAX_REPOS` */
  repos: string[]
  figures: FigureSubject[]
}

/** A packet's name fields hold plain characters only (the workflow refuses others); anything else becomes a dash. */
const plain = (text: string, max = 80): string => {
  const cleaned = text
    .replace(/[^A-Za-z0-9._/% -]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, max)
    .trim()
  return cleaned === '' ? 'n-a' : cleaned
}
const line = (text: string, max = 300): string => text.replace(/\s+/g, ' ').trim().slice(0, max)
const round = (value: number): number => Math.round(value * 10) / 10

const MAX = { candidates: 50, failing: 50, steps: 30, improvements: 30, deploys: 50, paths: 50 } as const
/** Leads the text of a held figure's row: the agent reads the mark, so the hold rule is stated here alone. */
export const HELD_MARK = 'HELD, not to be investigated for a file or next-lever item (the factory drops one)'

/** An improvement is at its read-after day for this long: the ledger has read it, the review is the one look at it. */
const MEASURED_WITHIN_DAYS = RANK_DAYS

/**
 * The lists of the packet from what the pass reads: the ranking (every candidate, filed or not), the runs that failed, the step
 * tiers over their peak, the ledger rows read again lately and the factory's deploys. A figure a shipped fix reaches into
 * (`sinceFix`) is listed from the runs since that fix, and in the failing, step and improvement lists only when they rank it. A
 * candidate, failing test, step or improvement of a held figure (`heldSubjects`) carries `HELD_MARK`: it stays listed, for a question about
 * a change or a finder to cite. A project that is not followed, or whose name is not a plain name, is left out, so every figure
 * keeps a name the ledger can find again. Every figure is one the ledger reads (`figureOf`).
 */
export function reviewContent(input: {
  now: Date
  facts: WindowFacts
  /** by `figureKey`: the window since the last shipped fix of a run-counted figure */
  sinceFix: ReadonlyMap<string, WindowFacts>
  ranked: readonly Candidate[]
  rows: readonly FindingRow[]
  deploys: readonly DeployedCommit[]
  factory: string
  /** the projects the factory follows: no other has a checkout to read, so no list names one */
  followed: ReadonlySet<string>
}): ReviewContent {
  const { now, facts, ranked, rows } = input
  const plainProject = (project: string): boolean => input.followed.has(project) && plain(project) === project
  const figures: FigureSubject[] = []
  const note = (entry: FigureSubject) => figures.push(entry)

  const held = heldSubjects(rows, now)
  const mark = (project: string, kpi: ThroughputKpi, subject: string): string =>
    held.has(subjectKey({ project, kpi, subject })) ? `${HELD_MARK}: ` : ''

  const candidates = ranked
    .filter((c) => plainProject(c.project))
    .slice(0, MAX.candidates)
    .map((c) => {
      note({
        project: c.project,
        kpi: c.kpi,
        subject: c.subject,
        unit: c.unit,
        value: c.value,
        costMinutes: c.costMinutes,
      })
      return {
        repo: c.project,
        subject: line(c.subject),
        figure: { kpi: c.kpi, value: c.value, unit: plain(c.unit) },
        costMinutes: c.costMinutes,
        detail: `${mark(c.project, c.kpi, c.subject)}${[c.label, c.query, ...(c.evidence ?? [])].join('\n')}`.slice(
          0,
          2_000,
        ),
      }
    })

  const factsOf = (project: string, kpi: ThroughputKpi): WindowFacts =>
    input.sinceFix.get(figureKey({ project, kpi })) ?? facts
  // judged on the runs since the fix alone: a figure the whole window keeps under its threshold can be over it since
  const offered = (figure: { project: string; kpi: ThroughputKpi; subject: string }): boolean => {
    const since = input.sinceFix.get(figureKey(figure))
    return !since || rankedSince(since, figure) !== null
  }

  const failing = facts.runs
    .filter((r) => plainProject(r.project) && offered({ project: r.project, kpi: 'failed_run_minutes', subject: '*' }))
    .flatMap(({ project }) => {
      const counted = factsOf(project, 'failed_run_minutes')
      const r = counted.runs.find((x) => x.project === project)
      const value = figureOf(counted, { project, kpi: 'failed_run_minutes', subject: '*' })
      if (!r?.failed?.length || value === null) return []
      const days = Math.max(1, counted.days)
      const byName = new Map<string, { runs: number; minutes: number }>()
      for (const run of r.failed ?? []) {
        const seen = byName.get(run.name) ?? { runs: 0, minutes: 0 }
        byName.set(run.name, { runs: seen.runs + 1, minutes: seen.minutes + run.minutes })
      }
      note({
        project: r.project,
        kpi: 'failed_run_minutes',
        subject: '*',
        unit: 'slot-minutes/day',
        value,
        costMinutes: r.failedMinutes,
      })
      return [...byName]
        .toSorted(([, a], [, b]) => b.minutes - a.minutes)
        .map(([name, seen]) => ({
          repo: r.project,
          test: line(
            `${mark(r.project, 'failed_run_minutes', '*')}${name} (${seen.runs} failed run${seen.runs === 1 ? '' : 's'}, ${round(seen.minutes)} min in ${round(days)} days)`,
          ),
          figure: { kpi: 'failed_run_minutes', value, unit: 'slot-minutes/day' },
        }))
    })
    .slice(0, MAX.failing)

  const steps = facts.steps
    .filter((s) => plainProject(s.project) && offered({ project: s.project, kpi: 'step_peak_mib', subject: s.tier }))
    .flatMap(
      (s) => factsOf(s.project, 'step_peak_mib').steps.find((x) => x.project === s.project && x.tier === s.tier) ?? [],
    )
    .filter((s) => s.overMinutes > 0)
    .toSorted((a, b) => b.overMinutes - a.overMinutes)
    .slice(0, MAX.steps)
    .map((s) => {
      note({
        project: s.project,
        kpi: 'step_peak_mib',
        subject: s.tier,
        unit: 'MiB',
        value: s.peakP90Mib,
        costMinutes: s.overMinutes,
      })
      return {
        repo: s.project,
        step: line(
          `${mark(s.project, 'step_peak_mib', s.tier)}${s.tier}: ${s.runs} runs, p90 ${s.peakP90Mib} MiB against a budget of ${s.budgetMib} MiB, ${round(s.overMinutes)} min over`,
        ),
        figure: { kpi: 'step_peak_mib', value: s.peakP90Mib, unit: 'MiB' },
      }
    })

  const since = now.getTime() - MEASURED_WITHIN_DAYS * DAY_MS
  const improvements = rows
    .filter(
      (r) =>
        plainProject(r.project) &&
        offered(r) &&
        r.shippedAt !== null &&
        (r.status === 'moved' || r.status === 'flat' || r.status === 'worse') &&
        (r.afterAt?.getTime() ?? 0) >= since,
    )
    .toSorted((a, b) => (b.afterAt?.getTime() ?? 0) - (a.afterAt?.getTime() ?? 0))
    .slice(0, MAX.improvements)
    .map((r) => {
      for (const value of r.after === null ? [r.before] : [r.before, r.after]) {
        note({ project: r.project, kpi: r.kpi, subject: r.subject, unit: r.unit, value, costMinutes: r.costMinutes })
      }
      return {
        repo: r.project,
        issue: plain(r.issueId),
        title: line(`${mark(r.project, r.kpi, r.subject)}${r.kpi} ${r.subject} (${r.status})`),
        kpi: r.kpi,
        unit: plain(r.unit),
        direction: r.direction,
        before: r.before,
        target: r.target,
        after: r.after,
        shippedAt: (r.shippedAt ?? now).toISOString(),
      }
    })

  const deploys = input.deploys.slice(0, MAX.deploys).map((d) => ({
    repo: input.factory,
    commit: plain(d.commit),
    at: d.at.toISOString(),
    paths: d.paths.slice(0, MAX.paths).map((p) => line(p)),
  }))

  // every deploy is the factory's: with deploys in the packet it holds a place, or `packetOf` would drop them all
  const deployed = deploys.length > 0 && plainProject(input.factory) ? [input.factory] : []
  const named = [
    ...new Set([
      ...candidates.map((c) => c.repo),
      ...failing.map((f) => f.repo),
      ...steps.map((s) => s.repo),
      ...improvements.map((i) => i.repo),
      ...deployed,
    ]),
  ]
  const kept = new Set([
    ...deployed,
    ...named.filter((repo) => !deployed.includes(repo)).slice(0, REVIEW_MAX_REPOS - deployed.length),
  ])
  const repos = named.filter((repo) => kept.has(repo))
  return { candidates, failingTests: failing, steps, improvements, deploys, repos, figures }
}

/** The packet for the repos whose checkout is open; null when no list holds anything for them. */
export function packetOf(input: {
  content: ReviewContent
  now: Date
  since: Date
  checkouts: ReadonlyMap<string, string>
}): ReviewPacket | null {
  const { content, checkouts } = input
  const listed = (repo: string): boolean => checkouts.has(repo)
  const packet = {
    at: input.now.toISOString(),
    since: input.since.toISOString(),
    repos: content.repos.flatMap((repo) => {
      const checkout = checkouts.get(repo)
      return checkout === undefined ? [] : [{ repo, checkout }]
    }),
    candidates: content.candidates.filter((c) => listed(c.repo)),
    failingTests: content.failingTests.filter((t) => listed(t.repo)),
    steps: content.steps.filter((s) => listed(s.repo)),
    improvements: content.improvements.filter((i) => listed(i.repo)),
    deploys: content.deploys.filter((d) => listed(d.repo)),
  }
  const empty =
    packet.candidates.length +
      packet.failingTests.length +
      packet.steps.length +
      packet.improvements.length +
      packet.deploys.length ===
    0
  return packet.repos.length === 0 || empty ? null : packet
}

/**
 * The ledger subject an item's figure stands for: the figure of the item's own repo with its KPI, unit and `before`. The
 * workflow only checks that the figure is one of the packet, so an item whose repo holds no such figure (the figure was another
 * repo's) has no subject the ledger could read again, and is filed as nothing.
 */
export function subjectOf(content: Pick<ReviewContent, 'figures'>, item: ReviewItem): FigureSubject | null {
  const { kpi, unit, before } = item.figure
  return (
    content.figures.find(
      (f) => f.project === item.repo && f.kpi === kpi && plain(f.unit) === unit && f.value === before,
    ) ?? null
  )
}

/** What the review's call stores of each send (`CallStore.recordSent`): the figures its packet held. */
export type SentFigures = Pick<ReviewContent, 'figures'>
const SentFiguresShape = z.object({
  figures: z.array(
    z.object({
      project: z.string(),
      kpi: z.enum(THROUGHPUT_KPIS),
      subject: z.string(),
      unit: z.string(),
      value: z.number(),
      costMinutes: z.number(),
    }),
  ),
})

/**
 * The figures a joined answer was given on: of the sends of its call, the one most of its items name, the earliest when
 * several do (a call is sent again because the first send's run was left behind). A send this release cannot read names none.
 */
export function sentFiguresOf(sends: readonly unknown[], items: readonly ReviewItem[]): SentFigures {
  let best: SentFigures = { figures: [] }
  let most = 0
  for (const send of sends) {
    const read = SentFiguresShape.safeParse(send)
    if (!read.success) continue
    const named = items.filter((item) => subjectOf(read.data, item) !== null).length
    if (named > most) {
      best = read.data
      most = named
    }
  }
  return best
}

const LEAD: Record<ReviewItem['kind'], string | null> = {
  file: null,
  'next-lever': 'The improvement shipped for this figure did not move it: this is the next lever.',
  'revert-ask':
    'This asks whether a change should be reverted. Nothing is reverted on its own: the owner of the change decides.',
  'mute-finder':
    'This asks whether a finder should be muted. Nothing is muted on its own: the owner of the finder decides.',
}

/** The title an item is filed under: a question for the two kinds that ask for a decision. */
export const itemTitle = (item: ReviewItem): string =>
  (item.kind === 'revert-ask'
    ? `Revert? ${item.title}`
    : item.kind === 'mute-finder'
      ? `Mute? ${item.title}`
      : item.title
  ).slice(0, 512)

/** The text of an item's signal: its facts, its figure with the direction, its cites and what it asks. */
export function itemText(item: ReviewItem, input: { trigger: ReviewTrigger; date: string }): string {
  const { kpi, before, target, unit, direction } = item.figure
  return [
    LEAD[item.kind],
    item.facts,
    `Figure: ${kpi} ${before} ${unit}, to go ${direction} to ${target}; the ledger reads it again 3 days after the ship.`,
    item.cites.length > 0 ? `Cites:\n${item.cites.map((cite) => `- ${cite}`).join('\n')}` : null,
    `Found by the Throughput Engineer's review (${input.trigger}, ${input.date}).`,
  ]
    .filter((part) => part !== null)
    .join('\n\n')
}

/** The finding intake keys the signal by: a question about a change or a finder is its own finding, apart from an improvement of the same figure. */
export const itemSubject = (item: ReviewItem, subject: string): string =>
  item.kind === 'revert-ask' || item.kind === 'mute-finder' ? `${item.kind}:${subject}` : subject
