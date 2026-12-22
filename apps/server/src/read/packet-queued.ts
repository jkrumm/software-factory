import type { SQL } from 'bun'
import * as z from 'zod'
import type { IssueId } from '../kernel/ids.ts'
import { type PlanEventKind, planStatus } from '../kernel/plan-status.ts'
import { readFiledTexts } from './filed-text.ts'
import type { Repos } from './packet-team.ts'

/**
 * The Queue Manager's section about the Issues nobody has started: what a newer one replaces, what looks filed twice, what a
 * shelved plan holds and what is old. A work repo contributes ids and counts and none of its words. A `later:` block is stored
 * (`plans.later`) but not read here (plan row rm-phase). Read-only SQL.
 */

const OLD_DAYS = 10
const DAY_MS = 86_400_000
const IDS_SHOWN = 6
/** A file more Issues of a repo cite than this is a hub (a policy table, an AGENTS.md), not a sign of one Issue filed twice. */
const CITED_MAX = 3
/** The share of words two titles have in common from which they read as one. */
const NEAR_TITLE = 0.8

export interface QueuedIssue {
  issue: string
  repo: string
  title: string
  /** the facts the Issue was filed with */
  notes: readonly string[]
  /** `<project>/<plan>` when its plan is shelved; null otherwise */
  shelved: string | null
  filedAt: Date
}

const numberOf = (id: string): number => Number(id.slice(id.indexOf('_') + 1))
const byNumber = (a: QueuedIssue, b: QueuedIssue): number => numberOf(a.issue) - numberOf(b.issue)

const listed = (ids: readonly string[]): string =>
  ids.length > IDS_SHOWN ? `${ids.slice(0, IDS_SHOWN).join(', ')} +${ids.length - IDS_SHOWN}` : ids.join(', ')

const BUMPS = [
  /^bump\s+(@?[\w./-]+?)(?:\s+to\s+v?(\d+(?:\.\d+)*).*|\s*)$/i,
  /^(?:upgrade|update)\s+(@?[\w./-]+?)\s+to\s+v?(\d+(?:\.\d+)*).*$/i,
]

export function bumpOf(title: string): { pkg: string; version: string | null } | null {
  for (const pattern of BUMPS) {
    const found = pattern.exec(title.trim())
    if (found?.[1]) return { pkg: found[1].toLowerCase(), version: found[2] ?? null }
  }
  return null
}

