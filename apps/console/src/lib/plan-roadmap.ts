import {
  type PlanClosingCard,
  type PlanRoadmapDone,
  type PlanEnd,
  type PlanRoadmapEntry,
  type PlanRoadmapInitiative,
  type PlanRoadmapLater,
  type PlanRoadmapMark,
  type PlanRoadmapWindow,
  type PlanRoadmapModel,
  type PlanNow,
  shownPlanGroups,
  STATE_LABELS,
} from '@software-factory/contract'
import { format } from './format.ts'

/** A finished plan's count, as its chat row gives it: its build rows done; a plan with none counts what it shipped. */
export const doneCount = ({
  built,
  total,
  shipped,
}: Pick<PlanRoadmapDone, 'built' | 'total' | 'shipped'>): { built: number; total: number } =>
  total > 0 ? { built, total } : { built: shipped, total: shipped }

/** The one count of a plan's bar; null: the roadmap no longer carries the plan. */
export const planCount = ({ built, total }: { built: number | null; total: number | null }): string | null =>
  built === null || total === null ? null : `${built} of ${total} shipped`

/** The project of a plan id (`<project>/<plan>`), where its Plan tab is. */
export const projectOfPlan = (plan: string): string => plan.split('/')[0] ?? plan

/** A date as the plans read it: the gates are UTC dates. */
const dayWords = (at: number): string => format.date(at, 'day', { timeZone: 'UTC' })

/** One plan's state, the word of `now` in the read (`kernel/plan-state.ts` on the server). */
export type PlanWord = PlanNow['state']

/** How a document found its plan, in the reader's words. */
export const DOCUMENT_HOWS: Record<PlanRoadmapEntry['documents'][number]['how'], string> = {
  stated: 'named by its writer',
  issue: 'from its Issue',
  named: 'named in the plan',
  session: 'written while planning',
  title: 'the plan is in its title',
}

/** The dot of a plan's line: green at work, amber where it waits for him, grey else (and where its state is not known). */
export const planTone = (plan: { state: PlanWord | null; holder: string | null }): 'good' | 'warn' | 'neutral' =>
  plan.state === 'building' ? 'good' : plan.state === 'waiting' && plan.holder === 'you' ? 'warn' : 'neutral'
export const PLAN_WORDS: Record<PlanWord, string> = {
  building: 'Building',
  waiting: 'Waiting',
  proving: STATE_LABELS.proving,
  over: 'Over',
  later: 'Later',
}

/** The words of an entry's phase, for an answer kept from before the read carried `now`. */
const PHASE_STATE: Record<PlanRoadmapEntry['phase'], PlanWord> = {
  building: 'building',
  proving: 'proving',
  paused: 'later',
  later: 'later',
  done: 'over',
}

/** An entry as a page may hold it: an answer kept from before `now` has none. */
type Entry = Omit<PlanRoadmapEntry, 'now'> & { now?: PlanRoadmapEntry['now'] }

/** A plan of a drained project is phase `paused` while its rows still read as building: it is Later, as a paused one. */
const planState = (entry: Pick<Entry, 'phase' | 'now'>): PlanWord =>
  entry.phase === 'paused' ? 'later' : (entry.now?.state ?? PHASE_STATE[entry.phase])

/** The plans a lead builds and the ones that wait for the owner are on Building; a later plan is on neither table. */
export const isBuilding = (entry: Pick<Entry, 'phase' | 'now'>): boolean => {
  const state = planState(entry)
  return state === 'building' || (state === 'waiting' && entry.now?.holder === 'you')
}

/** The date a plan's state names: when it measures until, or when what it waits for is next; null where none is known. */
const untilOf = (entry: Pick<Entry, 'now' | 'proofDate'>): number | null => {
  const at = entry.now?.until ?? entry.proofDate
  return at ? Date.parse(at) : null
}

const dated = (at: number | null, fallback: string): string => (at === null ? fallback : `until ${dayWords(at)}`)

/** What follows the state word: whom or what a plan waits for, or until when it is measured; empty where the word says all. */
function stateLine(entry: Pick<Entry, 'phase' | 'now' | 'proofDate'>): string {
  const state = planState(entry)
  if (state === 'proving') return dated(untilOf(entry), 'no date')
  if (state !== 'waiting') return ''
  switch (entry.now?.holder) {
    case 'you':
      return 'for you'
    case 'plan':
      return 'for another plan'
    case 'release':
      return 'for a release'
    case 'pull_request':
      return 'for a pull request'
    case 'stopped':
      return 'for a row on hold'
    case 'date':
      return dated(untilOf(entry), 'for a date')
    default:
      return ''
  }
}

