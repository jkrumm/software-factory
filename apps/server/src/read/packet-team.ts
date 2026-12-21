import type { SQL } from 'bun'
import * as z from 'zod'
import { isWorkRepo, type OpenProject, REDACTED_REPO } from './work.ts'

/**
 * What both members' packets print the same way: the wake, the team record, and the rule that a work repo contributes
 * counts and ids and none of its words, whoever reads. Read-only SQL.
 */

/** The team record's part of the packet, folded by `app/team-packet.ts`. */
export interface PacketTeamFacts {
  shift: string
  /** where "since your last shift" begins */
  since: Date
  wakes: readonly { key: string; reason: string; kind: string; at: Date }[]
  shiftsToday: number
  /** shifts a member may begin in a day */
  cap: number
  wakesToday: { queued: number; folded: number; capped: number }
  /** list dollars of the week against the member's weekly budget; null: unread, or no budget */
  budget: { week: number; of: number } | null
  /** today's list dollars against the member's day allowance; null: unread, or no allowance */
  day: { today: number; of: number } | null
  /** why the member is parked now, weekly budget or day allowance; null: it is not */
  park: string | null
  /** open referrals to the member */
  referrals: readonly { key: string; from: string; about: string; ask: string; by: Date; overdue: boolean }[]
  /** each other member's last closing line */
  others: readonly PacketLine[]
  /** the member's own closing lines, newest first */
  own: readonly PacketLine[]
  /** the member's acts of 24 hours, newest first */
  acts: readonly { issue: string; act: string; at: Date; reversed: { by: string; at: Date } | null }[]
  /** notes of the owner and of his planning sessions, newest first */
  notes: readonly { at: Date; by: string; text: string }[]
}

interface PacketLine {
  member: string
  at: Date
  endState: string
  line: string
  issues: readonly string[]
}

export const stamp = (at: Date | string): string =>
  (typeof at === 'string' ? at : at.toISOString()).slice(5, 16).replace('T', ' ')

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

export interface Repos {
  /** the repo's name as the packet may print it; null: no repo */
  name(repo: string | null): string
  /** whether words of this repo may be printed; a thing with no repo may be about a work repo */
  open(repo: string | null): boolean
}

export const reposOf = (open: readonly OpenProject[]): Repos => ({
  name: (repo) => (repo === null ? 'no repo' : isWorkRepo(repo, open) ? REDACTED_REPO : repo),
  open: (repo) => repo !== null && !isWorkRepo(repo, open),
})

export function wakeSection(team: PacketTeamFacts): string[] {
  const { queued, folded, capped } = team.wakesToday
  const budget = team.budget
    ? `${team.budget.week.toFixed(2)} of ${team.budget.of} list dollars this week`
    : 'not measured'
  const day = team.day ? `; day allowance used: ${team.day.today.toFixed(2)} of ${team.day.of} list dollars today` : ''
  return [
    `- shift ${team.shift}; shifts today ${team.shiftsToday} of ${team.cap}; wakes today ${queued} queued, ${folded} folded, ${capped} capped; budget used: ${budget}${day}`,
    ...(team.park ? [`- parked: ${team.park}`] : []),
    ...team.wakes.map((wake) => `- ${oneLine(wake.reason)} (\`${wake.key}\`, ${wake.kind} ${stamp(wake.at)})`),
  ]
}

const IssueRow = z.object({ id: z.string(), repo: z.string(), state: z.string() })

/**
 * Every number in a member's words, read as an Issue: no list of spellings (`#35`, `issue-35`, `35`) can be complete, so a
 * count or a date that happens to be a work Issue's number withholds the words too. It fails closed.
 */
const numberedIn = (text: string): string[] => (text.match(/[0-9]+/g) ?? []).map((digits) => `issue_${Number(digits)}`)

/** The Issues the team record names, each with its repo and state. */
export async function namedIssues(sql: SQL, team: PacketTeamFacts): Promise<Map<string, z.infer<typeof IssueRow>>> {
  const ids = [
    ...new Set([
      ...team.acts.map((act) => act.issue),
      ...[...team.own, ...team.others].flatMap((line) => numberedIn(`${line.line} ${line.issues.join(' ')}`)),
      ...team.referrals.flatMap((referral) => numberedIn(`${referral.about} ${referral.ask}`)),
    ]),
  ]
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`SELECT id, repo, state FROM factory.issues WHERE id IN ${sql(ids)}`
  return new Map(rows.map((raw) => IssueRow.parse(raw)).map((row) => [row.id, row] as const))
}

const RepoName = z.object({ repo: z.string() })

/**
 * The names of the work repos the factory knows, as a member could write one: the name, and a path's last part. A work
 * repo named like a common word withholds more lines than it must: it fails closed.
 */
export async function workNames(sql: SQL, repos: Repos): Promise<RegExp | null> {
  const rows: unknown[] = await sql`
    SELECT name AS repo FROM factory.planning_projects
    UNION SELECT repo FROM factory.planning_projects
    UNION SELECT repo FROM factory.issues`
  const names = rows.flatMap((raw) => {
    const { repo } = RepoName.parse(raw)
    if (repos.open(repo)) return []
    return [repo, repo.split('/').at(-1) ?? '']
      .filter((name) => name !== '')
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  })
  return names.length > 0 ? new RegExp(`(?<![\\w-])(?:${names.join('|')})(?![\\w-])`, 'i') : null
}

export const WITHHELD = '(words withheld: it names work in a private repository)'

export function teamSections(
  team: PacketTeamFacts,
  issues: ReadonlyMap<string, z.infer<typeof IssueRow>>,
  repos: Repos,
  named: RegExp | null,
): { team: string[]; acts: string[]; notes: string[] } {
  /** A member's words about a work Issue or a work repo stay out: they may repeat what is said there. */
  const words = (text: string): string | null => {
    const hidden = numberedIn(text).some((id) => {
      const issue = issues.get(id)
      return issue !== undefined && !repos.open(issue.repo)
    })
    return hidden || named?.test(text) ? WITHHELD : null
  }
  const line = (of: PacketLine): string => {
    const listed = of.issues.flatMap(numberedIn).filter((id) => issues.has(id))
    return `${stamp(of.at)} ${of.endState}: ${words(`${of.line} ${of.issues.join(' ')}`) ?? oneLine(of.line)}${listed.length > 0 ? ` [${listed.join(', ')}]` : ''}`
  }
  return {
    team: [
      ...team.referrals.map((referral) => {
        const said = words(`${referral.about} ${referral.ask}`)
        return `- referral \`${referral.key}\` from ${referral.from}, by ${stamp(referral.by)}${referral.overdue ? ' (overdue)' : ''}: ${said ?? `${oneLine(referral.about)}: ${oneLine(referral.ask)}`}`
      }),
      ...team.others.map((other) => `- ${other.member}, last: ${line(other)}`),
      ...team.own.map((own) => `- you: ${line(own)}`),
    ],
    acts: team.acts.map((act) => {
      const issue = issues.get(act.issue)
      const outcome = act.reversed
        ? `reversed by ${act.reversed.by} ${stamp(act.reversed.at)}`
        : issue?.state === 'closed'
          ? 'stood'
          : 'pending'
      return `- ${stamp(act.at)} ${act.act} ${act.issue}${issue ? ` ${repos.name(issue.repo)}` : ''}: ${outcome}`
    }),
    notes: team.notes.map((note) => `- ${stamp(note.at)} ${note.by}:\n  ${note.text.replaceAll('\n', '\n  ')}`),
  }
}
