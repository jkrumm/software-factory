import type { SQL } from 'bun'
import * as z from 'zod'
import {
  ARTIFACT_FORMATS,
  type Matter,
  plainAct,
  plainText,
  portalPlace,
  type Question,
  YOURS_GROUPS,
  YOURS_KINDS,
  type YoursGroup,
  type YoursModel,
  WHEN_PATTERN,
} from '@software-factory/contract'
import type { BlobStore } from '../domains/checkpoints/ports.ts'
import { atMacbook } from '../kernel/at-macbook.ts'
import { readableText } from '../kernel/readable-text.ts'
import type { IssueId } from '../kernel/ids.ts'
import { postgresLaterStore } from '../adapters/postgres/later-store.ts'
import { openQuestion } from './chats.ts'
import { openingOf } from './plain.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { joinByThing, latestRest, type LaterMatter, restsOn } from '../kernel/matter-groups.ts'
import type { ScopedNeed, ScopedNeeds } from './needs.ts'
import { questionsById } from './questions.ts'

/**
 * The owner's list as matters (`GET /v1/yours`), made from what `readNeeds` read: the one count and the one sentence every
 * screen prints. Owner-facing only: the policy keeps the read token off the route, so nothing is redacted here.
 */

export type { BlobStore }

/** Reading speed, an estimate: the sentence says "about". */
const WORDS_A_MINUTE = 220
/** A desk loop pass older than this leaves the list unchecked. */
const BLIND_MS = 30 * 60_000

type Kind = (typeof YOURS_KINDS)[number]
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
  if (atMacbook(item.need ?? null, item.host)) return 'macbook'
  if (item.host === 'iphone') return 'hands'
  if (item.host === 'portal') return 'here'
  return item.need === 'hands' ? 'hands' : 'here'
}

const first = <T>(members: readonly Item[], of: (item: Item) => T | null | undefined): T | null => {
  for (const item of members) {
    const value = of(item)
    if (value !== null && value !== undefined) return value
  }
  return null
}

/**
 * A row's words without the time `read needs` writes into them: a matter carries its end as
 * `endsAt`, and each screen says it in the owner's own zone.
 */
const TIMED = new RegExp(String.raw` \(due since [^)]*\)| (?:(?:on|from|since) )?${WHEN_PATTERN}`, 'g')
const untimed = (words: string | null): string | null => words?.replace(TIMED, '') ?? null

const endOf = (item: Item, now: Date): { at: string; what: string | null } | null => {
  // a comment ask keeps its date until he opens the document: once passed, nothing more is coming
  if (item.kind === 'comment' && item.defaultAt !== null && Date.parse(item.defaultAt) <= now.getTime()) return null
  if (item.defaultAt !== null) return { at: item.defaultAt, what: untimed(item.doThis.ends) }
  const expires = item.closing?.expiresAt
  return expires ? { at: expires, what: 'The request expires and is closed.' } : null
}

