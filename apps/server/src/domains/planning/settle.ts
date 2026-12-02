import {
  type IssueKind,
  type IssueSize,
  REFINED_KINDS,
  type RefinedKind,
  type TriageAnswer,
  type TriageCandidate,
  type TriageRequest,
} from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'

/** What triage knows of one Issue that is still `settling`. */
export interface SettlingFacts {
  issue: IssueId
  repo: string
  title: string
  kind: IssueKind
  origin: string
  filedAt: Date
  /** a check, a job or a monitor filed it: the edges are known (none) */
  fromAlert: boolean
  /** the filer stated the edges (`--after`, or `--alone` for none): they are final, triage adds none */
  statedEdges: boolean
  /** the words it was filed with: the signal's text, empty when it has none */
  text: string
  /** the owner's `prio` of it, 0 when he ranked none */
  prio: number
}

/** What triage corrected or flagged on the Issue when it settled it. */
export interface Refinement {
  kind?: RefinedKind | undefined
  /** `spec`: a new public surface, a data model, a dependency of weight or an unseen screen: the lead owes a Spec first */
  checkpoint?: 'spec' | undefined
  /** triage's size of the work, kept on the Issue: the light seat's rule reads it */
  size?: IssueSize | undefined
}

/** The open Issues of the repo, other than this one, that an edge may name. */
export const MAX_CANDIDATES = 40

/**
 * Deterministic first. An incident, an Issue an alert filed (a failing check, a job, a monitor) and an Issue with
 * nothing open beside it in its repo need no model: settle now. Anything else (a person's or an agent's request, a plan
 * row, a GitHub issue) needs its size (and kind): the light seat's rule reads the size, and an Issue settled with none
 * never reached it (NL51). It is `size`: `factory-triage` is asked with no candidates, so it can name no edge, and its
 * kind, size and Spec flag are taken. Triage adds no edge: an edge between Issues is the filer's (`--after`, a plan row)
 * or the plan steward's, which reads an Issue that still waits (`app/loops/plan-steward.ts`).
 */
export function settleRule(facts: SettlingFacts, candidates: readonly TriageCandidate[]): 'now' | 'size' {
  if (facts.kind === 'incident' || facts.fromAlert) return 'now'
  if (facts.statedEdges || refinable(facts)) return 'size'
  return candidates.length === 0 ? 'now' : 'size'
}

/** An owner's or an agent's request, not an alert or an incident: its kind is a guess triage may correct. */
function refinable(facts: Pick<SettlingFacts, 'kind' | 'origin' | 'fromAlert'>): boolean {
  return facts.kind !== 'incident' && !facts.fromAlert && (facts.origin === 'you' || facts.origin === 'factory')
}

/**
 * Triage's `spec` flag stands only on work of a session or more. An hour's change (or one triage could not size) is its
 * lead's to decide: the owner said on 2026-11-14 that a one-line limit raise (Issue 1024) and four more Specs triage made
 * owed should not have reached him (Issue 1096).
 */
const SPEC_SIZES: readonly string[] = ['medium', 'large']

export function settleRequest(
  facts: SettlingFacts,
  candidates: readonly TriageCandidate[],
  clean: (text: string) => string,
): Extract<TriageRequest, { mode: 'settle' }> {
  return {
    mode: 'settle',
    repo: facts.repo,
    candidates: candidates.slice(0, MAX_CANDIDATES).map((c) => ({ ...c, title: clean(c.title).slice(0, 500) || c.id })),
    issue: {
      id: facts.issue,
      title: clean(facts.title).slice(0, 500) || facts.issue,
      text: clean(facts.text).slice(0, 8_000),
      kind: facts.kind,
      origin: facts.origin,
    },
  }
}

export type SettleChecked = { ok: true; reason: string; refinement: Refinement } | { ok: false; why: string }

/**
 * What a settle answer may change: the kind of a request (a guess a person or an agent made), the size, and the Spec flag
 * (not where the filer stated its edges: it decided that). Its edges are never read: triage adds none.
 */
export function checkSettle(
  facts: Pick<SettlingFacts, 'kind' | 'origin' | 'fromAlert' | 'statedEdges'>,
  answer: TriageAnswer,
): SettleChecked {
  if (answer.amend !== null) return { ok: false, why: 'a settle answer amends nothing' }
  const refined =
    refinable(facts) &&
    answer.kind &&
    (REFINED_KINDS as readonly string[]).includes(answer.kind) &&
    answer.kind !== facts.kind
      ? (answer.kind as RefinedKind)
      : undefined
  const checkpoint =
    !facts.statedEdges &&
    facts.kind !== 'incident' &&
    answer.checkpoint === 'spec' &&
    SPEC_SIZES.includes(answer.size ?? '')
      ? 'spec'
      : undefined
  return { ok: true, reason: answer.reason, refinement: { kind: refined, checkpoint, size: answer.size ?? undefined } }
}