/** Where a plan stands, in one word and its line: "Waiting for a release", "Proving until 27 Dec", "Building". */
export const standsWords = (entry: Pick<Entry, 'phase' | 'now' | 'proofDate'>): string =>
  [PLAN_WORDS[planState(entry)], stateLine(entry)].filter(Boolean).join(' ')

/** When the plan ends, as the read says it; null where it knows none. */
export const endAt = (entry: PlanRoadmapEntry): number | null =>
  entry.end.endsAt === null ? null : Date.parse(entry.end.endsAt)

/**
 * The end of a plan in the words every page prints: "about 3 January", else what makes it unknown. `now` names today.
 */
export function endWords({ endsAt, why }: Pick<PlanEnd, 'endsAt' | 'why'>, now: number): string {
  if (endsAt === null) return why ?? 'No estimate'
  const day = endDay(endsAt, now)
  return day === null ? 'today' : `about ${day}`
}

/** The day a plan ends on; null: today. */
export function endDay(endsAt: string, now: number): string | null {
  const day = format.date(new Date(endsAt), 'long', { year: undefined })
  return day === format.date(new Date(now), 'long', { year: undefined }) ? null : day
}

/** One plan the Building table draws. */
export interface BuildingRow {
  plan: string
  name: string
  product: string
  outcome: string | null
  built: number
  total: number
  /** the one count of its bar, as every page writes it */
  shipped: string | null
  /** its rows a lead works on now */
  atWork: number
  /** `endWords`: "about 25 December", or what makes it unknown */
  ends: string
  stands: BuildingStands
}

/** A plan on Building builds, or waits for the owner. */
export const BUILDING_STANDS = ['waiting', 'building'] as const
export type BuildingStands = (typeof BUILDING_STANDS)[number]
export const BUILDING_WORDS: Record<BuildingStands, string> = { waiting: 'Waiting for you', building: 'Building' }

/** A group's line and its plans stand in one answer; no plan id holds a colon, so this tells its line from a plan's. */
export const GROUP_LINE = 'group:'
const plansWords = (count: number): string => `${format.number(count)} plans`

/** A group as a plan's line reads it: it is never paused and names no date of its own measurements. */
const asEntry = (group: PlanRoadmapInitiative) => ({ phase: 'building' as const, now: group.now, proofDate: null })

const groupsByPlan = (model: PlanRoadmapModel): ReadonlyMap<string, PlanRoadmapInitiative> =>
  new Map(shownPlanGroups(model).flatMap((group) => group.plans.map((plan) => [plan.plan, group] as const)))

type OpenLine = { entry: PlanRoadmapEntry } | { group: PlanRoadmapInitiative }

/** Each open line of the two tables in the owner's order: a plan, or a group at the place of its first plan. */
function openLines(model: PlanRoadmapModel): OpenLine[] {
  const groups = groupsByPlan(model)
  const drawn = new Set<string>()
  return model.entries.flatMap((entry): OpenLine[] => {
    const group = groups.get(entry.plan)
    if (!group) return [{ entry }]
    if (drawn.has(group.id) || group.now.state === 'over') return []
    drawn.add(group.id)
    return [{ group }]
  })
}

/** The end of several plans as one: the first unknown names what, else the latest of them. */
const endsWords = (ends: readonly PlanEnd[], now: number): string => {
  const latest =
    ends.find((end) => end.endsAt === null) ??
    ends.toSorted((a, b) => Date.parse(b.endsAt ?? '') - Date.parse(a.endsAt ?? ''))[0]
  return latest ? endWords(latest, now) : 'No estimate'
}

/** The plans a lead builds and the ones that wait for the owner, in the owner's order; a group is one line. */
export const buildingRows = (model: PlanRoadmapModel, now: number): BuildingRow[] =>
  openLines(model).flatMap((line): BuildingRow[] => {
    if ('entry' in line) {
      const { entry } = line
      if (!isBuilding(entry)) return []
      return [
        {
          plan: entry.plan,
          name: entry.name,
          product: entry.product,
          outcome: entry.outcome,
          built: entry.built,
          total: entry.buildTotal,
          shipped: planCount({ built: entry.built, total: entry.buildTotal }),
          atWork: entry.rows.inWork,
          ends: endWords(entry.end, now),
          stands: planState(entry) === 'waiting' ? 'waiting' : 'building',
        },
      ]
    }
    const { group } = line
    if (!isBuilding(asEntry(group))) return []
    const members = new Set(group.plans.map((plan) => plan.plan))
    const entries = model.entries.filter((entry) => members.has(entry.plan))
    return [
      {
        plan: `${GROUP_LINE}${group.id}`,
        name: group.name,
        product: plansWords(group.plans.length),
        outcome: group.outcome,
        built: group.built,
        total: group.total,
        shipped: planCount(group),
        atWork: entries.reduce((sum, entry) => sum + entry.rows.inWork, 0),
        ends: endsWords(
          entries.filter(isBuilding).map((entry) => entry.end),
          now,
        ),
        stands: planState(asEntry(group)) === 'waiting' ? 'waiting' : 'building',
      },
    ]
  })