function ifLeft(item: Item): string | null {
  // the card's words stay as written: a date in them may be the only place it is said
  if (item.kind === 'errand') return item.card?.ifHeLeavesIt ?? null
  if (item.kind === 'gate') return untimed(item.summary)
  if (item.doThis.ends !== null) return untimed(item.doThis.ends)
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

/** The Issues a matter is about: its items' own and those joined to them. */
const aboutOf = (members: readonly Item[]): string[] => [
  ...new Set(members.flatMap((one) => [...(one.issue ? [one.issue] : []), ...(one.joinedIssues ?? [])])),
]

function matterOf(
  members: readonly [Item, ...Item[]],
  words: ReadonlyMap<string, number>,
  now: Date,
  questions: ReadonlyMap<string, Question> = new Map(),
): Matter & { since: string } {
  const [item] = members
  const question = members.flatMap((one) => questions.get(one.id) ?? [])[0]
  const end = members.flatMap((one) => endOf(one, now) ?? []).toSorted((a, b) => a.at.localeCompare(b.at))[0]
  // one act: a member that names a place says where it is done, else the one that carries the command
  const placed =
    members.find((one) => one.host !== null && one.host !== 'any') ??
    members.find((one) => one.command !== null) ??
    item
  const issues = [...new Set(members.flatMap((one) => one.holds.issues))]
  const checks = members.map((one) => one.closing?.checks ?? 'none')
  const product = first(members, (one) => one.product)
  const carded = members.find((one) => one.card?.steps)
  const atEnd = plainText(end?.what ?? null)
  // the sentences around the steps are ones he can read: a machine's stay under "The whole text" (`plain-words.ts`)
  const said = members
    .flatMap((one) => one.exchange ?? [])
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .flatMap((line) => {
      const words = plainText(line.words)
      return words === null ? [] : [{ ...line, words }]
    })
  return {
    since: item.since,
    id: item.id,
    ids: members.map((one) => one.id),
    kind: item.kind,
    act: plainAct(item.kind === 'errand' ? item.title : `${VERBS[item.kind]}: ${item.title}`, product),
    product,
    ...(item.kind === 'decision' && item.covers !== undefined ? { covers: item.covers } : {}),
    asked: members.map((one) => one.since).toSorted()[0] ?? item.since,
    need: members.find((one) => one.need === 'approval')?.need ?? first(members, (one) => one.need),
    // an approval's command runs on the mini at his Approve: no step to do by hand
    command: placed.kind === 'errand' && placed.need !== 'approval' ? placed.command : null,
    said,
    minutes: minutesOf(members, words),
    group: groupOf(placed),
    place:
      placed.doThis.machine === 'portal'
        ? portalPlace([...(carded?.card?.steps ?? []), ...members.map((one) => one.title)])
        : placed.doThis.where,
    whyYou: plainText(item.kind === 'errand' ? first(members, (one) => one.card?.whyHim) : item.judge),
    ifYouLeave: plainText(first(members, ifLeft)),
    // a card's own steps only: the general sentences of `read needs` name buttons this page does not have
    // a step is what he does: it is shown as written, an address, a path or a command in it included
    steps: carded?.card?.steps ?? [],
    stepsWritten: carded?.card?.from.steps === 'screen',
    doneMeans: plainText(first(members, (one) => one.card?.doneWhen)),
    checks: checks.includes('doneWhen') ? 'doneWhen' : checks.includes('check') ? 'check' : 'none',
    endsAt: end?.at ?? null,
    atEnd,
    holds: { issues, rows: Math.max(...members.map((one) => one.holds.rows)) },
    about: aboutOf(members),
    ...(question ? { question } : {}),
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

/** The sum of the known minutes and how many matters have none. */
const tally = (matters: readonly Matter[]): { minutes: number; unknown: number } => ({
  minutes: matters.reduce((sum, matter) => sum + (matter.minutes ?? 0), 0),
  unknown: matters.filter((matter) => matter.minutes === null).length,
})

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

/** His matters as `matter later` needs them: the ids of each, the Issues to tell and the default that does not wait. */
export function laterMatters(needs: ScopedNeeds): LaterMatter[] {
  return joinByThing(needs.items.filter(isYours)).map((members) => {
    const taken = members.flatMap((one) =>
      (one.kind === 'decision' || one.kind === 'gate') && one.defaultAt !== null && one.defaultAnswer
        ? [{ answer: one.defaultAnswer, at: new Date(one.defaultAt) }]
        : [],
    )[0]
    return {
      ids: members.map((one) => one.id),
      members,
      issues: aboutOf(members) as IssueId[],
      taken: taken ?? null,
    }
  })
}

/** What a held signal and a chat's question share: he answers them in the Console, and nothing else of them is kept. */
const bare = (id: string, asked: string) => ({
  id,
  ids: [id],
  minutes: 1,
  group: 'here' as const,
  place: 'In the Console',
  asked,
  need: null,
  command: null,
  said: [],
  steps: [],
  stepsWritten: false,
  doneMeans: null,
  checks: 'none' as const,
  endsAt: null,
  atEnd: null,
  holds: { issues: [], rows: 0 },
})

/** A signal the screen held: he lets it in or turns it away. */
const signalMatter = (item: ScopedNeed): Matter & { since: string } => ({
  ...bare(item.id, item.since),
  since: item.since,
  kind: 'held_signal',
  act: item.unrouted ? 'An alert reaches no repo' : 'A report from outside waits',
  product: item.product,
  text: item.title,
  whyYou: item.unrouted
    ? 'No repo is assigned to hear this monitor.'
    : 'A stranger wrote it, and no agent acts on it unless you let it in.',
  ifYouLeave: item.unrouted ? 'The alert stays unfiled.' : 'Nobody looks at it.',
  about: item.issue ? [item.issue] : [],
})

const ChatAsk = z.object({
  thread: z.number(),
  title: z.string().nullable(),
  product: z.string().nullable(),
  n: z.coerce.number(),
  text: z.string(),
  stored_at: z.date(),
})

/** The open chats that ask him in their own words (`read/chats.ts` `openQuestion`); a work item's asks stand as its own matter. */
async function chatMatters(sql: SQL, productsFile: unknown): Promise<(Matter & { since: string })[]> {
  const rows: unknown[] = await sql`
    SELECT t.thread, t.title, t.product, q.n, q.text, q.stored_at
    FROM factory.threads t
    JOIN LATERAL (${openQuestion(sql)}) q ON true
    WHERE t.ended_at IS NULL`
  if (rows.length === 0) return []
  const products = productsOf(productsFile, { order: [], of: () => 'Other' }, await loadProjects(sql))
  return rows.map((raw) => {
    const row = ChatAsk.parse(raw)
    const at = row.stored_at.toISOString()
    return {
      ...bare(`chat_${row.thread}_${row.n}`, at),
      since: at,
      kind: 'chat' as const,
      thread: row.thread,
      act: openingOf(row.text) || 'A chat asks you',
      product: row.product === null ? null : (products.named(row.product) ?? row.product),
      text: row.title ?? 'A chat',
      whyYou: null,
      ifYouLeave: 'The chat waits for your answer.',
      about: [],
    }
  })
}

export async function readYours(
  sql: SQL,
  needs: ScopedNeeds,
  blobs: BlobStore | undefined,
  /** `config/products.json` as read: names the product of a chat */
  productsFile?: unknown,
): Promise<YoursModel> {
  const items = needs.items.filter(isYours)
  const words = await wordCounts(
    sql,
    blobs,
    items.filter((item) => item.kind === 'review' || item.kind === 'comment').map((item) => item.id),
  )
  const endOrder = (a: string | null, b: string | null): number =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b)
  const weight = (matter: Matter): number => matter.holds.issues.length + matter.holds.rows
  const questions = await questionsById(
    sql,
    items.flatMap((item) => (item.kind === 'decision' ? item.id : [])),
  )
  const rests = await postgresLaterStore(sql).open(needs.at)
  const groups = joinByThing(items)
  const membersOf = new Map(groups.flatMap((members) => members.map((one) => [one.id, members] as const)))
  const signals = needs.items.filter((item) => item.kind === 'held_signal').map(signalMatter)
  const listed = [
    ...groups.map((members) => matterOf(members as [Item, ...Item[]], words, needs.at, questions)),
    ...signals,
    ...(await chatMatters(sql, productsFile)),
  ]
    .toSorted(
      (a, b) =>
        YOURS_GROUPS.indexOf(a.group) - YOURS_GROUPS.indexOf(b.group) ||
        endOrder(a.endsAt, b.endsAt) ||
        weight(b) - weight(a) ||
        a.since.localeCompare(b.since),
    )
    .map(({ since: _since, ...matter }) => matter)
  // what he put off is not counted: it stands in `later` with the time or the sign that brings it back
  const matters: Matter[] = []
  const later: YoursModel['later'] = []
  for (const matter of listed) {
    const rest = latestRest(restsOn(membersOf.get(matter.ids[0] ?? '') ?? [], rests))
    if (rest) later.push({ ...matter, until: rest.until?.toISOString() ?? null, sign: rest.sign, words: rest.words })
    else matters.push(matter)
  }
  const { minutes, unknown } = tally(matters)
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
    later,
  }
}
