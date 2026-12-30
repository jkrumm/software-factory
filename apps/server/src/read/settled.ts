// Settled without you: what ended without the owner's answer in the last days, with its proof and one way back. Derived
// from the records at each read, with no table of its own. Each source is one function in SOURCES; choices noted on ships,
// repeats that were joined and Issues filed count nowhere. Owner-facing only: the policy keeps the read token off.

import {
  DECISION_LIMITS,
  GateOption,
  isCureLimit,
  limitNowWords,
  parseCure,
  plainAct,
  plainText,
  type SeenBy,
  SETTLED_MAX_ENTRIES,
  type SettledBack,
  type Answerer,
  type SettledEntry,
  type SettledModel,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { issueNumber, type IssueId } from '../kernel/ids.ts'
import { saysOpenNote } from '../kernel/run.ts'
import { watched } from '../kernel/watched.ts'
import { STATUS_AFTER, type PlanEventKind, PLAN_EVENT_KINDS } from '../kernel/plan-status.ts'
import { boundedRead } from './bounded.ts'
import { loadProjects } from './project-page.ts'
import { productsOf } from './products.ts'
import { seenOf } from './ship-split.ts'
import { plain } from './words.ts'

const DAY_MS = 24 * 3_600_000
/** Who sees a change that he need not look at: no person does. */
const UNNOTICED: ReadonlySet<SeenBy | undefined> = new Set<SeenBy>(['agents', 'nobody'])
const TIMEOUT_MS = 5_000
/** Errands of one thing that ended this close together are one entry. */
const TOGETHER_MS = 10 * 60_000
const PROOF_MAX = 200

interface Context {
  tx: SQL
  from: Date
  now: Date
  product: (repo: string | null) => string | null
}
/** An entry before who notices it is read. */
type Found = Omit<SettledEntry, 'technical'> & {
  answerer: Answerer
  /** the Issues of its changes, empty where one has none; null: nobody notices it, whatever they are */
  changes: readonly string[] | null
}
type Source = (context: Context) => Promise<Found[]>

/** The Issues of a group of records; empty where one of them names none, as who notices that one is not said. */
const changesOf = (ids: readonly (string | null)[]): string[] =>
  ids.every((id) => id !== null) ? ids.filter((id) => id !== null) : []

const proofOf = (...said: (string | null | undefined)[]): string | null => {
  for (const one of said) {
    const readable = plainText(one?.trim() || null)
    if (readable !== null) return plain(readable, PROOF_MAX)
  }
  return null
}

/** Ends a sentence that has no end, so what follows it reads as its own. */
const sentence = (words: string): string => (/[.!?…]$/.test(words) ? words : `${words}.`)

const COUNT_WORDS = ['', '', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
const countWord = (n: number): string => COUNT_WORDS[n] ?? String(n)

/** Who closed a matter, as he says it; null: the owner, or nobody who settled it for him. */
/**
 * What a chat's agent did on a message of his is his, not settled without him: its reason starts "message <n>: ", and on an
 * Errand it closed for him the stored note starts "confirmed by message <n>: " (`app/checkpoints.ts`).
 */
const ON_HIS_MESSAGE = '^(confirmed by )?message [1-9][0-9]*: '
const onHisMessage = new RegExp(ON_HIS_MESSAGE)

function closerWords(by: string): string | null {
  if (by === 'check') return 'its check'
  if (by === 'judge') return 'the still-needed check'
  if (by === 'lead') return 'its lead'
  if (by === 'team:queue-manager') return 'the Queue Manager'
  if (by.startsWith('team:')) return 'the team'
  return by.startsWith('thread:') ? 'the agent of a chat' : null
}

const ErrandRow = z.object({
  id: z.string(),
  summary: z.string(),
  thing: z.string().nullable(),
  done_at: z.date(),
  closed_by: z.string(),
  done_note: z.string().nullable(),
  check_note: z.string().nullable(),
  issue_id: z.string().nullable(),
  repo: z.string().nullable(),
  plan: z.string().nullable(),
  expires_at: z.date().nullable(),
  returned: z.string().nullable(),
})

/** A matter that was on his list and ended without his answer: by its check, its lead, a member or a chat's agent. */
const matters: Source = async ({ tx, from, now, product }) => {
  const found: unknown[] = await tx`
    SELECT r.id, r.summary, r.thing, r.done_at, r.closed_by, r.done_note, r.check_note, r.issue_id,
      COALESCE(i.repo, r.ask_repo) AS repo, COALESCE(i.plan, r.ask_repo || '/' || r.ask_plan) AS plan, r.expires_at,
      (SELECT n.id FROM factory.errands n WHERE n.returns = r.id LIMIT 1) AS returned
    FROM factory.errands r LEFT JOIN factory.issues i ON i.id = r.issue_id
    WHERE r.done_at >= ${from} AND r.reached_owner_at IS NOT NULL AND r.closed_kind IN ('done', 'not_needed')
      AND r.closed_by IS NOT NULL
    ORDER BY r.done_at DESC, r.id DESC`
  const rows = found
    .map((raw) => ErrandRow.parse(raw))
    .filter((row) => closerWords(row.closed_by) !== null && !onHisMessage.test(row.done_note ?? ''))
  const groups: z.infer<typeof ErrandRow>[][] = []
  const open = new Map<string, z.infer<typeof ErrandRow>[]>()
  for (const row of rows) {
    const group = row.thing === null ? undefined : open.get(row.thing)
    const last = group?.at(-1)
    if (group && last && last.done_at.getTime() - row.done_at.getTime() <= TOGETHER_MS) group.push(row)
    else {
      const made = [row]
      groups.push(made)
      if (row.thing !== null) open.set(row.thing, made)
    }
  }
  return groups.map((group): Found => {
    const [head] = group as [z.infer<typeof ErrandRow>, ...z.infer<typeof ErrandRow>[]]
    const reopen = group.filter((row) => row.returned === null && (row.expires_at === null || row.expires_at > now))
    const act = sentence(plain(plainAct(head.summary, product(head.repo)), 200))
    return {
      id: head.id,
      kind: 'matter',
      product: product(head.repo),
      plan: head.plan,
      issue: head.issue_id,
      changes: changesOf(group.map((row) => row.issue_id)),
      at: head.done_at.toISOString(),
      words: group.length > 1 ? `${act} ${countWord(group.length)} requests closed.` : act,
      taken: null,
      answerer: head.closed_by === 'check' || head.closed_by === 'judge' ? 'check' : 'agent',
      proof: proofOf(
        ...group.flatMap((row) => [
          // a note from before the matter ended is no proof that it ended
          row.check_note !== null && saysOpenNote(row.check_note) ? null : row.check_note,
          row.done_note,
        ]),
      ),
      by: closerWords(head.closed_by) ?? '',
      since: null,
      back: reopen.length === 0 ? null : { kind: 'reopen', errands: reopen.map((row) => row.id) },
    }
  })
}

const DECIDED_BY: Readonly<Record<string, string>> = {
  policy: 'a rule, at once',
  judge: 'the Judge',
  default: 'the default, unanswered',
  permission: 'your standing word',
  orchestrator: 'the orchestrator',
}

/** Whose count a Decision is in; a default nobody answered is the proposed answer. */
const DECIDERS: Readonly<Record<string, Answerer>> = {
  policy: 'factory',
  judge: 'check',
  permission: 'word',
  orchestrator: 'agent',
}

const DecisionRow = z.object({
  id: z.string(),
  issue_id: z.string(),
  repo: z.string(),
  plan: z.string().nullable(),
  question: z.string(),
  options: z.array(z.object({ label: z.string() })),
  answer: z.string(),
  changed_to: z.string().nullable(),
  settled_by: z.string(),
  state: z.string().nullable(),
  wait: z.object({ reason: z.string().optional(), watching: z.boolean().optional() }).nullable(),
  checked: z.string(),
  answered_at: z.date(),
})

/** A Decision settled at once, by its default, under his standing word or by the orchestrator. */
const decisions: Source = async ({ tx, from, product }) => {
  const found: unknown[] = await tx`
    SELECT d.id, d.issue_id, d.repo, i.plan, i.state, i.wait, d.question, d.options, d.answer, d.changed_to, d.settled_by, d.checked, d.answered_at
    FROM factory.decisions d LEFT JOIN factory.issues i ON i.id = d.issue_id
    WHERE d.answered_at >= ${from} AND d.settled_by NOT IN ('owner', 'owner:hermes')
    ORDER BY d.answered_at DESC, d.id DESC`
  return found.map((raw): Found => {
    const row = DecisionRow.parse(raw)
    const others = row.options.map((option) => option.label).filter((label) => label !== row.answer)
    const held = row.changed_to ?? row.answer
    return {
      id: row.id,
      kind: 'decision',
      product: product(row.repo),
      plan: row.plan,
      issue: row.issue_id,
      changes: [row.issue_id],
      at: row.answered_at.toISOString(),
      words: sentence(plain(row.question, DECISION_LIMITS.question)),
      taken: `${row.changed_to === null ? 'Taken' : 'Changed to'}: ${sentence(plain(held, 80))}`,
      answerer: DECIDERS[row.settled_by] ?? 'answer',
      proof: proofOf(row.checked),
      by: DECIDED_BY[row.settled_by] ?? row.settled_by,
      since: null,
      back:
        row.changed_to === null && others.length > 0
          ? {
              kind: 'change',
              id: row.id,
              options: others,
              files: row.state === 'closed' || watched(row.state ?? '', row.wait),
            }
          : null,
    }
  })
}

const GateRow = z.object({
  id: z.coerce.number().int(),
  issue_id: z.string(),
  repo: z.string(),
  plan: z.string().nullable(),
  state: z.string(),
  ref: z.string(),
  outcome: z.string(),
  answers: z.array(GateOption).nullable(),
  defaulted_at: z.date(),
})

/** A default taken on an owner gate; his own answer later replaces it and takes it off. */
const gates: Source = async ({ tx, from, product }) => {
  const found: unknown[] = await tx`
    SELECT g.id, g.issue_id, i.repo, i.plan, i.state, g.ref, g.outcome, g.answers, g.defaulted_at
    FROM factory.planning_gates g JOIN factory.issues i ON i.id = g.issue_id
    WHERE g.kind = 'owner' AND g.answered_by = 'factory' AND g.defaulted_at >= ${from}
    ORDER BY g.defaulted_at DESC, g.id DESC`
  return found.map((raw): Found => {
    const row = GateRow.parse(raw)
    const others = (row.answers ?? []).map((option) => option.answer).filter((answer) => answer !== row.outcome)
    return {
      id: `gate_${row.id}`,
      kind: 'gate',
      product: product(row.repo),
      plan: row.plan,
      issue: row.issue_id,
      changes: [row.issue_id],
      at: row.defaulted_at.toISOString(),
      words: sentence(plain(row.ref, DECISION_LIMITS.question)),
      taken: `Taken: ${sentence(plain(row.outcome, 80))}`,
      answerer: 'answer',
      proof: null,
      by: 'the default, unanswered',
      since: null,
      back:
        row.state !== 'closed' && others.length > 0
          ? { kind: 'change', id: `gate_${row.id}`, options: others, files: false }
          : null,
    }
  })
}

const PlanPauseRow = z.object({
  id: z.string(),
  plan_id: z.string(),
  reason: z.string().nullable(),
  at: z.date(),
  chat: z.string().nullable(),
  plan_title: z.string().nullable(),
  latest: z.boolean(),
})
const IssuePauseRow = z.object({
  issue_id: z.string(),
  version: z.number().int(),
  repo: z.string(),
  plan: z.string().nullable(),
  title: z.string().nullable(),
  reason: z.string().nullable(),
  at: z.date(),
  chat: z.string().nullable(),
  holds: z.boolean(),
})

const chatName = (title: string | null): string => (title === null ? 'a chat' : `the chat ${plain(title, 60)}`)

/** A pause a chat's agent set on its own; one on a message of his is his. */
const pauses: Source = async ({ tx, from, product }) => {
  const ofPlans: unknown[] = await tx`
    SELECT e.id::text, e.plan_id, e.reason, e.at, t.title AS chat, p.title AS plan_title,
      NOT EXISTS (SELECT 1 FROM factory.plan_events l WHERE l.plan_id = e.plan_id AND l.id > e.id AND l.kind <> 'ranked') AS latest
    FROM factory.plan_events e LEFT JOIN factory.threads t ON e.actor = 'thread:' || t.thread
    LEFT JOIN factory.plans p ON p.id = e.plan_id
    WHERE e.kind = 'paused' AND e.actor LIKE 'thread:%' AND e.at >= ${from} AND COALESCE(e.reason, '') !~ ${ON_HIS_MESSAGE}
    ORDER BY e.at DESC, e.id DESC`
  const ofIssues: unknown[] = await tx`
    SELECT e.issue_id, e.version, i.repo, i.plan, f.payload->>'title' AS title, e.payload->>'reason' AS reason, e.at, t.title AS chat,
      COALESCE(i.state = 'waiting' AND i.wait_reason = 'paused' AND (
        SELECT (x.wait->>'since')::int FROM factory.issue_events x
        WHERE x.issue_id = i.id AND x.result = 'applied' ORDER BY x.version DESC LIMIT 1) = e.version, false) AS holds
    FROM factory.issue_events e
    JOIN factory.issues i ON i.id = e.issue_id
    JOIN factory.issue_events f ON f.issue_id = e.issue_id AND f.kind = 'filed' AND f.version = 1
    LEFT JOIN factory.threads t ON e.actor = 'thread:' || t.thread
    WHERE e.kind = 'paused' AND e.result = 'applied' AND e.actor LIKE 'thread:%' AND e.at >= ${from}
      AND COALESCE(e.payload->>'reason', '') !~ ${ON_HIS_MESSAGE}
    ORDER BY e.at DESC, e.issue_id DESC`
  return [
    ...ofPlans.map((raw): Found => {
      const row = PlanPauseRow.parse(raw)
      const [project = '', ...plan] = row.plan_id.split('/')
      return {
        id: `plan_pause_${row.id}`,
        kind: 'pause',
        product: product(project),
        plan: row.plan_id,
        issue: null,
        changes: [],
        at: row.at.toISOString(),
        words: `Paused the plan ${plain(row.plan_title ?? plan.join('/'), 80)}.`,
        taken: null,
        answerer: 'agent',
        proof: proofOf(row.reason),
        by: chatName(row.chat),
        since: null,
        back: row.latest ? { kind: 'resume', command: `factory plan resume ${row.plan_id} --reason "go on"` } : null,
      }
    }),
    ...ofIssues.map((raw): Found => {
      const row = IssuePauseRow.parse(raw)
      return {
        id: `pause_${row.issue_id}_${row.version}`,
        kind: 'pause',
        product: product(row.repo),
        plan: row.plan,
        issue: row.issue_id,
        changes: [row.issue_id],
        at: row.at.toISOString(),
        words: `Paused: ${sentence(plain(row.title ?? row.issue_id, 160))}`,
        taken: null,
        answerer: 'agent',
        proof: proofOf(row.reason),
        by: chatName(row.chat),
        since: null,
        back: row.holds
          ? { kind: 'resume', command: `factory issue note ${issueNumber(row.issue_id as IssueId)} "Go on" --wake` }
          : null,
      }
    }),
  ]
}

const NextRow = z.object({
  issue_id: z.string(),
  at: z.date(),
  why: z.string(),
  ended_how: z.string().nullable(),
  repo: z.string(),
  plan: z.string().nullable(),
  title: z.string().nullable(),
  state: z.string(),
  since: z.date().nullable(),
})

/** The cure of a standing limit, built next because the factory put it there. */
const next: Source = async ({ tx, from, product }) => {
  const found: unknown[] = await tx`
    SELECT q.issue_id, q.at, q.why, q.ended_how, i.repo, i.plan, f.payload->>'title' AS title, i.state,
      (SELECT l.since FROM factory.limit_now l
        WHERE l.kind = split_part(split_part(q.why, ' ', 2), ':', 1) AND l.since <= q.at
          AND (l.ended_at IS NULL OR l.ended_at >= q.at) ORDER BY l.since DESC LIMIT 1) AS since
    FROM factory.queue_next q
    JOIN factory.issues i ON i.id = q.issue_id
    JOIN factory.issue_events f ON f.issue_id = q.issue_id AND f.kind = 'filed' AND f.version = 1
    WHERE q.auto AND q.at >= ${from}
    ORDER BY q.at DESC, q.issue_id DESC`
  // the cures of one stretch of one limit are one line: their titles are much alike and would bury the rest
  const stretches = new Map<string, z.output<typeof NextRow>[]>()
  for (const raw of found) {
    const row = NextRow.parse(raw)
    const key = row.since === null ? `${row.issue_id} ${row.at.getTime()}` : `${row.why} ${row.since.getTime()}`
    const rows = stretches.get(key)
    if (rows) rows.push(row)
    else stretches.set(key, [row])
  }
  return [...stretches.values()].map((rows): Found => {
    // the newest first, as read; a group is never empty
    const row = rows[0] as z.output<typeof NextRow>
    const waiting = rows.filter((one) => one.ended_how === null && one.state !== 'closed').map((one) => one.issue_id)
    const title = plain(row.title ?? row.issue_id, 140)
    const named =
      rows.length === 1
        ? sentence(title)
        : `${title.replace(/[.!?]$/, '')}, and ${rows.length - 1} more ${rows.length === 2 ? 'cure' : 'cures'}.`
    const cure = parseCure(row.why.replace(/^cures /, ''))
    const limit =
      cure && isCureLimit(cure.kind)
        ? limitNowWords(cure.kind, cure.project ? { product: product(cure.project) ?? cure.project } : {})
        : null
    return {
      id: `next_${row.issue_id}_${row.at.getTime()}`,
      kind: 'next',
      product: product(row.repo),
      plan: row.plan,
      issue: row.issue_id,
      changes: rows.map((one) => one.issue_id),
      at: row.at.toISOString(),
      words: `The cure of ${limit ?? 'a limit'} is built next: ${named}`,
      taken: null,
      answerer: 'factory',
      proof: limit === null ? null : `${limit.charAt(0).toUpperCase()}${limit.slice(1)} was the limit`,
      by: 'the factory',
      since: row.since?.toISOString() ?? null,
      back: waiting.length > 0 ? { kind: 'undo_next', issues: waiting } : null,
    }
  })
}

const LentRow = z.object({
  id: z.coerce.number().int(),
  at: z.date(),
  project: z.string(),
  issue_id: z.string().nullable(),
  title: z.string().nullable(),
  plan: z.string().nullable(),
})

/** A stretch of places lent to a product while nobody else could start; there is nothing to take back. */
const lent: Source = async ({ tx, from, product }) => {
  const found: unknown[] = await tx`
    SELECT c.id::int, c.at, c.project, c.issue_id, f.payload->>'title' AS title, i.plan
    FROM factory.machine_changes c
    LEFT JOIN factory.issues i ON i.id = c.issue_id
    LEFT JOIN factory.issue_events f ON f.issue_id = c.issue_id AND f.kind = 'filed' AND f.version = 1
    WHERE c.source = 'queue lend' AND c.at >= ${from}
    ORDER BY c.at DESC, c.id DESC`
  return found.map((raw): Found => {
    const row = LentRow.parse(raw)
    const name = product(row.project) ?? row.project
    return {
      id: `lent_${row.id}`,
      kind: 'lent',
      product: name,
      plan: row.plan,
      issue: row.issue_id,
      // a place lent is the machine's own business
      changes: null,
      at: row.at.toISOString(),
      words: `${name} took a lent place${row.title === null ? '.' : `: ${sentence(plain(row.title, 140))}`}`,
      taken: null,
      answerer: 'factory',
      proof: null,
      by: 'the factory',
      since: null,
      back: null,
    }
  })
}

/** The writes of a chat's agent that are worth a line when they were its own idea; a filing is none, a pause is `pauses`. */
const CHAT_ACTS: Readonly<Record<string, string>> = {
  'plan.landed': 'Changed the plan',
  'plan.rank': 'Moved the plan',
  'plan.close': 'Closed the plan',
  'issue.cancel': 'Cancelled',
  'issue.supersede': 'Replaced',
  'issue.prio': 'Moved in the line',
  'queue.next-add': 'Put first in the line',
}

const ActRow = z.object({
  id: z.coerce.number().int(),
  thread: z.number().int(),
  act: z.string(),
  target: z.string(),
  at: z.date(),
  chat: z.string().nullable(),
  title: z.string().nullable(),
  plan_title: z.string().nullable(),
  repo: z.string().nullable(),
  issue: z.string().nullable(),
})
const PlanStateRow = z.object({ plan_id: z.string(), kind: z.enum(PLAN_EVENT_KINDS) })
const OpenPlanRow = z.object({ plan: z.string() })

/** What an act changed, in words: a plan by its slug, an Issue by its title. */
function actWords(row: z.infer<typeof ActRow>): string {
  const verb = CHAT_ACTS[row.act] ?? 'Changed'
  const plan = row.act.startsWith('plan.') ? (row.target.split('@')[0]?.split('/').slice(1).join('/') ?? '') : ''
  const title = plan ? row.plan_title : row.title
  const what = title === null ? plan : plain(title, 120)
  return what === '' ? verb : `${verb}${plan ? '' : ':'} ${what}`
}

/** What the agent of a chat did on its own idea; the acts of one chat in one minute are one line. */
const chats: Source = async ({ tx, from, product }) => {
  const found: unknown[] = await tx`
    SELECT a.id::int, a.thread, a.act, a.target, a.at, t.title AS chat,
      COALESCE(i.title, f.payload->>'title') AS title, p.title AS plan_title,
      COALESCE(i.repo, split_part(split_part(a.target, '@', 1), '/', 1)) AS repo, i.id AS issue
    FROM factory.thread_acts a
    JOIN factory.threads t ON t.thread = a.thread
    LEFT JOIN factory.issues i ON i.id = a.target
    LEFT JOIN factory.plans p ON p.id = split_part(a.target, '@', 1)
    LEFT JOIN factory.issue_events f ON f.issue_id = a.target AND f.kind = 'filed' AND f.version = 1
    WHERE a.message IS NULL AND a.at >= ${from} AND a.act IN ${tx(Object.keys(CHAT_ACTS))}
    ORDER BY a.at DESC, a.id DESC`
  const rows = found.map((raw) => ActRow.parse(raw))
  const states: unknown[] = await tx`SELECT plan_id, kind FROM factory.plan_events WHERE kind <> 'ranked' ORDER BY id`
  const held = new Map<string, PlanEventKind>(
    states.map((raw) => PlanStateRow.parse(raw)).map((row) => [row.plan_id, row.kind]),
  )
  const openRows: unknown[] = await tx`
    SELECT DISTINCT plan FROM factory.issues WHERE plan IS NOT NULL AND state <> 'closed'`
  const building = new Set(openRows.map((raw) => OpenPlanRow.parse(raw).plan))
  const turned = (plan: string): boolean => {
    const kind = held.get(plan)
    return kind !== undefined && STATUS_AFTER[kind] !== 'active'
  }
  const minutes = Map.groupBy(rows, (row) => `${row.thread}:${Math.floor(row.at.getTime() / 60_000)}`)
  return [...minutes.values()].map((acts): Found => {
    const [head] = acts as [z.infer<typeof ActRow>, ...z.infer<typeof ActRow>[]]
    const landed = acts.find((row) => row.act === 'plan.landed')
    const plan = landed?.target.split('@')[0] ?? null
    let back: SettledBack | null = { kind: 'say', thread: head.thread }
    if (plan !== null && turned(plan)) back = null
    else if (plan !== null && building.has(plan)) back = { kind: 'stop', plan }
    const more = acts.length - 1
    return {
      id: `act_${head.id}`,
      kind: 'chat',
      product: product(head.repo),
      plan,
      issue: head.issue,
      changes: changesOf(acts.map((row) => row.issue)),
      at: head.at.toISOString(),
      words: `${actWords(head)}${more > 0 ? `, and ${more} more` : ''}.`,
      taken: null,
      answerer: 'agent',
      proof: null,
      by: chatName(head.chat),
      since: null,
      back,
    }
  })
}

const SOURCES: readonly Source[] = [matters, decisions, gates, pauses, next, lent, chats]

export async function readSettled(
  sql: SQL,
  input: { now: Date; days: number; productsFile: unknown },
): Promise<SettledModel> {
  const projects = await loadProjects(sql)
  const products = productsOf(input.productsFile, { order: [], of: () => 'Other' }, projects)
  const from = new Date(input.now.getTime() - input.days * DAY_MS)
  const { all, seen } = await boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const context: Context = {
      tx,
      from,
      now: input.now,
      product: (repo) => (repo === null || repo === '' ? null : products.productOf(repo)),
    }
    const found: Found[] = []
    // one connection: the sources are read in turn
    for (const source of SOURCES) found.push(...(await source(context)))
    const changes = [...new Set(found.flatMap((one) => one.changes ?? []))]
    return { all: found, seen: await seenOf(tx, changes as IssueId[]) }
  })
  all.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
  return {
    asOf: input.now.toISOString(),
    days: input.days,
    tally: all.map(({ at, answerer }) => ({ at, by: answerer })),
    entries: all.slice(0, SETTLED_MAX_ENTRIES).map(({ changes, answerer: _answerer, ...entry }) => ({
      ...entry,
      technical: changes === null || (changes.length > 0 && changes.every((id) => UNNOTICED.has(seen.get(id)?.word))),
    })),
    omitted: Math.max(0, all.length - SETTLED_MAX_ENTRIES),
  }
}