/** One plan the Done table draws. */
export interface DoneRow {
  plan: string
  name: string
  product: string
  outcome: string | null
  standing: PlanWord
  built: number
  total: number
  /** when it finished, or the date its state names; null where none is known */
  at: number | null
  /** the line beside the state: "on 18 Dec", "until 27 Dec", "for a release" */
  when: string
}

/**
 * The plans and groups that are over, prove or wait for something other than the owner: those that finished lately, the
 * latest first, then the open ones by their nearest date.
 */
export function doneRows(model: PlanRoadmapModel): DoneRow[] {
  const open = openLines(model)
    .flatMap((line): DoneRow[] => {
      const one = 'entry' in line ? line.entry : asEntry(line.group)
      if (planState(one) === 'later' || isBuilding(one)) return []
      const named =
        'entry' in line
          ? {
              plan: line.entry.plan,
              name: line.entry.name,
              product: line.entry.product,
              outcome: line.entry.outcome,
              built: line.entry.built,
              total: line.entry.buildTotal,
            }
          : {
              plan: `${GROUP_LINE}${line.group.id}`,
              name: line.group.name,
              product: plansWords(line.group.plans.length),
              outcome: line.group.outcome,
              built: line.group.built,
              total: line.group.total,
            }
      return [{ ...named, standing: planState(one), at: untilOf(one), when: stateLine(one) }]
    })
    .sort((a, b) => (a.at ?? Number.POSITIVE_INFINITY) - (b.at ?? Number.POSITIVE_INFINITY))
  const grouped = groupsByPlan(model)
  const over = (at: number) => ({ standing: 'over' as const, at, when: `on ${dayWords(at)}` })
  const finished = [
    ...model.recent
      .filter((one) => !grouped.has(one.plan))
      .map((one): DoneRow => ({
        plan: one.plan,
        name: one.name,
        product: one.product,
        outcome: one.outcome,
        ...doneCount(one),
        ...over(Date.parse(one.at)),
      })),
    ...shownPlanGroups(model).flatMap((group): DoneRow[] =>
      group.now.state === 'over' && group.overAt !== null
        ? [
            {
              plan: `${GROUP_LINE}${group.id}`,
              name: group.name,
              product: plansWords(group.plans.length),
              outcome: group.outcome,
              built: group.built,
              total: group.total,
              ...over(Date.parse(group.overAt)),
            },
          ]
        : [],
    ),
  ].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  return [...finished, ...open]
}

/** One plan the Later table draws: written and waiting, none of its rows filed. */
export interface LaterRow {
  plan: string
  name: string
  product: string
  outcome: string | null
  /** the initiative that names it, else its product */
  group: string
  about: string
  rows: number
  when: string
  /** "after <plan name>" or "You promote" */
  release: string
}

/** A month of a window (`YYYY-MM`) as its short name and its year. */
const monthParts = (month: string): { name: string; year: string } => {
  const [name = '', year = ''] = format.date(Date.parse(`${month}-01`), 'month', { timeZone: 'UTC' }).split(' ')
  return { name: name.slice(0, 3), year }
}

/** The months aimed at: "Jul to Dec 2027", "Nov 2027 to Feb 2028" or "from Jul 2027". */
export function monthsWords(window: PlanRoadmapWindow): string {
  const from = monthParts(window.from)
  if (window.to === null) return `from ${from.name} ${from.year}`
  const to = monthParts(window.to)
  if (window.to === window.from) return `${from.name} ${from.year}`
  const start = from.year === to.year ? from.name : `${from.name} ${from.year}`
  return `${start} to ${to.name} ${to.year}`
}

/** The names of the plans a later plan waits for, as far as the read holds them; else their ids. */
function releaseWords(model: PlanRoadmapModel, plan: PlanRoadmapLater): string {
  if (plan.releasedBy === 'owner') return 'You promote'
  const names = new Map(
    [...model.initiatives.flatMap((one) => one.plans), ...model.recent, ...model.entries, ...model.later].map(
      (one) => [one.plan, one.name] as const,
    ),
  )
  return `after ${plan.after.map((id) => names.get(id) ?? id).join(', ') || 'another plan'}`
}

/**
 * The later plans: the initiatives' first, in the order the read gives (each file's own), then the rest by product; inside
 * a product the read's order stands (first month aimed at, none last, then name).
 */
