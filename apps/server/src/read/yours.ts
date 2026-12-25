import type { SQL } from 'bun'
import * as z from 'zod'
import {
  ARTIFACT_FORMATS,
  type Matter,
  YOURS_GROUPS,
  YOURS_KINDS,
  type YoursGroup,
  type YoursModel,
} from '@software-factory/contract'
import type { BlobStore } from '../domains/checkpoints/ports.ts'
import { readableText } from '../kernel/readable-text.ts'
import { differentCommands } from '../kernel/same-command.ts'
import type { ScopedNeed, ScopedNeeds } from './needs.ts'

/**
 * The owner's list as matters (`GET /v1/yours`), made from what `readNeeds` read: the one count and the one sentence every
 * screen prints. Owner-facing only: the policy keeps the read token off the route, so nothing is redacted here.
 */

export type { BlobStore }

/** Reading speed, an estimate: the sentence says "about". */
const WORDS_A_MINUTE = 220
/** A desk loop pass older than this leaves the list unchecked. */
const BLIND_MS = 30 * 60_000

type Kind = Matter['kind']
type Item = ScopedNeed & { kind: Kind }
const isYours = (item: ScopedNeed): item is Item => (YOURS_KINDS as readonly string[]).includes(item.kind)

const VERBS: Record<Exclude<Kind, 'errand'>, string> = {
  decision: 'Decide',
  review: 'Review',
  comment: 'Comment on',
  gate: 'Answer',
}

function groupOf(item: Item): YoursGroup {
  if (item.kind !== 'errand' || item.need === 'approval') return 'here'
  if (item.need === 'secret' || item.need === 'place' || item.host === 'macbook') return 'macbook'
  if (item.host === 'iphone') return 'hands'
  if (item.host === 'portal') return 'here'
  return item.need === 'hands' ? 'hands' : 'here'
}

/** Open Errands with the same need and thing are one matter, unless their commands differ: his hands would run only one. */
function joined(items: readonly Item[]): Item[][] {
  const out: Item[][] = []
  const byThing = new Map<string, Item[][]>()
  // oldest first, so a matter is named by its oldest item
  for (const item of items.toSorted((a, b) => a.since.localeCompare(b.since) || a.id.localeCompare(b.id))) {
    if (item.kind !== 'errand' || item.thing === undefined) {
      out.push([item])
      continue
    }
    const key = `${item.need ?? ''}|${item.thing}`
    const same = byThing.get(key) ?? []
    const group = same.find((members) => members.every((one) => !differentCommands(one.command, item.command)))
    if (group) group.push(item)
    else {
      const started = [item]
      byThing.set(key, [...same, started])
      out.push(started)
    }
  }
  return out
}

const first = <T>(members: readonly Item[], of: (item: Item) => T | null | undefined): T | null => {
  for (const item of members) {
    const value = of(item)
    if (value !== null && value !== undefined) return value
  }
  return null
}

const endOf = (item: Item, now: Date): { at: string; what: string | null } | null => {
  // a comment ask keeps its date until he opens the document: once passed, nothing more is coming
  if (item.kind === 'comment' && item.defaultAt !== null && Date.parse(item.defaultAt) <= now.getTime()) return null
  if (item.defaultAt !== null) return { at: item.defaultAt, what: item.doThis.ends }
  const expires = item.closing?.expiresAt
  return expires ? { at: expires, what: 'The request expires and is closed.' } : null
}

function ifLeft(item: Item): string | null {
  if (item.kind === 'errand') return item.card?.ifHeLeavesIt ?? null
  if (item.kind === 'gate') return item.summary
  if (item.doThis.ends !== null) return item.doThis.ends
  return item.kind === 'comment' ? null : 'Its Issue waits until you answer.'
}

function minutesOf(members: readonly [Item, ...Item[]], words: ReadonlyMap<string, number>): number | null {
  const [item] = members
  if (item.kind === 'decision' || item.kind === 'gate') return 1
  if (item.kind === 'review' || item.kind === 'comment') {
    const count = words.get(item.id)
    return count === undefined ? null : Math.max(1, Math.round(count / WORDS_A_MINUTE))
  }
  // one act for one thing: the longest said, not the sum
  const said = members.flatMap((one) => one.card?.minutes ?? [])
  return said.length === 0 ? null : Math.max(...said)
}

