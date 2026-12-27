// What was said and what was decided for him, of one plan: `decided` of plan.md (his words), then the choices the plan's
// Issues stated on their ships and the sentences of its rows' `decided` that name nobody. A read over stored facts.
// Undo is a message and no machine that reverts: the read gives the message and says whether it was sent.

import type { SQL } from 'bun'
import * as z from 'zod'
import { PLAN_SHIPPED_OUTCOMES, PLAN_WORDS_MAX, type PlanChoice, type PlanWordsModel } from '@software-factory/contract'
import { servedFolderRows } from '@software-factory/contract/plan-folder'
import { FILING_ACTS } from '../kernel/filing-acts.ts'
import { boundedRead } from './bounded.ts'
import { reusedRows } from './chain.ts'
import { splitDecided } from './decided.ts'
import { PLAN_OUTCOME_SQL } from './plan-outcome.ts'
import { readFolderRows } from './plan-rows.ts'
import { storedPlanName } from './short-name.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'

const TIMEOUT_MS = 5_000
const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)
/** A sentence about him is his business, not a choice made for him. */
const NAMES_OWNER = /\bthe owner\b/i

const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value)

const Plan = z.object({ name: z.string().nullable(), title: z.string().nullable(), decided: z.unknown() })
const Said = z.array(z.object({ date: z.string(), words: z.string() })).catch([])
const RowHead = z.object({ repo: z.string().optional() }).catch({})
const RowFacts = z.object({ decided: z.string() }).catch({ decided: '' })
const Filed = z.object({ row_key: z.string(), issue_id: z.string() })
const IssueRepo = z.object({ id: z.string(), repo: z.string() })
const Ship = z.object({ issue_id: z.string(), at: z.date(), decided: z.unknown() })
const Lines = z.array(z.string()).catch([])
const HisMessage = z.object({ thread: z.number().int(), n: z.coerce.number().int(), text: z.string() })
const Sent = z.object({ id: z.string(), n: z.coerce.number().int() })
const Act = z.object({ message: z.coerce.number().int(), target: z.string(), outcome: z.string().nullable() })

export const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+(?=[A-Z"'`(])/)
    .map((one) => one.trim())
    .filter((one) => one !== '')

/** A row's sentences, each with the "Revert:" sentence that follows it: that one is no choice of its own. */
export const rowChoices = (text: string): { text: string; revert: string | null }[] => {
  const choices: { text: string; revert: string | null }[] = []
  for (const one of sentences(text)) {
    const before = choices.at(-1)
    if (!one.startsWith('Revert:')) choices.push({ text: one, revert: null })
    // a sentence that names him is left out, this one like any other
    else if (before && !NAMES_OWNER.test(one))
      before.revert = one.slice('Revert:'.length).trim().replace(/\.$/, '') || null
  }
  return choices
}

/** The list is headed "Decided for you": a choice that opens with "Decided: " itself would show that word twice. */
const choiceOf = (choice: string): string => choice.replace(/^Decided:\s*/, '')

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.!]$/, '')

const sha = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex')

const numberOf = (issue: string): string => issue.replace(/^issue_/, '')

interface Line {
  text: string
  choice: string
  revert: string | null
  issue: string | null
  row: string | null
  statedAt: string | null
  /** the row sentence that says this, where one does: its undo id stands for the life of the choice */
  sentence: { row: string; text: string } | null
}

const undoOf = (plan: string, project: string, line: Line): PlanChoice['undo'] => {
  const about = line.issue === null ? `row ${line.row}` : `Issue ${numberOf(line.issue)}`
  const how = line.revert === null ? '' : `. Its lead wrote: ${line.revert}`
  return {
    // a sentence a row states is one message before and after the row is filed and its Issue ships
    id:
      line.sentence === null
        ? `undo:${line.issue}:${sha(line.text)}`
        : `undo:row:${sha(`${project}:${line.sentence.row}:${line.sentence.text}`)}`,
    text: `Undo this in ${plan}: ${line.choice.replace(/\.$/, '')} (${about})${how}`,
  }
}