export function laterRows(model: PlanRoadmapModel): LaterRow[] {
  const initiatives = new Map(model.initiatives.map((one) => [one.id, one.name]))
  // every initiative's plan compares equal, so the stable sort leaves them as the read ordered them
  const productOf = (plan: PlanRoadmapLater): string => (plan.initiative ? '' : plan.product)
  return model.later
    .toSorted((a, b) => productOf(a).localeCompare(productOf(b)))
    .map((one) => ({
      plan: one.plan,
      name: one.name,
      product: one.product,
      outcome: one.outcome,
      group: (one.initiative ? initiatives.get(one.initiative) : undefined) ?? one.product,
      about: one.about.join(', '),
      rows: one.rows,
      when: one.window ? monthsWords(one.window) : (one.when ?? 'No date'),
      release: releaseWords(model, one),
    }))
}

/** The open plans that stand on Done, themselves or in their group's line: a count of plans, not of lines. */
export function openOnDone(model: PlanRoadmapModel): number {
  const groups = groupsByPlan(model)
  return model.entries.filter((entry) => {
    if (planState(entry) === 'later') return false
    const group = groups.get(entry.plan)
    return !isBuilding(group ? asEntry(group) : entry)
  }).length
}

/** The plans the owner paused: on neither table, counted under Building. */
export const pausedCount = (model: PlanRoadmapModel): number =>
  model.entries.filter((entry) => entry.phase === 'paused').length

/** What the plan panel opens: a plan with open rows, one that finished lately, a group, or none of them. */
export type PlanDetail =
  | { kind: 'open'; entry: PlanRoadmapEntry }
  | { kind: 'done'; done: PlanRoadmapDone }
  | { kind: 'group'; group: PlanRoadmapInitiative }
  | null

export function planDetailOf(model: PlanRoadmapModel, plan: string): PlanDetail {
  if (plan.startsWith(GROUP_LINE)) {
    const group = shownPlanGroups(model).find((one) => `${GROUP_LINE}${one.id}` === plan)
    return group ? { kind: 'group', group } : null
  }
  const entry = model.entries.find((one) => one.plan === plan)
  if (entry) return { kind: 'open', entry }
  const done = model.recent.find((one) => one.plan === plan)
  return done ? { kind: 'done', done } : null
}

/** The plan's or group's name for a row id, for the panel's title before its body reads. */
export const planNameOf = (model: PlanRoadmapModel | undefined, plan: string): string => {
  const found = model ? planDetailOf(model, plan) : null
  if (!found) return plan
  if (found.kind === 'group') return found.group.name
  return found.kind === 'open' ? found.entry.name : found.done.name
}

/** Where a group stands, in the words of a plan's line. */
export const groupStandsWords = (group: PlanRoadmapInitiative): string => standsWords(asEntry(group))

/** One stored figure in words: "Lead time: 4 h before, target 1 h, now 50 min, met". */
export function figureLine(one: PlanClosingCard['figures'][number]): string {
  const facts = [
    one.before ? `${one.before} before` : null,
    one.target ? `target ${one.target}` : null,
    `now ${one.now}`,
    one.verdict,
  ]
  return `${one.figure}: ${facts.filter(Boolean).join(', ')}`
}

/** One row a finished plan did not reach: "Apply the result: cancelled, no longer needed". */
export function notReachedLine(one: PlanClosingCard['notReached'][number]): string {
  if (one.why === 'not_measured') return `${one.title}: not measured`
  return `${one.title}: ${one.why}${one.reason ? `, ${one.reason}` : ''}`
}

/** One mark ahead of a plan in words: "Read the ledger: on 27 Dec", "Switch billing: needs you until 30 Dec, default switch". */
export function markLine(mark: PlanRoadmapMark): string {
  const when = mark.at ? dayWords(Date.parse(mark.at)) : null
  if (mark.kind === 'owner') {
    const fallback = mark.default ? `, default ${mark.default}` : ''
    return `${mark.title}: needs you${when ? ` until ${when}${fallback}` : ''}`
  }
  if (mark.kind === 'date') {
    if (when) return `${mark.title}: on ${when}`
    return mark.days ? `${mark.title}: ${mark.days} days after its blocker closes` : `${mark.title}: no date yet`
  }
  const what = mark.kind === 'release' ? 'a release' : 'a pull request'
  return `${mark.title}: after ${what}${mark.ref ? ` (${mark.ref})` : ''}${when ? `, ${when}` : ''}`
}

/** The plan's last 14 days of shipped rows as points, the day as the label. */
export const shippedPoints = (entry: PlanRoadmapEntry): { value: number; label: string }[] =>
  entry.closed.map((one) => ({ value: one.rows, label: dayWords(Date.parse(one.day)) }))