/** Versions part by part; one with no version is level with any, and the Issue number decides. */
function compareVersions(a: string | null, b: string | null): number {
  if (a === null || b === null) return 0
  const [x, y] = [a.split('.'), b.split('.')]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = Number(x[i] ?? 0) - Number(y[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

const wordsIn = (title: string): Set<string> => new Set(title.toLowerCase().match(/[a-z0-9]+/g) ?? [])

function nearTitle(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size === 0 || b.size === 0) return false
  let both = 0
  for (const word of a) if (b.has(word)) both++
  return both / (a.size + b.size - both) >= NEAR_TITLE
}

const CITED = /(?<![\w/.-])(?:[\w.-]+\/)+[\w.-]+\.(?:tsx?|mjs|json|ya?ml|sh|md|sql|toml)\b/g

export function queuedSection(queued: readonly QueuedIssue[], repos: Repos, now: Date): string[] {
  const superseded: string[] = []
  const duplicates: string[] = []
  const shelved: string[] = []
  const old: string[] = []
  const inRepo = Map.groupBy(queued.toSorted(byNumber), (one) => one.repo)

  for (const [repo, issues] of [...inRepo].sort(([a], [b]) => a.localeCompare(b))) {
    const open = repos.open(repo)
    const name = repos.name(repo)
    const bumps = Map.groupBy(
      issues.flatMap((one) => {
        const bump = bumpOf(one.title)
        return bump ? [{ ...one, ...bump }] : []
      }),
      (one) => one.pkg,
    )
    const replaced = new Set<string>()
    for (const [pkg, all] of bumps) {
      // newest last: the higher version, then the later filed
      const sorted = all.toSorted((a, b) => compareVersions(a.version, b.version) || byNumber(a, b))
      const keeper = sorted.at(-1)
      if (!keeper) continue
      for (const one of sorted.slice(0, -1)) {
        // a higher version filed before this one is no newer Issue: it reads as a duplicate to look at
        if (numberOf(one.issue) > numberOf(keeper.issue)) {
          duplicates.push(`- likely duplicate, ${name}: ${keeper.issue}, ${one.issue} (two bumps, the newer is lower)`)
        } else {
          superseded.push(
            `- superseded bump, ${name}${open ? `, ${pkg}` : ''}: ${one.issue} by ${keeper.issue}: factory issue cancel ${numberOf(one.issue)} --by ${numberOf(keeper.issue)}`,
          )
        }
        replaced.add(one.issue)
      }
      replaced.add(keeper.issue)
    }

    const rest = issues.filter((one) => !replaced.has(one.issue))
    const paired = new Set<string>()
    const words = new Map(rest.map((one) => [one.issue, wordsIn(one.title)]))
    const wordsOfIssue = (one: QueuedIssue): ReadonlySet<string> => words.get(one.issue) ?? new Set()
    rest.forEach((one, i) => {
      if (paired.has(one.issue)) return
      const same = rest.filter(
        (other, j) => j > i && !paired.has(other.issue) && nearTitle(wordsOfIssue(one), wordsOfIssue(other)),
      )
      if (same.length === 0) return
      for (const other of [one, ...same]) paired.add(other.issue)
      duplicates.push(`- likely duplicate, ${name}, near-equal title: ${listed([one, ...same].map((o) => o.issue))}`)
    })
    const citing = new Map<string, string[]>()
    for (const one of rest) {
      for (const path of new Set([one.title, ...one.notes].join('\n').match(CITED) ?? [])) {
        citing.set(path, [...(citing.get(path) ?? []), one.issue])
      }
    }
    const seen = new Set<string>()
    for (const [path, ids] of citing) {
      const key = ids.join()
      if (ids.length < 2 || ids.length > CITED_MAX || seen.has(key) || ids.every((id) => paired.has(id))) continue
      seen.add(key)
      duplicates.push(`- likely duplicate, ${name}, both cite ${open ? path : 'one file'}: ${ids.join(', ')}`)
    }

    const aged = issues.filter((one) => now.getTime() - one.filedAt.getTime() > OLD_DAYS * DAY_MS)
    const oldest = aged.toSorted((a, b) => a.filedAt.getTime() - b.filedAt.getTime())
    if (oldest[0]) {
      const days = Math.floor((now.getTime() - oldest[0].filedAt.getTime()) / DAY_MS)
      old.push(
        `- over ${OLD_DAYS} days, ${name}: ${aged.length}, oldest ${days} d: ${listed(oldest.map((o) => o.issue))}`,
      )
    }
  }

  const held = Map.groupBy(queued.filter((one) => one.shelved !== null).toSorted(byNumber), (one) =>
    repos.open(one.repo) ? (one.shelved ?? '') : `${repos.name(one.repo)} plan`,
  )
  for (const [plan, issues] of held) shelved.push(`- shelved ${plan}: ${listed(issues.map((o) => o.issue))}`)

  return [...superseded, ...duplicates, ...shelved, ...old]
}

const Row = z.object({
  issue: z.string(),
  repo: z.string(),
  title: z.string().nullable(),
  plan: z.string().nullable(),
  filed_at: z.date(),
})

const PlanRow = z.object({ plan_id: z.string(), kind: z.string() })

export async function readQueued(sql: SQL): Promise<QueuedIssue[]> {
  const raw: unknown[] = await sql`
    SELECT i.id AS issue, i.repo, COALESCE(i.title, e.payload->>'title') AS title,
      COALESCE(i.plan, f.plan, r.project || '/' || r.plan) AS plan, e.at AS filed_at
    FROM factory.issues i
    JOIN factory.issue_events e ON e.issue_id = i.id AND e.kind = 'filed' AND e.result = 'applied'
    -- an Issue filed before the row carried its plan finds it through its plan row, as issuePlans does
    LEFT JOIN factory.planning_filed_rows f ON f.issue_id = i.id
    LEFT JOIN factory.plan_rows r ON r.project = f.project AND r.key = f.row_key AND r.plan <> ''
    WHERE i.state IN ('settling', 'queued')`
  const rows = raw.map((one) => Row.parse(one))
  const events = ((await sql`SELECT plan_id, kind FROM factory.plan_events ORDER BY id`) as unknown[]).map((one) =>
    PlanRow.parse(one),
  )
  const texts = await readFiledTexts(
    sql,
    rows.map((row) => row.issue as IssueId),
  )
  return rows.map((row) => ({
    issue: row.issue,
    repo: row.repo,
    title: row.title ?? '',
    notes: texts.get(row.issue as IssueId)?.notes ?? [],
    shelved:
      row.plan !== null &&
      planStatus(events.filter((one) => one.plan_id === row.plan) as { kind: PlanEventKind }[]) === 'shelved'
        ? row.plan
        : null,
    filedAt: row.filed_at,
  }))
}