/** Null: no such plan, or one of a work project for the read token. */
export async function readPlanWords(
  sql: SQL,
  input: { now: Date; id: string; redact?: boolean },
): Promise<PlanWordsModel | null> {
  const { id } = input
  const redact = input.redact === true
  const [project = '', name = ''] = id.split('/')
  const openProjects = redact ? await loadOpenProjects(sql) : []
  const hidden = (repo: string): boolean => redact && isWorkRepo(repo, openProjects)
  if (hidden(project)) return null
  const folder = (await readFolderRows(sql, project)).get(project) ?? []
  // which rows there are and which Issue a row names is the plan folder's one rule
  const served = servedFolderRows(folder, new Set())
  const rows = served.filter((one) => one.plan === name)
  const heads = new Map(folder.map((stored) => [stored.key, RowHead.parse(stored.head ?? {})]))
  const filed = new Map(
    (
      (await sql`SELECT row_key, issue_id FROM factory.planning_filed_rows WHERE project = ${project}`) as unknown[]
    ).map((raw) => {
      const row = Filed.parse(raw)
      return [`${project}:${row.row_key}`, row.issue_id] as const
    }),
  )
  // a key filed for another row that has closed is no Issue of this one (the chain's rule)
  for (const ref of await reusedRows(
    sql,
    served.map(({ row }) => ({ project, row })),
    filed,
  ))
    filed.delete(ref as `${string}:${string}`)

  return boundedRead(sql, TIMEOUT_MS, async (tx) => {
    const found: unknown[] = await tx`SELECT name, title, decided FROM factory.plans WHERE id = ${id}`
    const plan = found[0] === undefined ? undefined : Plan.parse(found[0])
    const rowsOf = rows.map(({ row }) => ({
      key: row.key,
      issue: row.issue === undefined ? (filed.get(`${project}:${row.key}`) ?? null) : `issue_${row.issue}`,
      repo: heads.get(row.key)?.repo ?? project,
      decided: RowFacts.parse(row.facts ?? {}).decided,
    }))
    const rowIssues = rowsOf.flatMap((row) => (row.issue?.startsWith('issue_') ? [row.issue] : []))
    const theirs = rowIssues.length === 0 ? tx`false` : tx`id IN ${tx(rowIssues)}`
    const issues = ((await tx`SELECT id, repo FROM factory.issues WHERE plan = ${id} OR ${theirs}`) as unknown[]).map(
      (raw) => IssueRepo.parse(raw),
    )
    if (plan === undefined && rows.length === 0 && issues.length === 0) return null

    const shown = issues.filter((issue) => !hidden(issue.repo)).map((issue) => issue.id)
    const ships =
      shown.length === 0
        ? []
        : (
            (await tx`
              SELECT issue_id, at, payload->'decided' AS decided FROM factory.issue_events
              WHERE issue_id IN ${tx(shown)} AND kind = 'shipped' AND result = 'applied' AND payload ? 'decided'
              ORDER BY at DESC, issue_id DESC, version DESC`) as unknown[]
          ).map((raw) => Ship.parse(raw))
    const stated: Line[] = rowsOf
      .filter((row) => !hidden(row.repo))
      .flatMap((row) =>
        rowChoices(row.decided)
          .filter(({ text }) => !NAMES_OWNER.test(text))
          .map(({ text, revert }) => ({
            text,
            choice: choiceOf(text),
            revert,
            issue: row.issue,
            row: row.key,
            statedAt: null,
            sentence: { row: row.key, text },
          })),
      )
    const saidOf = (line: Line): string => `${line.issue ?? line.row}:${flat(line.choice)}`
    const inRows = new Map(stated.map((line) => [saidOf(line), line.sentence]))
    const shippedLines: Line[] = ships.flatMap((ship) =>
      Lines.parse(json(ship.decided)).map((text) => {
        const split = splitDecided(text)
        const line = {
          text,
          choice: choiceOf(split.choice ?? text),
          revert: split.revert,
          issue: ship.issue_id,
          row: null,
          statedAt: ship.at.toISOString(),
          sentence: null,
        }
        return { ...line, sentence: inRows.get(saidOf(line)) ?? null }
      }),
    )
    const named = storedPlanName(id, plan)
    // one sentence stated twice for one Issue, on a ship and in its row, is one choice: the ship's line stands first
    const once = new Map<string, Line>()
    for (const line of [...shippedLines, ...stated]) if (!once.has(saidOf(line))) once.set(saidOf(line), line)
    const choices = [...once.values()].map((line) => [undoOf(named, project, line).id, line] as const)
    const kept = choices.slice(0, PLAN_WORDS_MAX)

    const sent =
      kept.length === 0
        ? []
        : (
            (await tx`SELECT id, n FROM factory.thread_messages WHERE id IN ${tx(kept.map(([key]) => key))}`) as unknown[]
          ).map((raw) => Sent.parse(raw))
    const askedAt = new Map(sent.map((message) => [message.id, message.n]))
    const acts =
      sent.length === 0
        ? []
        : (
            (await tx`
              SELECT a.message, a.target, ${tx.unsafe(PLAN_OUTCOME_SQL)} AS outcome
              FROM factory.thread_acts a JOIN factory.issues i ON i.id = a.target AND i.state = 'closed'
              WHERE a.message IN ${tx(sent.map((message) => message.n))} AND a.act IN ${tx([...FILING_ACTS])}
              ORDER BY a.at, a.id`) as unknown[]
          ).map((raw) => Act.parse(raw))
    const backIn = new Map(acts.filter((act) => SHIPPED.has(act.outcome ?? '')).map((act) => [act.message, act.target]))

    const said = Said.parse(json(plan?.decided) ?? []).toSorted((a, b) => b.date.localeCompare(a.date))
    // his words are in no answer to the read token, and neither is where they stand
    const his =
      redact || said.length === 0
        ? []
        : (
            (await tx`
              SELECT thread, n, text FROM factory.thread_messages
              WHERE author = 'owner' AND thread IN (
                SELECT thread FROM factory.thread_plans WHERE project = ${project} AND plan = ${name})
              ORDER BY n`) as unknown[]
          ).map((raw) => {
            const message = HisMessage.parse(raw)
            return { ...message, text: flat(message.text) }
          })

    return {
      at: input.now.toISOString(),
      plan: id,
      said: said.slice(0, PLAN_WORDS_MAX).map((entry) => {
        const words = flat(entry.words)
        const message = words === '' ? undefined : his.find((one) => one.text.includes(words))
        return { ...entry, message: message ? { thread: message.thread, n: message.n } : null }
      }),
      saidHidden: Math.max(0, said.length - PLAN_WORDS_MAX),
      decided: kept.map(([key, { text: _text, sentence, ...line }]) => {
        const n = askedAt.get(key)
        return {
          ...line,
          undo: undoOf(named, project, { ...line, text: _text, sentence }),
          asked: n !== undefined,
          takenBackIn: n === undefined ? null : (backIn.get(n) ?? null),
        }
      }),
      decidedHidden: choices.length - kept.length,
    }
  })
}
