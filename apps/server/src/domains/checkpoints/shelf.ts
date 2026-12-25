/**
 * The library's shelf (`factory read library`): what is a document, what kind it is, and whether it is current or past.
 * Pure and computed at each read; nothing is stored or deleted. Past is a place in the list, and search finds it.
 */

/** A plan over, or a document he has not touched, for this long: past. */
const PAST_DAYS = 14
const DAY_MS = 86_400_000
const WORDS_A_MINUTE = 220

export type DocumentKind = 'plan' | 'study' | 'pictures' | 'choice' | 'record'

export const minutesOf = (words: number): number => Math.max(1, Math.round(words / WORDS_A_MINUTE))

/** The title of an Issue's Report that was written to be read: every other one is its lead's evidence. */
const WRITTEN_TO_BE_READ = /^(research|plan|lens|concept)\b/i

/**
 * Whether an artifact is a document. Specs and Decisions are not. A Report its Issue owns is the lead's evidence and stays
 * at the Issue, unless he commented on it, it asks him, it is a page of a collection, or its title says it is a study or
 * a plan.
 */
export function isDocument(artifact: {
  kind: string
  title: string
  issueId: string | null
  asked: boolean
  ownerCommented: boolean
  collected: boolean
}): boolean {
  if (artifact.kind === 'concept') return true
  if (artifact.kind !== 'report') return false
  if (artifact.issueId === null) return true
  return artifact.asked || artifact.ownerCommented || artifact.collected || WRITTEN_TO_BE_READ.test(artifact.title)
}

const CHOICE =
  /\byour (decision|ruling|sign-off)|decisions? (are|is) yours|\bto agree on\b|\bcandidates\b|\bdirections\b|\bblind test\b|\bthree looks\b/i
const PLAN = /^plan\b|\bplan:|: (the )?plan\b|\bconcept\b|\bstrategy\b|\broadmap:/i
const PICTURES = /\bshots?\b|screenshots?|\bpictures?\b|\bsketch|\bmock|before and after|contact sheets|\bicon\b/i
const STUDY =
  /^(research|lens|design [def]\d|d\d\d\b)|\blens|\bstudy\b|\baudit|\banalysis\b|\breview\b|\bmeasured\b|\btest\b|\binvestigat|\bspike\b|\bsurvey\b|\bcompar/i

/** By its title, the first that fits: what asks him to pick, a plan, pictures, a study, else a record. */
export function kindOf(document: { kind: string; title: string; asked: boolean }): DocumentKind {
  if (document.asked || CHOICE.test(document.title)) return 'choice'
  if (document.kind === 'concept' || PLAN.test(document.title)) return 'plan'
  if (PICTURES.test(document.title)) return 'pictures'
  if (STUDY.test(document.title)) return 'study'
  return 'record'
}

export interface ShelfDocument {
  id: string
  kind: DocumentKind
  /** its newest revision */
  writtenAt: Date
  /** the last time he or a writer touched it: written, revised, opened, read or commented */
  touchedAt: Date
  /** the plans it belongs to that the server holds */
  plans: readonly string[]
  /** an open question, a comment of his without an answer, or a pin */
  held: boolean
}

export interface ShelfPlan {
  /** since when every row of it is closed, or the owner closed it; null while it is open */
  overSince: Date | null
}

/**
 * The plans (of those the document belongs to) it is current under; `null` for a current document that stands without a
 * plan; an empty list for a past one. Past: its plan is over for 14 days, or a newer document of the same kind stands at
 * the same plan, or it has no plan and was not touched for 14 days. A held document is never past.
 */
export function shelve(
  documents: readonly ShelfDocument[],
  plans: ReadonlyMap<string, ShelfPlan>,
  now: Date,
): Map<string, readonly (string | null)[]> {
  const stale = (at: Date): boolean => now.getTime() - at.getTime() >= PAST_DAYS * DAY_MS
  // the newest of each kind at each plan; a tie goes to the later id, so one of them stays
  const newest = new Map<string, ShelfDocument>()
  const slot = (plan: string, kind: DocumentKind) => `${plan} ${kind}`
  for (const document of documents) {
    for (const plan of document.plans) {
      const known = newest.get(slot(plan, document.kind))
      const after =
        !known ||
        document.writtenAt > known.writtenAt ||
        (document.writtenAt.getTime() === known.writtenAt.getTime() && document.id > known.id)
      if (after) newest.set(slot(plan, document.kind), document)
    }
  }
  const placed = new Map<string, readonly (string | null)[]>()
  for (const document of documents) {
    if (document.plans.length === 0) {
      placed.set(document.id, document.held || !stale(document.touchedAt) ? [null] : [])
      continue
    }
    const under = document.plans.filter((plan) => {
      const over = plans.get(plan)?.overSince ?? null
      if (over && stale(over)) return false
      return newest.get(slot(plan, document.kind)) === document
    })
    placed.set(document.id, document.held && under.length === 0 ? document.plans : under)
  }
  return placed
}
