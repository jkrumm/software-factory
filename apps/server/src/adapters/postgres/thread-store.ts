import { chatIssues } from './chat-issues.ts'
import { chainOf, joinedChats, standing } from './joined-chats.ts'
import { BUILT_MARK, OVER_MARK, PLAN_IDS } from '../../domains/threads/news.ts'
import type { Order, Shipped } from '../../domains/threads/orders.ts'
import { gateNumber } from '../../kernel/gate-ref.ts'
import { questionsOfIssues } from '../../read/questions.ts'
import { askingOf, waitsOnOwner } from '../../read/waits-on-owner.ts'
import {
  Effort,
  Tier,
  NOTHING_NEW,
  RHYTHM_IDS,
  SEEN_BY,
  THREAD_AUTHORS,
  THREAD_KINDS,
  THREAD_NOTE_AUTHORS,
  ThreadAbout,
  ThreadOption,
  ThreadPoints,
  ThreadVia,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import type {
  DueThread,
  ReadThreadAct,
  Thread,
  ThreadMarks,
  ThreadMessage,
  ThreadSession,
  StoredRhythm,
  ThreadStore,
} from '../../domains/threads/thread.ts'
import { END_IDS } from '../../kernel/end-ids.ts'
import type { ChatSeat } from '../../domains/threads/model.ts'
import { ENDED_BY_AGENT, FOUND_IN, OWN_IDS } from '../../domains/threads/thread.ts'
import { FILING_ACTS } from '../../kernel/filing-acts.ts'
import { MODEL_ERROR_WHY, TERMINAL_WAITS_WHY } from '../../domains/threads/keep.ts'
import { PROBE_IDS } from '../../kernel/probe-ids.ts'
import { issuePlanRows } from './issue-plan.ts'
import { LOCKS } from './locks.ts'
import { foldedAnswer, keptMessage, shownMessage } from '../../read/chats.ts'
import { shortOf } from '../../read/short-name.ts'
import { unnamedTitle } from '../../read/unnamed-title.ts'

const ThreadRow = z.object({
  thread: z.number().int(),
  title: z.string(),
  product: z.string().nullable(),
  products: z.array(z.string()),
  new_product: z.string().nullable(),
  made_at: z.date(),
  ended_at: z.date().nullable(),
  standing: z.boolean(),
})

const ReadUpToRow = z.object({ read_n: z.coerce.number().int() })

const FoundRow = z.object({
  found_in: z.enum(FOUND_IN),
  n: z.coerce.number().int().nullable(),
  text: z.string(),
  at: z.date(),
})

function threadOf(raw: unknown): Thread {
  const row = ThreadRow.parse(raw)
  return {
    thread: row.thread,
    title: row.title,
    product: row.product,
    products: row.products,
    newProduct: row.new_product,
    madeAt: row.made_at,
    endedAt: row.ended_at,
    standing: row.standing,
  }
}

const Row = z.object({
  n: z.coerce.number().int(),
  id: z.string(),
  thread: z.number().int(),
  plan: z.string().nullable(),
  author: z.enum(THREAD_AUTHORS),
  kind: z.enum(THREAD_KINDS),
  via: ThreadVia.nullable(),
  to_n: z.coerce.number().int().nullable(),
  text: z.string(),
  options: z.array(ThreadOption).nullable(),
  answers_n: z.coerce.number().int().nullable(),
  files: z.array(z.string()).nullable(),
  about: z.array(ThreadAbout).nullable(),
  points: ThreadPoints.nullable(),
  card: z.string().nullable(),
  source_sha: z.string().nullable(),
  held_why: z.string().nullable(),
  stored_at: z.date(),
  typed_at: z.date().nullable(),
  taken_at: z.date().nullable(),
  answered_at: z.date().nullable(),
  stopped_at: z.date().nullable(),
  gone_on_at: z.date().nullable(),
  trace: z.object({ fault: z.string().optional() }).nullable(),
})

function messageOf(raw: unknown): ThreadMessage {
  const row = Row.parse(raw)
  return {
    n: row.n,
    id: row.id,
    thread: row.thread,
    plan: row.plan,
    author: row.author,
    kind: row.kind,
    via: row.via,
    to: row.to_n,
    text: row.text,
    options: row.options,
    answers: row.answers_n,
    files: row.files ?? [],
    about: row.about ?? [],
    points: row.points,
    card: row.card,
    sourceSha: row.source_sha,
    heldWhy: row.held_why,
    storedAt: row.stored_at,
    typedAt: row.typed_at,
    takenAt: row.taken_at,
    answeredAt: row.answered_at,
    stoppedAt: row.stopped_at,
    goneOnAt: row.gone_on_at,
    trace: row.trace,
  }
}

const Named = z.object({ sha: z.string() })
const EndedThread = z.object({ thread: z.coerce.number().int() })

const ActRow = z.object({
  act: z.string(),
  target: z.string(),
  message: z.coerce.number().int().nullable(),
  detail: z.record(z.string(), z.unknown()),
  at: z.date(),
  title: z.string().nullable(),
  state: z.string().nullable(),
  wait: z.string().nullable(),
  issue_title: z.string().nullable(),
  issue_name: z.string().nullable(),
  issue_repo: z.string().nullable(),
})

const actOf = (raw: unknown): ReadThreadAct => {
  const { issue_title: filed, issue_name: name, issue_repo: repo, ...act } = ActRow.parse(raw)
  return { ...act, ...(filed === null ? {} : { short: shortOf(name, filed, repo) }) }
}

const MarkRow = z.object({ thread: z.number().int(), read_n: z.coerce.number().int(), pinned: z.boolean() })

function marksOf(rows: unknown[]): ThreadMarks {
  const row = MarkRow.parse(rows[0])
  return { thread: row.thread, readN: row.read_n, pinned: row.pinned }
}

const Stamp = z.union([z.date(), z.string().transform((text) => new Date(text))])

const SessionRow = z.object({
  id: z.coerce.string(),
  address: z.string().nullable(),
  account: z.string().nullable(),
  transcript: z.string().nullable(),
  started_at: z.date(),
  last_hook: z.string().nullable(),
  last_hook_at: z.date().nullable(),
  state_at: z.date().nullable(),
  background: z.boolean(),
  walled_at: z.date().nullable(),
  screen_seen: z.string().nullable(),
  screen_at: z.date().nullable(),
  tries: z.number().int(),
  typings: z.number().int(),
  resumes: z.number().int(),
  resumed_at: z.date().nullable(),
  tier: Tier.nullable(),
  effort: Effort.nullable(),
})

const seatOfRow = (tier: Tier | null, effort: Effort | null): ChatSeat | null =>
  tier === null || effort === null ? null : { tier, effort }

const ChosenRow = z.object({ tier: Tier.nullable(), effort: Effort.nullable() })
const SeatsRow = z.object({
  thread: z.number().int(),
  tier: Tier.nullable(),
  effort: Effort.nullable(),
  live: z.boolean(),
  session_tier: Tier.nullable(),
  session_effort: Effort.nullable(),
  transcript: z.string().nullable(),
})

function sessionOf(raw: unknown): ThreadSession {
  const row = SessionRow.parse(raw)
  return {
    seat: seatOfRow(row.tier, row.effort),
    id: row.id,
    address: row.address,
    account: row.account,
    transcript: row.transcript,
    startedAt: row.started_at,
    lastHook: row.last_hook,
    lastHookAt: row.last_hook_at,
    stateAt: row.state_at,
    background: row.background,
    walledAt: row.walled_at,
    screenSeen: row.screen_seen,
    screenAt: row.screen_at,
    tries: row.tries,
    typings: row.typings,
    resumes: row.resumes,
    resumedAt: row.resumed_at,
  }
}

const LatestRow = z.object({
  tries: z.number().int(),
  started_at: z.date(),
  end_why: z.string().nullable(),
  ended_at: z.date().nullable(),
  account: z.string().nullable(),
  talk: z.string().nullable(),
})

const NumberRow = z.object({ n: z.coerce.number().int() })
const EndingRow = z.object({
  pinned: z.boolean(),
  open: z.number().int(),
  question: z.string().nullable(),
  background: z.boolean(),
  rhythm: z.boolean(),
  since: z.date(),
  taken_back: z.boolean(),
  answer: z.string().nullable(),
})
const AskRow = z.object({ n: z.coerce.number().int(), stored_at: z.date(), held_why: z.string().nullable() })
const FiledRow = z.object({ id: z.string(), open: z.boolean(), result: z.boolean().nullable(), title: z.string() })
const WrittenRow = z.object({ id: z.string(), title: z.string() })
const EndingPlanRow = z.object({ ref: z.string(), since: z.date(), seen: z.string().nullable() })
const EndedRow = z.object({
  pinned: z.boolean(),
  end_why: z.string().nullable(),
  end_words: z.string().nullable(),
  reopened_at: z.date().nullable(),
  joined_into: z.number().int().nullable(),
  joined_at: z.date().nullable(),
  joined_moved: z.unknown(),
})
const Moved = z.object({
  messages: z.array(z.number().int()),
  plans: z.array(z.string()),
  rhythm: z.boolean(),
  note: z.number().int(),
})
const TravelRow = z.object({
  n: z.coerce.number().int(),
  from_thread: z.number().int().nullable(),
  from_n: z.coerce.number().int().nullable(),
  passed: z.number().int().nullable(),
  title: z.string().nullable(),
})

const DueRow = z.object({
  ended_at: z.date().nullable(),
  end_why: z.string().nullable(),
  thread: z.number().int(),
  product: z.string().nullable(),
  products: z.array(z.string()),
  new_product: z.string().nullable(),
  id: z.unknown(),
  chosen_tier: Tier.nullable(),
  chosen_effort: Effort.nullable(),
  open: z.array(
    z.object({
      n: z.number().int(),
      typedAt: Stamp.nullable(),
      takenAt: Stamp.nullable(),
      goneOnAt: Stamp.nullable(),
      lookAt: Stamp.nullable(),
    }),
  ),
})

function dueOf(raw: unknown): DueThread {
  const { id, ended_at, end_why, chosen_tier, chosen_effort, new_product, ...row } = DueRow.parse(raw)
  return {
    ...row,
    newProduct: new_product,
    chosen: seatOfRow(chosen_tier, chosen_effort),
    session: id === null ? null : sessionOf(raw),
    ...(ended_at ? { ended: { at: ended_at, byAgent: end_why === ENDED_BY_AGENT } } : {}),
  }
}

const NotesRow = z.object({
  version: z.number().int(),
  text: z.string(),
  author: z.enum(THREAD_NOTE_AUTHORS),
  at: z.date(),
})

const Marks = z.object({
  notes: z.number().int(),
  marks: z.record(z.string(), z.object({ hash: z.string(), label: z.string() })),
})

const ToldRow = z.object({
  id: z.coerce.number().int(),
  context_at: z.date().nullable(),
  told_at: z.date().nullable(),
  told_marks: z.unknown(),
  notes_seen: z.number().int(),
})

const HeldRow = z.object({ ref: z.string(), since: z.date() })
const HoldingRow = z.object({
  id: z.coerce.string(),
  thread: z.number().int(),
  ref: z.string(),
  seen: z.string().nullable(),
  since: z.date(),
})

const IssueIdRow = z.object({ id: z.string() })
const ClosedRow = z.object({ issue: z.string(), title: z.string(), at: z.date() })
const BuiltRow = z.object({ id: z.string(), plan: z.string(), stored_at: z.date() })
const LastBuiltRow = z.object({ at: z.date().nullable() })
const ShipWordsRow = z.object({
  id: z.string(),
  result: z.string().nullable(),
  look: z.string().nullable(),
  tried: z.string().nullable(),
  seen_by: z.string().nullable(),
})
const ShipCommitRow = z.object({ id: z.string(), commit: z.string().nullable() })

const RhythmRow = z.object({
  thread: z.number().int(),
  every_min: z.number().int(),
  until: z.string(),
  from_time: z.string().nullable(),
  to_time: z.string().nullable(),
  what: z.string(),
  made_at: z.date(),
  last_slot: z.date().nullable(),
  last_message: z.coerce.number().int().nullable(),
  last_at: z.date().nullable(),
  waiting: z.boolean(),
})

function rhythmRow(raw: unknown): StoredRhythm {
  const row = RhythmRow.parse(raw)
  return {
    thread: row.thread,
    every: row.every_min,
    until: row.until,
    from: row.from_time,
    to: row.to_time,
    what: row.what,
    madeAt: row.made_at,
    lastSlot: row.last_slot,
    lastN: row.last_message,
    lastAt: row.last_at,
    waiting: row.waiting,
  }
}

const first = (rows: unknown[]): ThreadMessage | null => (rows[0] === undefined ? null : messageOf(rows[0]))

const OrderedRow = z.object({
  thread: z.number().int(),
  message: z.coerce.number().int(),
  id: z.string(),
  title: z.string(),
  outcome: z.string().nullable(),
  state: z.string(),
  wait_reason: z.string().nullable(),
  closed_at: z.date().nullable(),
})
const PlanSeenRow = z.object({ project: z.string(), plan: z.string(), seen: z.string().nullable() })
const ThreadLookRow = z.object({ thread: z.number().int(), look: z.string() })
const ThreadWaitRow = z.object({
  id: z.coerce.number().int(),
  at: z.date(),
  why: z.string(),
  account: z.string().nullable(),
})
const ToldTextRow = z.object({ told: z.string().nullable() })
const WrongCountRow = z.object({ wrong: z.coerce.number().int() })

/** The chats' tables on one transaction's connection. */
const ThreadIdRow = ThreadRow.pick({ thread: true })
const NewProductRow = z.object({ new_product: z.string() })
const MessageNumberRow = Row.pick({ n: true })
const OldTitleRow = z.object({ title: z.string().nullable() })
const OwnTitleRow = OldTitleRow.extend({ title_by: z.enum(['agent', 'owner']).nullable() })
const BegunRow = z.object({
  copy: z.coerce.number().int(),
  original: z.coerce.number().int(),
  source: z.number().int(),
})

export function postgresThreadStore(tx: SQL): ThreadStore {
  const select = () => tx`
    SELECT t.thread, t.product, t.products, t.new_product, t.standing, t.made_at, t.ended_at,
      COALESCE(t.title, (
        SELECT ${unnamedTitle(tx, tx`m.text`)}
        FROM factory.thread_messages m WHERE m.thread = t.thread ORDER BY m.n LIMIT 1
      ), '') AS title
    FROM factory.threads t`
  const one = (rows: unknown[]): Thread | null => (rows[0] === undefined ? null : threadOf(rows[0]))
  const rhythms = () => tx`
    SELECT r.thread, r.every_min, r.until::text AS until, r.from_time, r.to_time, r.what, r.made_at, r.last_slot,
      r.last_message, m.stored_at AS last_at, m.n IS NOT NULL AND m.answered_at IS NULL AS waiting
    FROM factory.thread_rhythms r LEFT JOIN factory.thread_messages m ON m.n = r.last_message`

  // a plan's state is the fold of its events, which the use case reads
  const readActs = (acts: unknown) => tx`
    SELECT a.act, a.target, a.message, a.detail, a.at,
      COALESCE(i.title, p.title, r.title, c.title, e.summary) AS title,
      i.state, i.wait_reason AS wait, i.title AS issue_title, i.name AS issue_name, i.repo AS issue_repo
    FROM (${acts}) a
    LEFT JOIN factory.issues i ON i.id = a.target
    LEFT JOIN factory.plans p ON p.id = split_part(a.target, '@', 1)
    LEFT JOIN factory.artifacts r ON r.id = a.target
    LEFT JOIN factory.artifact_collections c ON c.id = a.target
    LEFT JOIN factory.errands e ON e.id = a.target`

  return {
    async orders() {
      // `went` follows joins; `chain` follows what replaced an Issue
      const filed = tx`
        SELECT a.thread, a.message, a.target FROM factory.thread_acts a
        JOIN factory.thread_messages m ON m.n = a.message
        WHERE a.act IN ${tx([...FILING_ACTS])}
          AND (m.answered_at IS NOT NULL OR (m.stopped_at IS NOT NULL AND m.gone_on_at IS NULL))`
      const rows: unknown[] = await tx`
        WITH RECURSIVE went (origin, at) AS (
          SELECT thread, thread FROM factory.threads
          UNION SELECT w.origin, t.joined_into FROM went w
            JOIN factory.threads t ON t.thread = w.at WHERE t.joined_into IS NOT NULL
        ), ${chainOf(tx, filed)}
        SELECT DISTINCT w.at AS thread, c.message, i.id, i.state, i.wait_reason, i.outcome, i.closed_at,
          COALESCE(i.title, i.id) AS title
        FROM chain c
        JOIN went w ON w.origin = c.thread
        JOIN factory.threads t ON t.thread = w.at AND t.joined_into IS NULL
        JOIN factory.issues i ON i.id = c.issue
        WHERE ${standing(tx)}
        ORDER BY c.message, i.id`
      const read = rows.map((raw) => OrderedRow.parse(raw))
      const asking = await askingOf(
        tx,
        read.filter((row) => row.state !== 'closed').map((row) => row.id),
      )
      const asked = new Set(
        (
          await questionsOfIssues(
            tx,
            read.filter((row) => row.state !== 'closed').map((row) => row.id),
          )
        )
          // a gate is no message of an agent: the chat is still told that the step waits
          .filter((question) => gateNumber(question.id) === null)
          .map((question) => question.issue),
      )
      const orders = new Map<number, Order & { issues: Order['issues'][number][] }>()
      for (const row of read) {
        const order = orders.get(row.message) ?? { thread: row.thread, message: row.message, issues: [] }
        order.issues.push({
          issue: row.id,
          title: row.title,
          outcome: row.outcome,
          closedAt: row.closed_at,
          waits: waitsOnOwner({ state: row.state, waitReason: row.wait_reason, asking: asking.has(row.id) }),
          asked: asked.has(row.id),
        })
        orders.set(row.message, order)
      }
      return [...orders.values()]
    },

    async holdings(thread) {
      const narrow = thread === undefined ? tx`` : tx`AND thread = ${thread}`
      const rows: unknown[] = await tx`
        SELECT id, thread, project || '/' || plan AS ref, seen, since FROM factory.thread_plans
        WHERE until IS NULL ${narrow} ORDER BY id`
      return rows.map((raw) => HoldingRow.parse(raw))
    },

    async closedOfPlan(thread, ref, from, to) {
      // the Issues the chat filed on a message of his, and the chats joined into it, with what replaced each (as \`orders\` reads them)
      const acted = tx`
        SELECT a.thread, a.message, a.target FROM factory.thread_acts a
        WHERE a.thread IN (SELECT thread FROM joined) AND a.act IN ${tx([...FILING_ACTS])} AND a.message IS NOT NULL`
      const rows: unknown[] = await tx`
        WITH RECURSIVE ${joinedChats(tx, thread)}, ${chainOf(tx, acted)}
        SELECT i.id AS issue, COALESCE((SELECT f.payload->>'title' FROM factory.issue_events f
          WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.result = 'applied' LIMIT 1), i.id) AS title,
          i.closed_at AS at
        FROM ${issuePlanRows(tx)}
        JOIN factory.issues i ON i.id = issue_plan.issue_id
        WHERE issue_plan.plan = ${ref} AND i.outcome IN ('done', 'healed')
          AND i.closed_at >= ${from} AND i.closed_at < ${to}
          AND NOT EXISTS (SELECT 1 FROM chain c WHERE c.issue = i.id)
        ORDER BY i.closed_at, i.id`
      return rows.map((raw) => {
        const row = ClosedRow.parse(raw)
        return { issue: row.issue, title: row.title, closedAt: row.at }
      })
    },

    async builtNews(thread) {
      const newest: unknown[] = await tx`
        SELECT DISTINCT ON (plan) id, plan, stored_at FROM factory.thread_messages
        WHERE thread = ${thread} AND starts_with(id, ${PLAN_IDS}) AND (strpos(id, ${BUILT_MARK}) > 0 OR strpos(id, ${OVER_MARK}) > 0)
        ORDER BY plan, n DESC`
      const open: unknown[] = await tx`
        SELECT 1 FROM factory.thread_messages
        WHERE thread = ${thread} AND starts_with(id, ${PLAN_IDS}) AND strpos(id, ${BUILT_MARK}) > 0
          AND answered_at IS NULL LIMIT 1`
      const latest: unknown[] = await tx`
        SELECT max(stored_at) AS at FROM factory.thread_messages
        WHERE thread = ${thread} AND starts_with(id, ${PLAN_IDS}) AND strpos(id, ${BUILT_MARK}) > 0`
      return {
        newest: newest.map((raw) => {
          const row = BuiltRow.parse(raw)
          return { plan: row.plan, id: row.id, storedAt: row.stored_at }
        }),
        lastBuiltAt: LastBuiltRow.parse(latest[0]).at,
        unanswered: open.length > 0,
      }
    },

    async sawPlan(id, seen) {
      await tx`UPDATE factory.thread_plans SET seen = ${seen} WHERE id = ${id}`
    },

    async reopen(thread, at) {
      await tx`
        UPDATE factory.threads SET ended_at = NULL, end_why = NULL, end_words = NULL, joined_into = NULL,
          joined_at = NULL, joined_moved = NULL, ended_rhythm = NULL, reopened_at = ${at}
        WHERE thread = ${thread} AND ended_at IS NOT NULL`
    },

    async endingFacts(thread) {
      const ask = tx`starts_with(m.id, ${`${END_IDS}${thread}:`}) AND m.kind = 'message'`
      const answerToAsk = tx`EXISTS (SELECT 1 FROM factory.thread_messages a
        WHERE a.n = m.to_n AND starts_with(a.id, ${`${END_IDS}${thread}:`}))`
      const [facts] = (await tx`
        SELECT t.pinned_at IS NOT NULL AS pinned,
          (SELECT count(*) FROM factory.thread_messages m
            WHERE m.thread = t.thread AND m.kind IN ('message', 'marks', 'comment') AND m.answered_at IS NULL
              AND NOT (${ask}))::int AS open,
          (SELECT m.text FROM factory.thread_messages m
            WHERE m.thread = t.thread AND m.kind = 'question' AND NOT EXISTS (
              SELECT 1 FROM factory.thread_messages r WHERE r.thread = t.thread AND r.n > m.n
                AND r.author = 'owner' AND r.kind IN ('message', 'marks', 'comment')
                AND (r.answers_n IS NULL OR r.answers_n = m.n))
            ORDER BY m.n DESC LIMIT 1) AS question,
          COALESCE((SELECT s.background FROM factory.thread_sessions s
            WHERE s.thread = t.thread AND s.ended_at IS NULL), false) AS background,
          EXISTS (SELECT 1 FROM factory.thread_rhythms r WHERE r.thread = t.thread) AS rhythm,
          GREATEST(t.reopened_at, t.made_at, (SELECT max(m.stored_at) FROM factory.thread_messages m
            WHERE m.thread = t.thread AND NOT starts_with(m.id, ${END_IDS}) AND NOT (${answerToAsk}) AND m.kind <> 'note')) AS since,
          t.reopened_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM factory.thread_messages m
            WHERE m.thread = t.thread AND NOT starts_with(m.id, ${END_IDS}) AND NOT (${answerToAsk}) AND m.kind <> 'note'
              AND m.stored_at >= t.reopened_at) AS taken_back,
          (SELECT m.text FROM factory.thread_messages m
            WHERE m.thread = t.thread AND m.kind = 'answer' AND NOT (${answerToAsk})
            ORDER BY m.n DESC LIMIT 1) AS answer
        FROM factory.threads t WHERE t.thread = ${thread}`) as unknown[]
      const acted = tx`SELECT a.thread, a.message, a.target FROM factory.thread_acts a
        WHERE a.thread IN (SELECT thread FROM joined) AND a.act IN ${tx([...FILING_ACTS])}`
      const filed: unknown[] = await tx`
        WITH RECURSIVE ${joinedChats(tx, thread)}, ${chainOf(tx, acted)}
        SELECT i.id, i.state <> 'closed' AS open, i.outcome IN ('done', 'healed') AS result,
          COALESCE((SELECT f.payload->>'title' FROM factory.issue_events f
            WHERE f.issue_id = i.id AND f.kind = 'filed' AND f.result = 'applied' LIMIT 1), i.id) AS title
        FROM factory.issues i
        WHERE i.id IN (SELECT c.issue FROM chain c WHERE ${standing(tx)})
        ORDER BY i.id`
      const documents: unknown[] = await tx`
        WITH RECURSIVE ${joinedChats(tx, thread)}
        SELECT d.id, d.title FROM factory.artifacts d
        WHERE d.kind IN ('concept', 'spec', 'report') AND d.retired_at IS NULL
          AND d.id IN (SELECT a.target FROM factory.thread_acts a
            WHERE a.thread IN (SELECT thread FROM joined) AND a.act IN ('artifact.new', 'artifact.revise'))
        ORDER BY d.created_at`
      const plans: unknown[] = await tx`
        SELECT project || '/' || plan AS ref, since, seen FROM factory.thread_plans
        WHERE thread = ${thread} AND until IS NULL ORDER BY id`
      const asks: unknown[] = await tx`
        SELECT m.n, m.stored_at, m.held_why FROM factory.thread_messages m
        WHERE m.thread = ${thread} AND ${ask} ORDER BY m.n DESC LIMIT 1`
      const row = EndingRow.parse(facts)
      const issues = filed.map((raw) => FiledRow.parse(raw))
      const open = issues.filter((issue) => issue.open)
      const asked = asks[0] === undefined ? null : AskRow.parse(asks[0])
      return {
        facts: {
          pinned: row.pinned,
          open: row.open,
          question: row.question,
          background: row.background,
          rhythm: row.rhythm,
          issues: open.map((issue) => issue.id),
          titles: Object.fromEntries(open.map((issue) => [issue.id, issue.title])),
          results: [
            ...issues
              .filter((issue) => issue.result === true)
              .map(({ id, title }) => ({ kind: 'issue' as const, id, title })),
            ...documents.map((raw) => ({ kind: 'document' as const, ...WrittenRow.parse(raw) })),
          ],
          plans: plans.map((raw) => EndingPlanRow.parse(raw)),
          since: row.since,
          answer: row.answer,
          takenBack: row.taken_back,
        },
        ask: asked && { n: asked.n, storedAt: asked.stored_at, heldWhy: asked.held_why },
      }
    },

    async ending(thread) {
      const rows: unknown[] = await tx`
        SELECT pinned_at IS NOT NULL AS pinned, end_why, end_words, reopened_at, joined_into, joined_at, joined_moved
        FROM factory.threads WHERE thread = ${thread}`
      const row = EndedRow.parse(rows[0])
      const moved = typeof row.joined_moved === 'string' ? JSON.parse(row.joined_moved) : row.joined_moved
      return {
        pinned: row.pinned,
        endWhy: row.end_why,
        endWords: row.end_words,
        reopenedAt: row.reopened_at,
        joinedInto: row.joined_into,
        joinedAt: row.joined_at,
        moved: moved === null ? null : Moved.parse(moved),
      }
    },

    async end(thread, { at, why, words, joined }) {
      await tx`
        UPDATE factory.threads SET ended_at = ${at}, end_why = ${why}, end_words = ${words},
          joined_into = ${joined?.into ?? null}, joined_at = ${joined ? at : null},
          joined_moved = ${joined?.moved ?? null}::jsonb
        WHERE thread = ${thread} AND ended_at IS NULL`
    },

    async movePlans(from, into, at, only) {
      if (only?.length === 0) return []
      const narrow = only ? tx`AND project || '/' || plan IN ${tx([...only])}` : tx``
      const rows: unknown[] = await tx`
        UPDATE factory.thread_plans SET until = ${at}
        WHERE thread = ${from} AND until IS NULL ${narrow}
        RETURNING project, plan, seen`
      const moved = rows.map((raw) => PlanSeenRow.parse(raw))
      for (const one of moved) {
        await tx`
          INSERT INTO factory.thread_plans (thread, project, plan, since, seen)
          VALUES (${into}, ${one.project}, ${one.plan}, ${at}, ${one.seen})
          ON CONFLICT (project, plan) WHERE until IS NULL DO NOTHING`
      }
      return moved.map((one) => `${one.project}/${one.plan}`)
    },

    async moveRhythm(from, into) {
      const rows: unknown[] = await tx`
        UPDATE factory.thread_rhythms SET thread = ${into}
        WHERE thread = ${from} AND NOT EXISTS (SELECT 1 FROM factory.thread_rhythms r WHERE r.thread = ${into})
        RETURNING thread`
      return rows.length > 0
    },

    async moveMessages(ns, into, origin) {
      if (ns.length === 0) return
      await tx`
        UPDATE factory.thread_messages SET thread = ${into},
          from_thread = CASE WHEN from_n IS NULL THEN ${origin}::int ELSE from_thread END,
          typed_at = NULL, taken_at = NULL, held_why = NULL, stopped_at = NULL, gone_on_at = NULL
        WHERE n IN ${tx([...ns])}`
      await tx`UPDATE factory.marks SET thread = ${into} WHERE thread_message IN ${tx([...ns])}`
    },

    async copyMessage({ of, id, into, at, answeredAt }) {
      const made = first(
        await tx`
          INSERT INTO factory.thread_messages
            (id, thread, plan, author, kind, to_n, text, options, via, files, about, points, card, stored_at, answered_at,
             from_thread, from_n)
          VALUES (${id}, ${into}, ${of.plan}, ${of.author}, ${of.kind}, NULL, ${of.text}, ${of.options}::jsonb,
            ${of.via}::jsonb,
            ${of.files.length ? of.files : null}::jsonb, ${of.about.length ? of.about : null}::jsonb,
            ${of.points}::jsonb, ${of.card}, ${at}, ${answeredAt}, ${of.thread}, ${of.n})
          ON CONFLICT DO NOTHING
          RETURNING *`,
      )
      if (made)
        await tx`UPDATE factory.marks SET thread = ${into}, thread_message = ${made.n} WHERE thread_message = ${of.n}`
      return made
    },

    async copyTalk({ from, into, upTo, at }) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages m
        WHERE thread = ${from} AND author <> 'factory' AND ${keptMessage(tx)} AND n <= COALESCE(
          (SELECT max(a.n) FROM factory.thread_messages a WHERE a.to_n = ${upTo} AND a.kind = 'answer'), ${upTo})
        ORDER BY n`
      const copies = new Map<number, number>()
      for (const of of rows.map(messageOf)) {
        const made = first(
          await tx`
            INSERT INTO factory.thread_messages
              (id, thread, plan, author, kind, to_n, text, options, via, answers_n, files, about, points, card, stored_at,
               answered_at)
            VALUES (${`${OWN_IDS}copy:${into}:${of.n}`}, ${into}, ${of.plan}, ${of.author}, ${of.kind},
              ${of.to === null ? null : (copies.get(of.to) ?? null)}, ${of.text}, ${of.options}::jsonb, ${of.via}::jsonb,
              ${of.answers === null ? null : (copies.get(of.answers) ?? null)}, ${of.files.length ? of.files : null}::jsonb,
              ${of.about.length ? of.about : null}::jsonb, ${of.points}::jsonb, ${of.card}, ${of.storedAt},
              ${of.answeredAt ?? at})
            RETURNING *`,
        )
        if (made) copies.set(of.n, made.n)
      }
    },

    async settle(n, at) {
      await tx`UPDATE factory.thread_messages SET answered_at = ${at}, held_why = NULL WHERE n = ${n} AND answered_at IS NULL`
    },

    async travel(ns) {
      if (ns.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT m.n, m.from_thread, m.from_n, c.thread AS passed, COALESCE(t.title, (
            SELECT ${unnamedTitle(tx, tx`f.text`)}
            FROM factory.thread_messages f WHERE f.thread = c.thread ORDER BY f.n LIMIT 1), '') AS title
        FROM factory.thread_messages m
        LEFT JOIN factory.thread_messages c ON c.from_n = m.n
        LEFT JOIN factory.threads t ON t.thread = c.thread
        WHERE m.n IN ${tx([...ns])} AND (m.from_thread IS NOT NULL OR c.n IS NOT NULL)`
      return rows.map((raw) => {
        const row = TravelRow.parse(raw)
        return {
          n: row.n,
          from: row.from_thread === null ? null : { thread: row.from_thread, n: row.from_n },
          passed: row.passed === null ? null : { thread: row.passed, title: row.title ?? '' },
        }
      })
    },

    async moveHome(thread, product, exact) {
      if (exact) {
        await tx`
          UPDATE factory.threads SET new_product = ${exact.newProduct}, product = ${product},
            products = ${tx.array([...exact.products], 'TEXT')}
          WHERE thread = ${thread}`
        return
      }
      const first = product === null ? tx`ARRAY[]::text[]` : tx`ARRAY[${product}]::text[]`
      await tx`
        UPDATE factory.threads SET new_product = NULL, product = ${product}, products = ${first} || ARRAY(
          SELECT p FROM unnest(products) WITH ORDINALITY AS one (p, at)
          WHERE p IS DISTINCT FROM ${product} ORDER BY at)
        WHERE thread = ${thread}`
    },

    async rhythm(thread) {
      const rows: unknown[] = await tx`${rhythms()} WHERE r.thread = ${thread}`
      return rows[0] === undefined ? null : rhythmRow(rows[0])
    },

    async rhythms() {
      const rows: unknown[] = await tx`${rhythms()} ORDER BY r.thread`
      return rows.map(rhythmRow)
    },

    async setRhythm(r) {
      await tx`
        INSERT INTO factory.thread_rhythms (thread, every_min, until, from_time, to_time, what, made_at)
        VALUES (${r.thread}, ${r.every}, ${r.until}::date, ${r.from}, ${r.to}, ${r.what}, ${r.madeAt})
        ON CONFLICT (thread) DO UPDATE SET every_min = EXCLUDED.every_min, until = EXCLUDED.until,
          from_time = EXCLUDED.from_time, to_time = EXCLUDED.to_time, what = EXCLUDED.what, made_at = EXCLUDED.made_at,
          last_slot = NULL, last_message = NULL`
    },

    async dropRhythm(thread) {
      await tx`DELETE FROM factory.thread_rhythms WHERE thread = ${thread}`
    },

    async shelveRhythm(thread) {
      await tx`
        UPDATE factory.threads t SET ended_rhythm =
          (SELECT to_jsonb(r) FROM factory.thread_rhythms r WHERE r.thread = t.thread)
        WHERE t.thread = ${thread}`
      await tx`DELETE FROM factory.thread_rhythms WHERE thread = ${thread}`
    },

    async unshelveRhythm(thread, at) {
      // the last look counts as made now: the next one is an interval away, so the way back starts no agent
      await tx`
        INSERT INTO factory.thread_rhythms
        SELECT (jsonb_populate_record(NULL::factory.thread_rhythms,
          ended_rhythm || jsonb_build_object('last_slot', ${at}::timestamptz))).*
        FROM factory.threads WHERE thread = ${thread} AND ended_rhythm IS NOT NULL
        ON CONFLICT (thread) DO NOTHING`
    },

    async begunFrom(thread) {
      const rows: unknown[] = await tx`
        SELECT c.n AS copy, o.n AS original, o.thread AS source
        FROM factory.threads t
        JOIN factory.thread_messages c ON c.thread = t.thread AND c.stored_at = t.made_at
        JOIN factory.thread_messages o ON o.n = c.from_n
        WHERE t.thread = ${thread}`
      return rows[0] === undefined ? null : BegunRow.parse(rows[0])
    },

    async takeBack({ thread, into, copy, original, at }) {
      // the message was open when it left: it stands again as its copy does, unseen by any agent
      await tx`
        UPDATE factory.thread_messages o SET answered_at = c.answered_at, typed_at = NULL, taken_at = NULL,
          held_why = NULL, stopped_at = NULL, gone_on_at = NULL
        FROM factory.thread_messages c, factory.threads t
        WHERE o.n = ${original} AND c.n = ${copy} AND t.thread = ${thread} AND o.answered_at = t.made_at`
      await tx`
        UPDATE factory.thread_messages SET to_n = ${original}
        WHERE to_n = ${copy} AND NOT (kind = 'answer' AND EXISTS (
          SELECT 1 FROM factory.thread_messages a WHERE a.to_n = ${original} AND a.kind = 'answer'))`
      await tx`UPDATE factory.thread_messages SET answers_n = ${original} WHERE answers_n = ${copy}`
      await tx`UPDATE factory.thread_acts SET message = ${original} WHERE message = ${copy}`
      await tx`UPDATE factory.marks SET thread = ${into}, thread_message = ${original} WHERE thread_message = ${copy}`
      // the server's own asks to close belong to their chat
      const rows: unknown[] = await tx`
        UPDATE factory.thread_messages SET thread = ${into},
          typed_at = CASE WHEN answered_at IS NULL THEN NULL ELSE typed_at END,
          taken_at = CASE WHEN answered_at IS NULL THEN NULL ELSE taken_at END,
          held_why = NULL, stopped_at = NULL, gone_on_at = NULL
        WHERE thread = ${thread} AND n <> ${copy} AND NOT starts_with(id, ${END_IDS})
        RETURNING n`
      const moved = rows.map((raw) => NumberRow.parse(raw).n)
      if (moved.length) await tx`UPDATE factory.marks SET thread = ${into} WHERE thread_message IN ${tx(moved)}`
      // the copy stays behind as a trace, no longer the way the message went: it may be split off again
      await tx`
        UPDATE factory.thread_messages SET id = id || ':back:' || n, from_n = NULL, from_thread = NULL,
          answered_at = COALESCE(answered_at, ${at})
        WHERE n = ${copy}`
    },

    async looked(thread, { slot, n }) {
      await tx`
        UPDATE factory.thread_rhythms SET last_slot = ${slot}, last_message = COALESCE(${n}::bigint, last_message)
        WHERE thread = ${thread}`
    },

    async shownBy() {
      const rows: unknown[] = await tx`
        SELECT p.thread, e.payload->>'look' AS look FROM ${issuePlanRows(tx)}
        JOIN factory.issue_events e
          ON e.issue_id = issue_plan.issue_id AND e.kind = 'shipped' AND e.result = 'applied'
        JOIN factory.thread_plans p ON p.project || '/' || p.plan = issue_plan.plan
        WHERE p.until IS NULL AND e.payload->>'look' IS NOT NULL
        ORDER BY e.at DESC`
      return rows.map((raw) => ThreadLookRow.parse(raw))
    },

    async talkedIn(product, since) {
      const rows: unknown[] = await tx`
        SELECT t.thread FROM factory.threads t
        JOIN factory.thread_messages m ON m.thread = t.thread
        WHERE t.ended_at IS NULL AND ${product} = ANY (t.products) AND m.stored_at >= ${since}
          AND (m.kind = 'marks' OR (m.kind IN ('message', 'comment') AND m.author = 'owner'))
        GROUP BY t.thread ORDER BY max(m.n) DESC`
      return rows.map((raw) => ThreadIdRow.parse(raw).thread)
    },

    async spoken(thread) {
      const rows: unknown[] = await tx`
        SELECT n FROM factory.thread_messages
        WHERE thread = ${thread} AND author <> 'factory' AND kind IN ('message', 'marks', 'comment') LIMIT 1`
      return rows.length > 0
    },

    async heardStill(thread, since) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.thread_messages
        WHERE thread = ${thread} AND starts_with(id, ${PLAN_IDS}) AND strpos(id, ':held:') > 0
          AND (answered_at IS NULL OR stored_at > ${since}) LIMIT 1`
      return rows.length > 0
    },

    async probe(thread) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.threads WHERE thread = ${thread} AND starts_with(made_id, ${PROBE_IDS})`
      return rows.length > 0
    },

    async first(thread) {
      return first(await tx`SELECT * FROM factory.thread_messages WHERE thread = ${thread} ORDER BY n LIMIT 1`)
    },

    async notes(thread) {
      const rows: unknown[] = await tx`
        SELECT version, text, author, at FROM factory.thread_notes WHERE thread = ${thread} ORDER BY version DESC LIMIT 1`
      return rows[0] === undefined ? null : NotesRow.parse(rows[0])
    },

    async noteVersions(thread, limit) {
      const rows: unknown[] = await tx`
        SELECT version, text, author, at FROM factory.thread_notes
        WHERE thread = ${thread} ORDER BY version DESC LIMIT ${limit}`
      return rows.map((row) => NotesRow.parse(row))
    },

    async addNotes(thread, { version, text, author, at, session }) {
      await tx`
        INSERT INTO factory.thread_notes (thread, version, text, author, session, message, at)
        VALUES (${thread}, ${version}, ${text}, ${author}, ${session},
          (SELECT max(n) FROM factory.thread_messages WHERE thread = ${thread}), ${at})`
    },

    async wroteSince(thread, version, author) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.thread_notes
        WHERE thread = ${thread} AND version > ${version} AND author = ${author} LIMIT 1`
      return rows.length > 0
    },

    async ownTitle(thread) {
      const rows: unknown[] = await tx`SELECT title, title_by FROM factory.threads WHERE thread = ${thread}`
      if (rows[0] === undefined) return { title: null, by: null }
      const row = OwnTitleRow.parse(rows[0])
      return { title: row.title, by: row.title_by }
    },

    async name(thread, title, by) {
      const rows: unknown[] = await tx`
        UPDATE factory.threads t SET title = ${title}, title_by = ${title === null ? null : by}
        FROM (SELECT thread, title FROM factory.threads WHERE thread = ${thread} FOR UPDATE) old
        WHERE t.thread = old.thread
        RETURNING old.title`
      return rows[0] === undefined ? null : OldTitleRow.parse(rows[0]).title
    },

    async toldSession(thread) {
      const rows: unknown[] = await tx`
        SELECT id, context_at, told_at, told_marks, notes_seen FROM factory.thread_sessions
        WHERE thread = ${thread} AND ended_at IS NULL`
      if (rows[0] === undefined) return null
      const row = ToldRow.parse(rows[0])
      const kept = Marks.safeParse(typeof row.told_marks === 'string' ? JSON.parse(row.told_marks) : row.told_marks)
      return {
        id: row.id,
        contextAt: row.context_at,
        seen: row.notes_seen,
        told: row.told_at && kept.success ? { at: row.told_at, ...kept.data } : null,
      }
    },

    async saw(session, version) {
      await tx`UPDATE factory.thread_sessions SET notes_seen = GREATEST(notes_seen, ${version}::int) WHERE id = ${session}`
    },

    // `told` keeps the first whole page: what this agent started with, which its line in the talk opens
    async tell(session, { at, notes, marks, whole }) {
      await tx`
        UPDATE factory.thread_sessions
        SET told_at = ${at}, told_marks = ${{ notes, marks }}, told = COALESCE(told, ${whole}::text)
        WHERE id = ${session}`
    },

    // what a page's talk shows: no picture card, no note, and no rhythm look nor its answer when that answer is "Nothing new"
    async settled(thread, limit) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages m
        WHERE thread = ${thread} AND ${keptMessage(tx)}
          AND NOT (m.kind IN ('message', 'marks', 'comment') AND m.answered_at IS NULL)
          AND m.card IS NULL AND m.kind <> 'note'
          AND NOT (starts_with(m.id, ${RHYTHM_IDS}::text) AND EXISTS (
            SELECT 1 FROM factory.thread_messages a WHERE a.to_n = m.n AND a.kind = 'answer'
              AND starts_with(lower(a.text), lower(${NOTHING_NEW}::text))))
          AND NOT ${foldedAnswer(tx)}
        ORDER BY m.n DESC LIMIT ${limit}`
      return rows.map(messageOf).reverse()
    },

    async ownMessages(thread, ns) {
      if (ns.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT n FROM factory.thread_messages WHERE thread = ${thread} AND author = 'owner' AND n IN ${tx([...ns])}`
      return rows.map((raw) => MessageNumberRow.parse(raw).n)
    },

    async heldPlans(thread) {
      const rows: unknown[] = await tx`
        SELECT project || '/' || plan AS ref, since FROM factory.thread_plans
        WHERE thread = ${thread} AND until IS NULL ORDER BY since, id`
      return rows.map((raw) => HeldRow.parse(raw))
    },

    async newProducts() {
      const rows: unknown[] = await tx`
        SELECT new_product FROM factory.threads WHERE new_product IS NOT NULL AND ended_at IS NULL ORDER BY thread`
      return rows.map((raw) => NewProductRow.parse(raw).new_product)
    },

    async open({ madeId, product, products, at, title, titleBy, newProduct }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.threads (made_id, product, products, made_at, title, title_by, new_product)
        VALUES (${madeId}, ${product}, ${tx.array(products, 'TEXT')}, ${at}, ${title ?? null}, ${titleBy ?? null},
          ${newProduct ?? null})
        ON CONFLICT (made_id) DO NOTHING
        RETURNING thread`
      return rows[0] === undefined ? null : ThreadIdRow.parse(rows[0]).thread
    },

    async addProducts(thread, products) {
      await tx`
        UPDATE factory.threads SET products = products || ARRAY(
          SELECT added FROM unnest(${tx.array([...products], 'TEXT')}) AS added WHERE added <> ALL (products))
        WHERE thread = ${thread}`
    },

    async thread(thread) {
      return one(await tx`${select()} WHERE t.thread = ${thread}`)
    },

    async chatOfConversation(conversation) {
      const rows: unknown[] = await tx`
        SELECT m.thread FROM factory.thread_outbox o JOIN factory.thread_messages m ON m.n = o.message
        WHERE o.conversation_id = ${conversation}
        ORDER BY o.settled_at DESC, o.message DESC LIMIT 1`
      return rows[0] === undefined ? null : ThreadIdRow.parse(rows[0]).thread
    },

    async madeBy(madeId) {
      return one(await tx`${select()} WHERE t.made_id = ${madeId}`)
    },

    async threads({ probes } = { probes: true }) {
      const rows: unknown[] = await tx`${select()}
        WHERE ${probes} OR NOT starts_with(t.made_id, ${PROBE_IDS}) ORDER BY t.ended_at IS NOT NULL, t.thread DESC`
      return rows.map(threadOf)
    },

    async find(words) {
      // words are letters and digits only, so each is a lexeme with a prefix mark
      const asked = words.map((word) => `${word}:*`).join(' & ')
      // the planner's estimate passes the JIT threshold, and a Postgres built with JIT then compiles for seconds what runs
      // in milliseconds; for this transaction only
      await tx`SET LOCAL jit = off`
      const rows: unknown[] = await tx`
        WITH asked AS (SELECT to_tsquery('simple', ${asked}::text) AS q),
        hits AS (
          SELECT m.thread, CASE WHEN m.author = 'owner' THEN 1 ELSE 2 END AS tier, 'message' AS hit, m.n, m.text,
            m.stored_at AS at
          FROM factory.thread_messages m, asked
          WHERE factory.find_words(m.text) @@ asked.q AND m.author IN ('owner', 'host', 'thread')
            -- the closing lines and the answer to the factory's closing ask: not talk, and the page draws one of them nowhere
            AND NOT starts_with(m.id, ${END_IDS})
            AND NOT EXISTS (SELECT 1 FROM factory.thread_messages a
              WHERE a.n = m.to_n AND starts_with(a.id, ${END_IDS}))
          UNION ALL
          SELECT o.thread, CASE WHEN o.author = 'owner' THEN 1 ELSE 2 END, 'notes', NULL, o.text, o.at
          FROM factory.thread_notes o, asked
          WHERE factory.find_words(o.text) @@ asked.q AND NOT EXISTS (
            SELECT 1 FROM factory.thread_notes newer WHERE newer.thread = o.thread AND newer.version > o.version)),
        best AS (SELECT DISTINCT ON (thread) * FROM hits ORDER BY thread, tier, hit, n DESC),
        titled AS (SELECT t.thread FROM factory.threads t, asked WHERE factory.find_words(t.title) @@ asked.q)
        SELECT t.thread, t.product, t.products, t.new_product, t.standing, t.made_at, t.ended_at,
          COALESCE(t.title, (
            SELECT ${unnamedTitle(tx, tx`m.text`)}
            FROM factory.thread_messages m WHERE m.thread = t.thread ORDER BY m.n LIMIT 1), '') AS title,
          CASE WHEN n.thread IS NOT NULL THEN 'title' ELSE b.hit END AS found_in,
          CASE WHEN n.thread IS NOT NULL THEN NULL ELSE b.n END AS n,
          CASE WHEN n.thread IS NOT NULL THEN '' ELSE b.text END AS text,
          CASE WHEN n.thread IS NOT NULL THEN COALESCE(
            (SELECT max(m.stored_at) FROM factory.thread_messages m WHERE m.thread = t.thread), t.made_at)
            ELSE b.at END AS at
        FROM factory.threads t
        LEFT JOIN best b ON b.thread = t.thread
        LEFT JOIN titled n ON n.thread = t.thread
        WHERE (b.thread IS NOT NULL OR n.thread IS NOT NULL) AND NOT starts_with(t.made_id, ${PROBE_IDS})
        ORDER BY CASE WHEN n.thread IS NOT NULL THEN 0 ELSE b.tier END, t.ended_at IS NOT NULL, at DESC, t.thread DESC`
      return rows.map((raw) => {
        const found = FoundRow.parse(raw)
        return { ...threadOf(raw), where: found.found_in, n: found.n, text: found.text, at: found.at }
      })
    },

    async writerOf(artifact) {
      const rows: unknown[] = await tx`
        SELECT thread FROM factory.thread_acts WHERE target = ${artifact} AND act = 'artifact.new' ORDER BY at, id LIMIT 1`
      return rows[0] === undefined ? null : ThreadIdRow.parse(rows[0]).thread
    },

    async holderOf(plan) {
      const rows: unknown[] = await tx`
        SELECT thread FROM factory.thread_plans WHERE project || '/' || plan = ${plan} AND until IS NULL`
      return rows[0] === undefined ? null : ThreadIdRow.parse(rows[0]).thread
    },

    async family(id) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages WHERE id = ${id} OR starts_with(id, ${`${id}:`}) ORDER BY n`
      return rows.map(messageOf)
    },

    async retext(n, text, author) {
      await tx`
        UPDATE factory.thread_messages SET text = ${text}, author = ${author}
        WHERE n = ${n} AND taken_at IS NULL AND answered_at IS NULL`
    },

    async lock(thread) {
      await tx`SELECT pg_advisory_xact_lock(${LOCKS.thread}, ${thread}::int)`
    },

    async byId(id) {
      return first(await tx`SELECT * FROM factory.thread_messages WHERE id = ${id}`)
    },

    async get(n) {
      return first(await tx`SELECT * FROM factory.thread_messages WHERE n = ${n}`)
    },

    async endedBefore(before) {
      const rows = await tx`SELECT thread FROM factory.threads WHERE ended_at < ${before} ORDER BY thread`
      return rows.map((row: unknown) => EndedThread.parse(row).thread)
    },

    async namedFiles() {
      const rows = await tx`
        SELECT jsonb_array_elements_text(files) AS sha FROM factory.thread_messages WHERE files IS NOT NULL
        UNION SELECT points->>'sha' FROM factory.thread_messages WHERE points IS NOT NULL`
      return rows.map((row: unknown) => Named.parse(row).sha)
    },

    async add(m) {
      const added = first(
        await tx`
          INSERT INTO factory.thread_messages
            (id, thread, plan, author, kind, to_n, text, options, via, answers_n, files, about, points, card, source_sha,
             trace, tell, stored_at)
          VALUES (${m.id}, ${m.thread}, ${m.plan}, ${m.author}, ${m.kind}, ${m.to}, ${m.text}, ${m.options ?? null}::jsonb,
            ${m.via ?? null}::jsonb,
            ${m.answers ?? null}, ${m.files?.length ? m.files : null}::jsonb,
            ${m.about?.length ? m.about : null}::jsonb, ${m.points ?? null}::jsonb, ${m.card ?? null}, ${m.sourceSha ?? null},
            ${m.trace ?? null}::jsonb, ${m.tell ?? null}, ${m.at})
          ON CONFLICT DO NOTHING
          RETURNING *`,
      )
      // only his word goes on after a stop (a probe chat's fixed text stands for it), whichever way it was said
      if (added && (m.author === 'owner' || m.author === 'probe')) await this.goOn(m.thread, m.at)
      return added
    },

    async unsay(n) {
      const rows: unknown[] = await tx`
        DELETE FROM factory.thread_messages m
        WHERE m.n = ${n} AND m.taken_at IS NULL AND m.answered_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM factory.thread_notes o WHERE o.message = m.n)
          AND NOT EXISTS (SELECT 1 FROM factory.thread_messages c WHERE c.from_n = m.n OR c.to_n = m.n)
        RETURNING m.n`
      return rows.length > 0
    },
    async hasShipped(issue) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.issue_events
        WHERE issue_id = ${issue} AND kind = 'shipped' AND result = 'applied' LIMIT 1`
      return rows.length > 0
    },

    async shipsOfIssues(issues) {
      if (issues.length === 0) return new Map<string, Shipped>()
      const words: unknown[] = await tx`
        SELECT DISTINCT ON (e.issue_id) e.issue_id AS id, e.payload->>'result' AS result,
          e.payload->>'look' AS look, e.payload->>'tried' AS tried,
          e.payload->>'seenBy' AS seen_by
        FROM factory.issue_events e
        WHERE e.issue_id IN ${tx([...issues])} AND e.kind = 'shipped' AND e.result = 'applied'
        ORDER BY e.issue_id, e.at DESC`
      const seen: unknown[] = await tx`
        SELECT DISTINCT ON (q.issue_id) q.issue_id AS id, q.live_commit AS commit
        FROM factory.quality_ships q
        WHERE q.issue_id IN ${tx([...issues])} AND q.live_seen_at IS NOT NULL
        ORDER BY q.issue_id, q.at DESC`
      const commits = new Map(
        seen.map((raw) => {
          const row = ShipCommitRow.parse(raw)
          return [row.id, row.commit] as const
        }),
      )
      return new Map(
        words.map((raw): [string, Shipped] => {
          const row = ShipWordsRow.parse(raw)
          return [
            row.id,
            {
              result: row.result,
              look: row.look,
              tried: row.tried === 'live' || row.tried === 'tested' ? row.tried : null,
              commit: commits.get(row.id) ?? null,
              seenBy: SEEN_BY.find((word) => word === row.seen_by) ?? null,
            },
          ]
        }),
      )
    },

    async shippedWithPicture(plan, since) {
      const rows: unknown[] = await tx`
        SELECT e.issue_id AS id, min(e.at) AS at FROM ${issuePlanRows(tx)}
        JOIN factory.issue_events e ON e.issue_id = issue_plan.issue_id
        WHERE issue_plan.plan = ${plan} AND e.kind = 'shipped' AND e.result = 'applied'
          AND e.payload->>'picture' <> '' AND e.at >= ${since}
        GROUP BY e.issue_id ORDER BY 2, 1`
      return rows.map((row) => IssueIdRow.parse(row).id)
    },

    async answered(n, at) {
      await tx`
        UPDATE factory.thread_messages SET answered_at = ${at}, held_why = NULL WHERE n = ${n} AND answered_at IS NULL`
      // an answer is the sign that the agent works: its counts start over
      await tx`
        UPDATE factory.thread_sessions SET typings = 0, resumes = 0
        WHERE ended_at IS NULL AND thread = (SELECT m.thread FROM factory.thread_messages m WHERE m.n = ${n})`
    },

    async openQuestion(thread, n) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.thread_messages q
        WHERE q.n = ${n} AND q.thread = ${thread} AND q.kind = 'question' AND NOT EXISTS (
          SELECT 1 FROM factory.thread_messages r WHERE r.thread = q.thread AND (r.answers_n = q.n OR
            (r.n > q.n AND r.answers_n IS NULL AND r.author = 'owner' AND r.kind IN ('message', 'marks', 'comment'))))`
      return rows.length > 0
    },

    async read(thread, n, at) {
      return marksOf(
        await tx`
          UPDATE factory.threads t SET read_at = ${at}, read_n = GREATEST(t.read_n, LEAST(${n}::bigint, COALESCE(
            (SELECT max(m.n) FROM factory.thread_messages m WHERE m.thread = t.thread), 0)))
          WHERE t.thread = ${thread}
          RETURNING t.thread, t.read_n, t.pinned_at IS NOT NULL AS pinned`,
      )
    },

    async readUpTo(thread) {
      const rows: unknown[] = await tx`SELECT read_n FROM factory.threads WHERE thread = ${thread}`
      return ReadUpToRow.parse(rows[0]).read_n
    },

    async unread(thread) {
      // the same messages the list calls new (`read/chats.ts`): a folded "nothing new" look is none of them
      return marksOf(
        await tx`
          UPDATE factory.threads t SET read_n = LEAST(t.read_n, COALESCE((
            SELECT max(m.n) - 1 FROM factory.thread_messages m
            WHERE m.thread = t.thread AND m.kind IN ('answer', 'question', 'news') AND ${shownMessage(tx)}
          ), t.read_n))
          WHERE t.thread = ${thread}
          RETURNING t.thread, t.read_n, t.pinned_at IS NOT NULL AS pinned`,
      )
    },

    async pin(thread, at) {
      const value = at === null ? tx`NULL` : tx`COALESCE(pinned_at, ${at})`
      return marksOf(
        await tx`
          UPDATE factory.threads SET pinned_at = ${value} WHERE thread = ${thread}
          RETURNING thread, read_n, pinned_at IS NOT NULL AS pinned`,
      )
    },

    async putAway(thread, at) {
      // an open chat has no end to put away: the row stays as it is
      const value = at === null ? tx`NULL` : tx`CASE WHEN ended_at IS NULL THEN put_away_at ELSE ${at} END`
      return marksOf(
        await tx`
          UPDATE factory.threads SET put_away_at = ${value} WHERE thread = ${thread}
          RETURNING thread, read_n, pinned_at IS NOT NULL AS pinned`,
      )
    },

    async stop(thread, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.thread_messages SET stopped_at = ${at}, gone_on_at = NULL, held_why = NULL
        WHERE thread = ${thread} AND kind IN ('message', 'marks', 'comment') AND answered_at IS NULL
          AND (stopped_at IS NULL OR gone_on_at IS NOT NULL) RETURNING n`
      return rows.map((raw) => NumberRow.parse(raw).n).toSorted((a, b) => a - b)
    },

    async goOn(thread, at) {
      await tx`
        UPDATE factory.thread_messages SET gone_on_at = ${at}
        WHERE thread = ${thread} AND answered_at IS NULL AND stopped_at IS NOT NULL AND gone_on_at IS NULL`
    },

    async unanswered(thread) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages
        WHERE thread = ${thread} AND kind IN ('message', 'marks', 'comment') AND answered_at IS NULL ORDER BY n`
      return rows.map(messageOf)
    },

    async newestOfOwner(thread) {
      return first(
        await tx`
          SELECT * FROM factory.thread_messages WHERE thread = ${thread} AND author = 'owner' ORDER BY n DESC LIMIT 1`,
      )
    },

    async newestAt(thread, at) {
      return first(
        await tx`
          SELECT * FROM factory.thread_messages
          WHERE thread = ${thread} AND stored_at <= ${at} ORDER BY n DESC LIMIT 1`,
      )
    },

    async openAt(thread, at) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages
        WHERE thread = ${thread} AND kind IN ('message', 'marks', 'comment') AND taken_at <= ${at}
          AND (answered_at IS NULL OR answered_at > ${at}) ORDER BY n`
      return rows.map(messageOf)
    },

    async answeredAmong(thread, ns, at) {
      if (ns.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT n FROM factory.thread_messages
        WHERE thread = ${thread} AND kind IN ('message', 'marks', 'comment') AND answered_at <= ${at} AND n IN ${tx([...ns])}`
      return rows.map((raw) => NumberRow.parse(raw).n)
    },

    async said(thread, sourceSha, { from, at, to }) {
      const rows: unknown[] = await tx`
        SELECT 1 FROM factory.thread_messages s
        WHERE s.thread = ${thread} AND s.source_sha = ${sourceSha} AND s.stored_at BETWEEN ${from} AND ${to}
          AND NOT EXISTS (SELECT 1 FROM factory.thread_messages m
            WHERE m.thread = s.thread AND m.taken_at > s.stored_at AND m.taken_at <= ${at})
        LIMIT 1`
      return rows.length > 0
    },

    async heard(thread, line) {
      // a context that begins again (compaction) says nothing about the turn it happens in
      const hook = tx`CASE WHEN ${line.kind}::text = 'session_started'
        AND last_hook IN ('turn_started', 'turn_ended', 'api_error', 'limit_stop') THEN last_hook ELSE ${line.kind}::text END`
      const rows: unknown[] = await tx`
        UPDATE factory.thread_sessions SET
          last_hook = ${hook},
          last_hook_at = ${line.at},
          state_at = CASE WHEN ${line.kind}::text = 'turn_started' OR last_hook IS DISTINCT FROM ${hook}
            OR background IS DISTINCT FROM COALESCE(${line.background}::boolean, background)
            THEN ${line.at}::timestamptz ELSE COALESCE(state_at, ${line.at}::timestamptz) END,
          transcript = COALESCE(${line.transcript}::text, transcript),
          background = COALESCE(${line.background}::boolean, background),
          walled_at = CASE WHEN ${line.walled} THEN ${line.at}::timestamptz ELSE walled_at END,
          context_at = CASE WHEN ${line.context} THEN ${line.at}::timestamptz ELSE context_at END
        WHERE thread = ${thread} AND ended_at IS NULL
          AND (last_hook_at IS NULL OR last_hook_at < ${line.at})
          AND (started_at IS NULL OR started_at < ${line.at})
        RETURNING id`
      // a turn that starts has gone past what held it: an answer may still be far off
      if (rows.length > 0 && line.kind === 'turn_started')
        await tx`
          UPDATE factory.thread_messages SET held_why = NULL WHERE thread = ${thread} AND answered_at IS NULL
            AND held_why IN ${tx([MODEL_ERROR_WHY, TERMINAL_WAITS_WHY])}`
      return rows.length > 0
    },

    async due() {
      const rows: unknown[] = await tx`
        SELECT t.thread, t.product, t.products, t.new_product, t.ended_at, t.end_why, t.tier AS chosen_tier, t.effort AS chosen_effort,
          s.id, s.tier, s.effort, s.address, s.account, s.transcript, s.started_at, s.last_hook,
          s.last_hook_at, s.state_at, s.background, s.walled_at, s.screen_seen, s.screen_at, s.tries, s.typings, s.resumes,
          s.resumed_at, COALESCE(o.open, '[]'::jsonb) AS open
        FROM factory.threads t
        LEFT JOIN factory.thread_sessions s ON s.thread = t.thread AND s.ended_at IS NULL
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('n', m.n, 'typedAt', m.typed_at, 'takenAt', m.taken_at, 'goneOnAt', m.gone_on_at, 'lookAt',
            CASE WHEN starts_with(m.id, ${RHYTHM_IDS}::text) AND r.thread IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM factory.thread_messages w WHERE w.thread = m.thread AND w.author = 'owner'
                AND w.stored_at BETWEEN m.stored_at - interval '30 minutes' AND m.stored_at)
            THEN m.stored_at END) ORDER BY m.n) AS open
          FROM factory.thread_messages m
          LEFT JOIN factory.thread_rhythms r ON r.thread = m.thread
          WHERE m.thread = t.thread AND m.kind IN ('message', 'marks', 'comment') AND m.answered_at IS NULL
            AND (m.stopped_at IS NULL OR m.gone_on_at IS NOT NULL)
        ) o ON true
        WHERE s.id IS NOT NULL OR (t.ended_at IS NULL AND o.open IS NOT NULL)
        ORDER BY t.thread`
      return rows.map(dueOf)
    },

    async session(thread) {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_sessions WHERE thread = ${thread} AND ended_at IS NULL`
      return rows[0] === undefined ? null : sessionOf(rows[0])
    },

    async chosen(thread) {
      const rows: unknown[] = await tx`SELECT tier, effort FROM factory.threads WHERE thread = ${thread}`
      if (rows[0] === undefined) return null
      const row = ChosenRow.parse(rows[0])
      return seatOfRow(row.tier, row.effort)
    },

    async setChosen(thread, seat) {
      await tx`
        UPDATE factory.threads SET tier = ${seat?.tier ?? null}, effort = ${seat?.effort ?? null} WHERE thread = ${thread}`
    },

    async seats(threads) {
      if (threads.length === 0) return []
      const rows: unknown[] = await tx`
        SELECT t.thread, t.tier, t.effort, s.id IS NOT NULL AS live, s.tier AS session_tier, s.effort AS session_effort,
          s.transcript
        FROM factory.threads t
        LEFT JOIN factory.thread_sessions s ON s.thread = t.thread AND s.ended_at IS NULL
        WHERE t.thread IN ${tx([...threads])}`
      return rows.map((raw) => {
        const row = SeatsRow.parse(raw)
        return {
          thread: row.thread,
          chosen: seatOfRow(row.tier, row.effort),
          session: row.live
            ? { seat: seatOfRow(row.session_tier, row.session_effort), transcript: row.transcript }
            : null,
        }
      })
    },

    async seat({ thread, key, account, at, tries, seat, continues }) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.thread_sessions (thread, key, account, started_at, tries, tier, effort, continues)
        VALUES (${thread}, ${key}, ${account}, ${at}, ${tries}, ${seat.tier}, ${seat.effort}, ${continues})
        RETURNING id`
      return SessionRow.pick({ id: true }).parse(rows[0]).id
    },

    async seatAgain(id, { account, at, tries, seat, continues }) {
      await tx`
        UPDATE factory.thread_sessions SET account = ${account}, started_at = ${at}, tries = ${tries},
          tier = ${seat.tier}, effort = ${seat.effort}, continues = ${continues}
        WHERE id = ${id}`
    },

    async latest(thread) {
      const rows: unknown[] = await tx`
        SELECT tries, started_at, end_why, ended_at, account,
          (SELECT CASE WHEN p.end_why = 'seat' THEN p.transcript END FROM factory.thread_sessions p
            WHERE p.thread = ${thread} AND p.address IS NOT NULL ORDER BY p.id DESC LIMIT 1) AS talk
        FROM factory.thread_sessions
        WHERE thread = ${thread} ORDER BY id DESC LIMIT 1`
      if (rows[0] === undefined) return null
      const row = LatestRow.parse(rows[0])
      return {
        tries: row.tries,
        startedAt: row.started_at,
        endWhy: row.end_why,
        endedAt: row.ended_at,
        account: row.account,
        talk: row.talk,
      }
    },

    async movedAt(thread) {
      const rows: unknown[] = await tx`
        SELECT GREATEST(
          max(stored_at) FILTER (WHERE kind IN ('message', 'marks', 'comment') AND answered_at IS NULL), max(answered_at)) AS moved
        FROM factory.thread_messages WHERE thread = ${thread}`
      return z.object({ moved: z.date().nullable() }).parse(rows[0]).moved
    },

    async sawScreen(id, { screen, at }) {
      await tx`UPDATE factory.thread_sessions SET screen_seen = ${screen}, screen_at = ${at} WHERE id = ${id}`
    },

    async pointed(id, again) {
      await tx`
        UPDATE factory.thread_sessions SET typings = CASE WHEN ${again} THEN typings + 1 ELSE 1 END WHERE id = ${id}`
    },

    async resumed(id, at) {
      await tx`UPDATE factory.thread_sessions SET resumes = resumes + 1, resumed_at = ${at} WHERE id = ${id}`
    },

    async retry(thread) {
      await tx`
        UPDATE factory.thread_sessions SET tries = 0
        WHERE id = (SELECT max(id) FROM factory.thread_sessions WHERE thread = ${thread})`
      await tx`
        UPDATE factory.thread_messages SET held_why = NULL
        WHERE thread = ${thread} AND answered_at IS NULL AND held_why IS NOT NULL`
    },

    async renewals(thread) {
      const rows: unknown[] = await tx`
        SELECT s.id, s.ended_at AS at, s.end_why AS why, s.account FROM factory.thread_sessions s
        WHERE s.thread = ${thread} AND s.ended_at IS NOT NULL
          -- one resumed on another model keeps the talk: no change of agent
          AND NOT (s.end_why = 'seat' AND COALESCE((SELECT c.continues FROM factory.thread_sessions c
            WHERE c.thread = s.thread AND c.id > s.id AND c.address IS NOT NULL ORDER BY c.id LIMIT 1), false))
          AND EXISTS (
          SELECT 1 FROM factory.thread_sessions n
          WHERE n.thread = s.thread AND n.id > s.id AND n.address IS NOT NULL)
        ORDER BY s.id`
      return rows.map((row) => ThreadWaitRow.parse(row))
    },

    async toldAfter(thread, id) {
      const rows: unknown[] = await tx`
        SELECT n.told FROM factory.thread_sessions s
        JOIN factory.thread_sessions n ON n.thread = s.thread AND n.id > s.id AND n.address IS NOT NULL
        WHERE s.thread = ${thread} AND s.id = ${id} AND s.ended_at IS NOT NULL
        ORDER BY n.id LIMIT 1`
      return rows[0] === undefined ? null : ToldTextRow.parse(rows[0])
    },

    async startedIn(id, address) {
      await tx`UPDATE factory.thread_sessions SET address = ${address} WHERE id = ${id}`
    },

    async ended(id, { why, at }) {
      await tx`
        UPDATE factory.thread_sessions SET ended_at = ${at}, end_why = ${why} WHERE id = ${id} AND ended_at IS NULL`
    },

    async typed(ns, at) {
      if (ns.length === 0) return
      await tx`
        UPDATE factory.thread_messages SET typed_at = ${at}, held_why = NULL
        WHERE n IN ${tx([...ns])} AND answered_at IS NULL`
    },

    async held(ns, why) {
      if (ns.length === 0) return
      await tx`
        UPDATE factory.thread_messages SET held_why = ${why}
        WHERE n IN ${tx([...ns])} AND answered_at IS NULL AND held_why IS DISTINCT FROM ${why}`
    },

    async taken(ns, at) {
      if (ns.length === 0) return
      await tx`UPDATE factory.thread_messages SET taken_at = ${at}, held_why = NULL WHERE n IN ${tx([...ns])} AND taken_at IS NULL`
    },

    async page(thread, { before, limit }) {
      const below = before === undefined ? tx`` : tx`AND n < ${before}`
      const rows: unknown[] = await tx`
        SELECT * FROM factory.thread_messages m WHERE thread = ${thread} AND ${keptMessage(tx)} ${below}
        ORDER BY n DESC LIMIT ${limit}`
      return rows.map(messageOf).reverse()
    },

    async act(thread, a) {
      await tx`
        INSERT INTO factory.thread_acts AS held (thread, act, target, message, wrong, detail, at)
        VALUES (${thread}, ${a.act}, ${a.target}, ${a.message}, ${a.wrong}, ${a.detail}::jsonb, ${a.at})
        ON CONFLICT ON CONSTRAINT thread_acts_once DO UPDATE SET wrong = EXCLUDED.wrong, told_at = NULL
        WHERE EXCLUDED.wrong IS NOT NULL AND EXCLUDED.wrong IS DISTINCT FROM held.wrong`
    },

    chatIssues: (thread) => chatIssues(tx, thread),

    async acts(thread) {
      const all = tx`SELECT * FROM factory.thread_acts WHERE thread = ${thread}`
      const rows: unknown[] = await tx`${readActs(all)} ORDER BY a.at, a.id`
      return rows.map(actOf)
    },

    async pageActs(thread, { ns, from, until }) {
      const since = from ? tx`AND a.at >= ${from}` : tx``
      const before = until ? tx`AND a.at < ${until}` : tx``
      const own = tx`SELECT * FROM factory.thread_acts a WHERE a.thread = ${thread} AND a.message IS NULL ${since} ${before}`
      const of =
        ns.length === 0
          ? own
          : tx`SELECT * FROM factory.thread_acts WHERE thread = ${thread} AND message IN ${tx([...ns])} UNION ALL ${own}`
      const rows: unknown[] = await tx`${readActs(of)} ORDER BY a.at, a.id`
      return rows.map(actOf)
    },

    async tellWrong(thread, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.thread_acts SET told_at = ${at}
        WHERE thread = ${thread} AND wrong IS NOT NULL AND told_at IS NULL RETURNING wrong`
      const numbers = rows.map((row) => WrongCountRow.parse(row).wrong)
      return [...new Set(numbers)].toSorted((a, b) => a - b)
    },

    async holdPlan({ thread, project, plan, at }) {
      await tx`
        INSERT INTO factory.thread_plans (thread, project, plan, since)
        VALUES (${thread}, ${project}, ${plan}, ${at})
        ON CONFLICT (project, plan) WHERE until IS NULL DO NOTHING`
    },
  }
}