function matterOf(
  members: readonly [Item, ...Item[]],
  words: ReadonlyMap<string, number>,
  now: Date,
): Matter & { since: string } {
  const [item] = members
  const end = members.flatMap((one) => endOf(one, now) ?? []).toSorted((a, b) => a.at.localeCompare(b.at))[0]
  // one act: a member that names a place says where it is done, else the one that carries the command
  const placed =
    members.find((one) => one.host !== null && one.host !== 'any') ??
    members.find((one) => one.command !== null) ??
    item
  const issues = [...new Set(members.flatMap((one) => one.holds.issues))]
  const checks = members.map((one) => one.closing?.checks ?? 'none')
  return {
    since: item.since,
    id: item.id,
    ids: members.map((one) => one.id),
    kind: item.kind,
    act: item.kind === 'errand' ? item.title : `${VERBS[item.kind]}: ${item.title}`,
    product: first(members, (one) => one.product),
    minutes: minutesOf(members, words),
    group: groupOf(placed),
    place: placed.doThis.where,
    whyYou: item.kind === 'errand' ? first(members, (one) => one.card?.whyHim) : item.judge,
    ifYouLeave: first(members, ifLeft),
    // as `read needs` words them: it marks steps the factory wrote. Else the steps of the member that says where
    steps: (members.find((one) => one.card?.steps) ?? placed).doThis.steps,
    doneMeans: first(members, (one) => one.card?.doneWhen),
    checks: checks.includes('doneWhen') ? 'doneWhen' : checks.includes('check') ? 'check' : 'none',
    endsAt: end?.at ?? null,
    atEnd: end?.what ?? null,
    holds: { issues, rows: Math.max(...members.map((one) => one.holds.rows)) },
  }
}

const NUMBERS = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
]
const numberWord = (n: number): string => NUMBERS[n] ?? String(n)

function sentenceOf(count: number, minutes: number, unknown: number): string {
  if (count === 0) return 'Nothing is yours'
  const things = `${numberWord(count)} ${count === 1 ? 'thing' : 'things'}`
  const parts = [things.charAt(0).toUpperCase() + things.slice(1)]
  if (unknown < count) parts.push(`about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`)
  if (unknown > 0) parts.push(`${numberWord(unknown)} without a time`)
  return parts.join(', ')
}

/** The words of a text as a person reads it. */
const wordsIn = (content: string, format: (typeof ARTIFACT_FORMATS)[number]): number =>
  readableText(content, format)
    .split(' ')
    .filter((word) => word !== '').length

const RevisionRow = z.object({ artifact_id: z.string(), blob: z.string(), format: z.enum(ARTIFACT_FORMATS) })

/** The words of the newest revision of each artifact; one that cannot be read is absent, so its matter has no time. */
async function wordCounts(
  sql: SQL,
  blobs: BlobStore | undefined,
  ids: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!blobs || ids.length === 0) return out
  const rows: unknown[] = await sql`
    SELECT DISTINCT ON (r.artifact_id) r.artifact_id, r.blob, a.format
    FROM factory.artifact_revisions r JOIN factory.artifacts a ON a.id = r.artifact_id
    WHERE r.artifact_id IN ${sql(ids)} ORDER BY r.artifact_id, r.n DESC`
  await Promise.all(
    rows.map(async (raw) => {
      const row = RevisionRow.parse(raw)
      // a view is a JSON spec of figures, not prose: its words say nothing about the reading, so it has no time
      if (row.format === 'view') return
      const content = await blobs.get(row.blob)
      if (content.ok) out.set(row.artifact_id, wordsIn(content.value, row.format))
    }),
  )
  return out
}

const DeskRow = z.object({ last_ok_at: z.date().nullable() })

/** When the desk loop last worked; null before its first pass that ended ok. */
async function deskWorkedAt(sql: SQL): Promise<Date | null> {
  const rows: unknown[] = await sql`SELECT last_ok_at FROM factory.loop_passes WHERE loop = 'desk'`
  return rows[0] === undefined ? null : DeskRow.parse(rows[0]).last_ok_at
}

export async function readYours(sql: SQL, needs: ScopedNeeds, blobs: BlobStore | undefined): Promise<YoursModel> {
  const items = needs.items.filter(isYours)
  const words = await wordCounts(
    sql,
    blobs,
    items.filter((item) => item.kind === 'review' || item.kind === 'comment').map((item) => item.id),
  )
  const endOrder = (a: string | null, b: string | null): number =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b)
  const weight = (matter: Matter): number => matter.holds.issues.length + matter.holds.rows
  const matters = joined(items)
    .map((members) => matterOf(members as [Item, ...Item[]], words, needs.at))
    .toSorted(
      (a, b) =>
        YOURS_GROUPS.indexOf(a.group) - YOURS_GROUPS.indexOf(b.group) ||
        endOrder(a.endsAt, b.endsAt) ||
        weight(b) - weight(a) ||
        a.since.localeCompare(b.since),
    )
    .map(({ since: _since, ...matter }) => matter)
  const minutes = matters.reduce((sum, matter) => sum + (matter.minutes ?? 0), 0)
  const unknown = matters.filter((matter) => matter.minutes === null).length
  const [next] = matters
    .flatMap(({ id, act, endsAt }) => (endsAt === null ? [] : [{ id, act, endsAt }]))
    .toSorted((a, b) => a.endsAt.localeCompare(b.endsAt))
  const desk = await deskWorkedAt(sql)
  const blind =
    desk !== null &&
    needs.at.getTime() - desk.getTime() > BLIND_MS &&
    matters.some((matter) => matter.checks !== 'none')
  return {
    asOf: needs.at.toISOString(),
    blindSince: blind ? desk.toISOString() : null,
    head: {
      count: matters.length,
      minutes,
      unknown,
      next: next ?? null,
      sentence: sentenceOf(matters.length, minutes, unknown),
    },
    matters,
    intake: needs.items.length - items.length,
  }
}
