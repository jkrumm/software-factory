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

export interface LibraryShelves {
  plans: LibraryPlan[]
  morePlans: LibraryPlan[]
  /** built and being measured, or with figures and no document: one line */
  measuring: LibraryPlan[]
  /** the documents without a plan, newest first */
  loose: LibraryDocument[]
  moreLoose: LibraryDocument[]
}

export function shelvesOf(model: Pick<LibraryModel, 'current'>): LibraryShelves {
  const planned = model.current.filter((group) => group.plan !== null)
  const quiet = (group: LibraryPlan): boolean => group.state === 'proving' || group.documents.length === 0
  const shown = planned.filter((group) => !quiet(group))
  const loose = model.current
    .filter((group) => group.plan === null)
    .flatMap((group) => group.documents)
    .toSorted((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
  return {
    plans: shown.slice(0, OPEN_PLANS),
    morePlans: shown.slice(OPEN_PLANS),
    measuring: planned.filter(quiet),
    loose: loose.slice(0, OPEN_LOOSE),
    moreLoose: loose.slice(OPEN_LOOSE),
  }
}

/** The figures measured for him, newest first, with the plan each stands at. */
export function measuredOf(model: Pick<LibraryModel, 'current'>) {
  const seen = new Map<string, { id: string; words: string; plan: string; at: string }>()
  for (const group of model.current)
    for (const one of group.measurements)
      seen.set(one.id, {
        id: one.id,
        words: plainSentence(one.sentence) || one.title,
        plan: group.name ?? '',
        at: one.at,
      })
  return [...seen.values()].toSorted((a, b) => b.at.localeCompare(a.at))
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
