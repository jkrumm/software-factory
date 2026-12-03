import type { SpecSource } from '@software-factory/contract'
import * as z from 'zod'

/**
 * Where a Spec revision goes, by rule alone (Issue 1096, Issue 2732, Issue 4619): only an owner gate's Spec waits for the
 * owner (and a Replan that names a gate's plan row); a lead's Spec is its plan. No workflow reads a Spec.
 */

/** Reads of a revision's content that fail before it reaches the owner unread; the wait between them. */
export const SPEC_PATH_MAX_TRIES = 3
export const SPEC_PATH_BACKOFF_MS = 5 * 60_000

/** What the factory holds about where a Spec came from. */
export interface SpecOrigin {
  /** the Issue is a project's Replan */
  replan: boolean
  /** factory-triage set `checkpoint: spec` when it settled the Issue (events before NL64) */
  triaged: boolean
  /** the filer set `checkpoint: gate` (`spec` is read as none, NL64): only the owner's own verdict ends it, so no screen settles it */
  gate: boolean
  /** a Replan's project: the keys of its plan rows that say `checkpoint: gate`; empty for any other Issue */
  gateRows: readonly string[]
}

/** Who made the Spec owed: the Replan's own proposal, triage's flag, the filer's gate, or the lead's judgment. */
export function specSourceOf(origin: SpecOrigin): SpecSource {
  if (origin.replan) return 'replan'
  if (origin.triaged) return 'triage'
  if (origin.gate) return 'filer'
  return 'lead'
}

/**
 * The changes a Replan's Spec proposes, as its fenced `replan` block states them (the Replan playbook, step 4). Strict and
 * with every key required bar `free` (added later; a block without it frees no row): `artifact submit` refuses a Replan
 * Spec whose block leaves one out or misnames one, so no rule reads a guess.
 */
const ReplanBlock = z.strictObject({
  /** the plan rows the proposal adds, changes or drops, by key: every change to a row but a removed `after` */
  plan: z.array(z.string()),
  /** the plan rows whose only change is an `after` entry taken out */
  free: z.array(z.string()).default([]),
  edges: z.strictObject({ add: z.array(z.unknown()), remove: z.array(z.unknown()) }),
  cancel: z.array(z.unknown()),
})
export type ReplanBlock = z.infer<typeof ReplanBlock>

const REPLAN_FENCE = /```replan[ \t]*(?:\r?\n)?([\s\S]*?)```/

/** The Replan block of a Spec, or why none can be read. */
export function readReplanBlock(content: string): { block: ReplanBlock; error: null } | { block: null; error: string } {
  const body = REPLAN_FENCE.exec(content)?.[1]
  if (body === undefined) return { block: null, error: 'it has no fenced `replan` block' }
  let raw: unknown
  try {
    raw = JSON.parse(body)
  } catch (error) {
    return {
      block: null,
      error: `its \`replan\` block is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  const parsed = ReplanBlock.safeParse(raw)
  return parsed.success
    ? { block: parsed.data, error: null }
    : { block: null, error: `its \`replan\` block does not fit: ${z.prettifyError(parsed.error)}` }
}

export interface RuleInput {
  origin: SpecOrigin
  content: string
}

export type RuleOutcome = { outcome: 'passed' | 'settled'; reason: string }

/**
 * Where a Spec revision goes, by rule alone (Issue 2732: no workflow reads a Spec):
 * - `owner`: it waits for the owner's verdict, and he is paged;
 * - `settled`: it waits, and the factory settles it by rule with its own looks_good;
 * - `plan`: the lead's plan. It does not wait and pages no one; the owner may still comment on it at any time.
 */
export type SpecPath = { path: 'owner' | 'settled' | 'plan'; reason: string }

/** The reason a lead's Spec carries: what `artifact submit` answers and its path row records. */
export const PLAN_REASON = "a lead's Spec is its plan: it does not wait for the owner"

/** A row as a Replan block may name it: its key, or `<project>:<key>`. */
const rowKeyOf = (named: string): string => named.slice(named.lastIndexOf(':') + 1)

/**
 * Only the gate waits for the owner, everything else is the lead's plan:
 * - a Spec of an owner gate (`checkpoint: gate`): only his own verdict ends it;
 * - a Replan is settled by rule (its lead applies it on the factory's looks_good, so a cancel needs no verdict: his reopen
 *   undoes it), unless a row its block names under `plan` is a gate. One stored before submit read the block, with a block
 *   that does not parse, stays his.
 */
export function specPathOf(input: RuleInput): SpecPath {
  if (input.origin.gate) {
    return { path: 'owner', reason: 'an owner gate: only the owner gives its verdict' }
  }
  if (!input.origin.replan) return { path: 'plan', reason: PLAN_REASON }
  const { block } = readReplanBlock(input.content)
  if (!block) return { path: 'owner', reason: 'a Replan whose replan block is missing or does not parse' }
  const gates = block.plan.map(rowKeyOf).filter((row) => input.origin.gateRows.includes(row))
  if (gates.length > 0) {
    return { path: 'owner', reason: `a Replan that changes an owner gate's plan row: ${gates.join(', ')}` }
  }
  return { path: 'settled', reason: "a Replan that changes no owner gate's plan row" }
}

/**
 * The path of a revision that waits: the owner's pass, or the factory's settle. A lead's plan that waits all the
 * same (handed over before Issue 2732, or revised while its Issue still waited on it) is settled, so its Issue works again.
 */
export function routeSpecByRule(input: RuleInput): RuleOutcome {
  const { path, reason } = specPathOf(input)
  return { outcome: path === 'owner' ? 'passed' : 'settled', reason }
}

/** The note the lead hears when the factory settles its Spec by rule. */
export const settledNote = (reason: string): string =>
  `The factory settled it without the owner: ${reason}. Build on your defaults; the owner can still overrule them with a note.`
