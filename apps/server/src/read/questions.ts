/**
 * The open questions for the owner (`Question`), said once for the chat's page, Yours and the change. Read-only SQL.
 */
import { GateOption, type Question } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { issuePlanRows } from '../adapters/postgres/issue-plan.ts'
import { gateRef } from '../kernel/gate-ref.ts'
import type { ChatQuestion } from '../domains/threads/questions.ts'
import { decisionAtOwner } from './at-owner.ts'
import { readChatWork } from './chat-work.ts'
import { shortOf } from './short-name.ts'

const Row = z.object({
  id: z.string(),
  issue_id: z.string(),
  question: z.string(),
  recommendation: z.string(),
  options: z.array(z.object({ label: z.string(), leadsTo: z.string().nullish(), cost: z.string().nullish() })),
  // a Decision asked before the form held all of these stores some of them
  no_answer: z.object({
    consequence: z.string().nullish(),
    default: z.string().nullish(),
    waitMinutes: z.number().nullish(),
  }),
  asked_at: z.date(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  repo: z.string(),
  plan: z.string().nullable(),
  answer: z.string().nullable(),
  settled_by: z.string().nullable(),
  answered_at: z.date().nullable(),
})

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** As `read needs` says it: the time it was asked plus its wait. */
const takenAt = ({ default: label, waitMinutes }: z.infer<typeof Row>['no_answer'], askedAt: Date): string | null =>
  label == null || waitMinutes == null ? null : new Date(askedAt.getTime() + waitMinutes * 60_000).toISOString()

function questionOf(row: z.infer<typeof Row>): Question {
  const proposed = row.options.findIndex((option) => same(option.label, row.recommendation))
  return {
    id: row.id,
    issue: row.issue_id,
    change: shortOf(row.name, row.title ?? row.issue_id, row.repo),
    plan: row.plan,
    matter: row.question,
    answers: row.options.map((option) => ({ answer: option.label, means: option.leadsTo ?? option.cost ?? '' })),
    proposed: proposed < 0 ? null : proposed,
    otherwise: row.no_answer.consequence ?? '',
    defaultAnswer: row.no_answer.default ?? null,
    defaultAt: takenAt(row.no_answer, row.asked_at),
    askedAt: row.asked_at.toISOString(),
  }
}

async function read(sql: SQL, narrow: ReturnType<typeof decisionAtOwner>): Promise<Omit<ChatQuestion, 'thread'>[]> {
  const rows: unknown[] = await sql`
    SELECT d.id, d.issue_id, d.question, d.recommendation, d.options, d.no_answer, d.asked_at, d.answer, d.settled_by, d.answered_at,
      i.title, i.name, i.repo, issue_plan.plan
    FROM factory.decisions d
    JOIN factory.issues i ON i.id = d.issue_id
    JOIN ${issuePlanRows(sql)} ON issue_plan.issue_id = i.id
    WHERE ${narrow}
    ORDER BY d.asked_at, d.id`
  return rows.map((raw) => {
    const row = Row.parse(raw)
    return { question: questionOf(row), answer: row.answer, settledBy: row.settled_by, answeredAt: row.answered_at }
  })
}

const openOf = async (sql: SQL, narrow: ReturnType<typeof decisionAtOwner>): Promise<Question[]> =>
  (await read(sql, sql`${narrow} AND ${decisionAtOwner(sql)}`)).map((one) => one.question)

const GateRow = z.object({
  id: z.coerce.number().int(),
  issue_id: z.string(),
  question: z.string(),
  answers: z.array(GateOption).nullable(),
  default_answer: z.string().nullable(),
  due: z.date().nullable(),
  created_at: z.date(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  repo: z.string(),
  plan: z.string().nullable(),
})

/** An owner gate in a question's words; its answer is `factory gate answer`, and its default is the proposed one. */
function gateQuestionOf(row: z.infer<typeof GateRow>): Question {
  const answers = (row.answers ?? []).map(({ answer, does }) => ({ answer, means: does }))
  const fallback = row.default_answer
  const proposed = fallback === null ? -1 : answers.findIndex((option) => same(option.answer, fallback))
  const due = fallback !== null && row.due !== null ? row.due.toISOString() : null
  return {
    id: gateRef(row.id),
    issue: row.issue_id,
    change: shortOf(row.name, row.title ?? row.issue_id, row.repo),
    plan: row.plan,
    matter: row.question,
    answers,
    proposed: proposed < 0 ? null : proposed,
    otherwise: due === null ? 'nothing starts' : `"${fallback}" is taken`,
    defaultAnswer: due === null ? null : fallback,
    defaultAt: due,
    askedAt: row.created_at.toISOString(),
  }
}

/** The open owner gates of these Issues, one he put off left out. */
async function gatesOf(sql: SQL, issues: readonly string[]): Promise<Question[]> {
  const rows: unknown[] = await sql`
    SELECT g.id, g.issue_id, g.ref AS question, g.answers, g.default_answer, g.due, g.created_at,
      i.title, i.name, i.repo, issue_plan.plan
    FROM factory.planning_gates g
    JOIN factory.issues i ON i.id = g.issue_id AND i.state <> 'closed'
    JOIN ${issuePlanRows(sql)} ON issue_plan.issue_id = i.id
    WHERE g.issue_id IN ${sql([...issues])} AND g.kind = 'owner' AND g.passed_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM factory.matters_later l
      WHERE l.matter_id = 'gate_' || g.id AND l.ended_at IS NULL AND (l.until IS NULL OR l.until > now())
    )
    ORDER BY g.created_at, g.id`
  return rows.map((raw) => gateQuestionOf(GateRow.parse(raw)))
}

/**
 * The open questions of these Issues for the chat and the change, Decisions and owner gates, the oldest first. One he put
 * off ("Not now") rests off both until its time; Yours keeps it, under its later list, with its answers
 * (`questionsById`).
 */
export async function questionsOfIssues(sql: SQL, issues: readonly string[]): Promise<Question[]> {
  if (issues.length === 0) return []
  const notRested = sql`NOT EXISTS (
    SELECT 1 FROM factory.matters_later l
    WHERE l.matter_id = d.id AND l.ended_at IS NULL AND (l.until IS NULL OR l.until > now())
  )`
  const [decisions, gates] = await Promise.all([
    openOf(sql, sql`d.issue_id IN ${sql([...issues])} AND ${notRested}`),
    gatesOf(sql, issues),
  ])
  return [...decisions, ...gates].toSorted((a, b) => a.askedAt.localeCompare(b.askedAt))
}

/** The open questions of these Decisions, by id. */
export async function questionsById(sql: SQL, ids: readonly string[]): Promise<Map<string, Question>> {
  const found = ids.length === 0 ? [] : await openOf(sql, sql`d.id IN ${sql([...ids])}`)
  return new Map(found.map((question) => [question.id, question]))
}

/**
 * What the agents under these chats asked since then: what is open with him, and what was answered. A chat's work is its
 * own filings and the steps of the plans it holds; a work repo's is in none.
 */
export async function readChatQuestions(sql: SQL, threads: readonly number[], since: Date): Promise<ChatQuestion[]> {
  const work = await readChatWork(sql, threads)
  const chats = new Map<string, number[]>()
  for (const [thread, entries] of work) {
    for (const { issue } of entries) {
      if (issue) chats.set(issue.id, [...(chats.get(issue.id) ?? []), thread])
    }
  }
  if (chats.size === 0) return []
  const found = await read(
    sql,
    sql`d.issue_id IN ${sql([...chats.keys()])} AND d.asked_at > ${since}
      AND (d.answered_at IS NOT NULL OR (${decisionAtOwner(sql)}))`,
  )
  return found.flatMap((one) => (chats.get(one.question.issue) ?? []).map((thread) => ({ ...one, thread })))
}
