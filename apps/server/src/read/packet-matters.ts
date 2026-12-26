import type { NeedItem } from '@software-factory/contract'
import { YOURS_KINDS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { oneLine, type Repos, stamp } from './packet-team.ts'
import { plain } from './words.ts'

/**
 * The open matters of the owner as the Queue Manager reads them, oldest first: what each asks, its check and what that
 * said, its command, who waits, how often a look listed it and whether another open one has the same thing. Intake
 * stands below. A work repo's item, and one with no repo (it may be about one), gives ids and facts and no words.
 */

const Errand = z.object({
  id: z.string(),
  command: z.string().nullable(),
  check_command: z.string().nullable(),
  done_when: z.string().nullable(),
  check_note: z.string().nullable(),
  check_at: z.date().nullable(),
  thing: z.string().nullable(),
  about: z.string().nullable(),
})
type Errand = z.infer<typeof Errand>

const isYours = (item: NeedItem): boolean => (YOURS_KINDS as readonly string[]).includes(item.kind)

const AtRow = z.object({ at: z.date() })

/** When each look at the matters was queued: how often a matter was listed is how many came after it. */
async function lookTimes(sql: SQL): Promise<Date[]> {
  const rows: unknown[] = await sql`
    SELECT at FROM factory.team_events
    WHERE member = 'queue-manager' AND kind IN ('wake_queued', 'wake_folded') AND payload->>'wake' LIKE 'matters:%'`
  return rows.map((raw) => AtRow.parse(raw).at)
}

async function errandsOf(sql: SQL, ids: readonly string[]): Promise<Map<string, Errand>> {
  if (ids.length === 0) return new Map()
  const rows: unknown[] = await sql`
    SELECT id, command, check_command, done_when, check_note, check_at, thing, about
    FROM factory.errands WHERE id IN ${sql(ids)}`
  return new Map(rows.map((raw) => Errand.parse(raw)).map((row) => [row.id, row] as const))
}

/** The other open Errands about the same thing, or with the same `--about` words. */
function sameAs(errand: Errand, open: readonly Errand[]): string[] {
  return open
    .filter(
      (other) =>
        other.id !== errand.id &&
        ((errand.thing !== null && other.thing === errand.thing) ||
          (errand.about !== null && other.about === errand.about)),
    )
    .map((other) => other.id)
}

function checkWords(errand: Errand): string {
  const check = errand.done_when ?? errand.check_command
  if (check === null) return 'check: none'
  const said = errand.check_at
    ? `, ${stamp(errand.check_at)} said ${plain(errand.check_note ?? 'nothing', 120)}`
    : ', never ran'
  return `${errand.done_when === null ? 'check (still needed while it exits 0)' : 'done when'}: \`${plain(check, 120)}\`${said}`
}

function matterEntry(
  item: NeedItem,
  facts: { errand: Errand | undefined; open: readonly Errand[]; looks: number; repos: Repos },
): string {
  const { errand, open, looks, repos } = facts
  const words = !item.redacted && repos.open(item.repo)
  const waiting = [item.issue, ...item.joinedIssues].filter((issue) => issue !== null)
  const same = errand ? sameAs(errand, open) : []
  const head = [
    `- ${item.kind} ${item.id}`,
    item.repo ? repos.name(item.repo) : '',
    words ? `: ${oneLine(item.title)}` : '',
  ]
    .filter(Boolean)
    .join(' ')
  const lines = [
    [
      `since ${stamp(item.since)}`,
      `waits: ${waiting.length > 0 ? waiting.join(', ') : 'no Issue'}`,
      `looked at ${looks}x`,
      item.defaultAt ? `default at ${stamp(item.defaultAt)}` : null,
      same.length > 0 ? `same thing as ${same.join(', ')}` : null,
    ]
      .filter(Boolean)
      .join('; '),
    errand && words ? checkWords(errand) : null,
    errand?.command && words ? `command: \`${plain(errand.command, 160)}\`` : null,
  ].filter(Boolean)
  return [head, ...lines.map((line) => `  ${line}`)].join('\n')
}

/** Section 5: the open matters, then intake. */
export async function mattersSection(
  sql: SQL,
  items: readonly NeedItem[],
  repos: Repos,
  intakeLine: (item: NeedItem) => string,
): Promise<string[]> {
  const matters = items.filter(isYours).toSorted((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id))
  const intake = items.filter((item) => !isYours(item))
  const errands = await errandsOf(
    sql,
    matters.filter((item) => item.kind === 'errand').map((item) => item.id),
  )
  const looks = await lookTimes(sql)
  const open = [...errands.values()]
  return [
    `- ${matters.length} open matters, ${intake.length} in intake`,
    ...matters.map((item) =>
      matterEntry(item, {
        errand: errands.get(item.id),
        open,
        looks: looks.filter((at) => at.getTime() >= Date.parse(item.since)).length,
        repos,
      }),
    ),
    ...intake.map(intakeLine),
  ]
}
