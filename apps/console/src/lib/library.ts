import type { LibraryDocument, LibraryModel, LibraryPlan } from '@software-factory/contract'
import { format } from './format.ts'
import { planCount } from './plan-roadmap.ts'

/** What the Library (`/documents`) makes of `GET /v1/library`: the order, the folds and the words of a row. */

/** Plans with their documents shown at most; the rest fold. */
const OPEN_PLANS = 10
/** Documents without a plan shown before the rest fold. */
const OPEN_LOOSE = 8

const dayOf = (at: Date): string => `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`

/** "today 15:46", "yesterday", "23 Dec", and the year where it is another one. */
export function whenWords(iso: string, now: number): string {
  const at = new Date(iso)
  if (dayOf(at) === dayOf(new Date(now))) return `today ${format.time(at)}`
  if (dayOf(at) === dayOf(new Date(now - 86_400_000))) return 'yesterday'
  return at.getFullYear() === new Date(now).getFullYear() ? format.date(at, 'day') : format.date(at)
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

export interface RowMark {
  words: string
  /** `new`: his or new for him; `act`: an act of his helps */
  tone: 'new' | 'act'
}

/** The one mark of a row, the first that holds: his comments that are sent, new, changed, or written for another number of steps. */
export function markOf(document: LibraryDocument, sent: number, planSteps: number | null): RowMark | null {
  if (sent > 0) return { words: `${count(sent, 'comment')} sent`, tone: 'new' }
  if (document.mark) return { words: document.mark, tone: 'new' }
  if (planSteps !== null && planSteps > 0 && document.writtenFor !== null && document.writtenFor !== planSteps)
    return { words: `written for ${count(document.writtenFor, 'step')}`, tone: 'act' }
  return null
}

/** Documents he never opened, each once: the rail's "N new". The same mark the Documents page puts on a row. */
export const newDocuments = ({ current, asks }: Pick<LibraryModel, 'current' | 'asks'>): number =>
  new Set(
    [...current.flatMap((plan) => plan.documents), ...asks].filter((one) => one.mark === 'new').map((one) => one.id),
  ).size

/** "52 of 72 shipped", with the plan's state where it says more than the figure. */
export function planStateWords(plan: Pick<LibraryPlan, 'state' | 'built' | 'total'>): string {
  const figure = plan.total > 0 ? planCount(plan) : null
  const word = { later: 'later', proving: 'being measured', waiting: 'waiting', building: null, over: null }[
    plan.state ?? 'building'
  ]
  return [word, figure].filter(Boolean).join(', ')
}

/** The tabs of the page: every document, the plans, the pictures, and what agents wrote for agents. */
export const DOCUMENT_KINDS = ['all', 'plans', 'pictures', 'agents'] as const
export type DocumentKind = (typeof DOCUMENT_KINDS)[number]

export const ofKind = (document: LibraryDocument, kind: DocumentKind): boolean =>
  kind === 'plans' ? document.kind === 'plan' : kind === 'pictures' ? document.kind === 'pictures' : true

const newestFirst = (a: LibraryDocument, b: LibraryDocument): number =>
  b.at.localeCompare(a.at) || b.id.localeCompare(a.id)

export interface LibraryShelves {
  /** never opened, newest first; not repeated under its plan */
  fresh: LibraryDocument[]
  plans: LibraryPlan[]
  /** the documents without a plan, newest first */
  loose: LibraryDocument[]
  /** behind "N more": the plans past the first ten or being measured, and the older documents without a plan */
  rest: { plans: LibraryPlan[]; loose: LibraryDocument[] }
}

/** Every document stands once: new to him first, else under the first plan that holds it. */
export function shelvesOf(model: Pick<LibraryModel, 'current' | 'asks'>, kind: DocumentKind): LibraryShelves {
  const all = [...model.current.flatMap((group) => group.documents), ...model.asks]
  const fresh = [...new Map(all.filter((one) => one.mark === 'new').map((one) => [one.id, one])).values()]
    .filter((one) => ofKind(one, kind))
    .toSorted(newestFirst)
  const taken = new Set(fresh.map((one) => one.id))
  const own = (documents: readonly LibraryDocument[]): LibraryDocument[] =>
    documents.filter((one) => {
      if (taken.has(one.id) || !ofKind(one, kind)) return false
      taken.add(one.id)
      return true
    })
  const planned = model.current
    .filter((group) => group.plan !== null)
    .map((group) => ({ ...group, documents: own(group.documents) }))
    .filter((group) => group.documents.length > 0)
  const shown = planned.filter((group) => group.state !== 'proving').slice(0, OPEN_PLANS)
  const loose = own(model.current.filter((group) => group.plan === null).flatMap((group) => group.documents)).toSorted(
    newestFirst,
  )
  return {
    fresh,
    plans: shown,
    loose: loose.slice(0, OPEN_LOOSE),
    rest: { plans: planned.filter((group) => !shown.includes(group)), loose: loose.slice(OPEN_LOOSE) },
  }
}

/** Where he stopped in a document, as its card says it; null where nothing was kept. */
export function stopWords(stop: { at: string | null; part: number } | null, minutes: number): string | null {
  if (!stop) return null
  if (stop.part >= 0.95) return 'read'
  if (stop.at) return `at "${stop.at}"`
  const done = Math.round(stop.part * minutes)
  return done > 0 ? `${done} of ${minutes} min` : null
}

/** What became of his comments on one document, as a sentence. */
export function commentWords(entry: LibraryModel['comments'][number], now: number): string {
  if (entry.count > 0) return `${count(entry.count, 'comment')} sent, ${whenWords(entry.since, now)}, not answered yet`
  const became = [
    entry.applied > 0 ? `${entry.applied} in the text` : null,
    entry.deferred > 0 ? `${entry.deferred} put off` : null,
    entry.declined > 0 ? `${entry.declined} declined` : null,
  ].filter(Boolean)
  return `${became.join(', ')}. ${whenWords(entry.since, now)}`
}

/** A title under its plan: without "Plan:" and without the plan's name, which stands beside it. */
export function titleIn(title: string, plan: string | null): string {
  const bare = title.replace(/^Plan: /, '')
  if (!plan || !bare.startsWith(`${plan}: `)) return bare
  const rest = bare.slice(plan.length + 2)
  return rest.charAt(0).toUpperCase() + rest.slice(1)
}

/** A line of a record, not a sentence for a person: a time with its zone, a commit, a field or a sitting's ledger. */
const RECORD_LINE = [
  /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/,
  /[([]?[+-]\d{2}:\d{2}[)\]]?/,
  /^(Window|Probe|Version|Source|Head|Commit|Base|Scope|Run):/,
  /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/,
  / · .*\b(sitting|rows?)\b/,
]

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** ISO days inside a text as a person says them. */
export const plainDays = (text: string): string =>
  text.replace(/\b\d{4}-(\d{2})-(\d{2})\b/g, (iso, month: string, day: string) => {
    const name = MONTHS[Number(month) - 1]
    return name ? `${Number(day)} ${name}` : iso
  })

/** A document's first sentence as the page says it; empty where it is a record line. */
export function plainSentence(sentence: string): string {
  // a date before a full stop at the start is a version line: what follows it is judged alone
  const text = sentence.replace(/^\d{1,2} \w+ \d{4}\. /, '')
  return RECORD_LINE.some((shape) => shape.test(text)) ? '' : plainDays(sentence)
}

/** Where a plan's name leads: its project's plan tab (`<project>/<plan>`). */
export const projectOfPlan = (plan: string): string => plan.split('/')[0] ?? plan
