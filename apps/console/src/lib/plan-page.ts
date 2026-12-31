import {
  chunkOfKey,
  PLAN_SHIPPED_OUTCOMES,
  type PlanGraphModel,
  type PlanGraphNode,
  type PlanRoadmapDone,
  type PlanRoadmapEntry,
  type PlanRoadmapLater,
  type PlanRoadmapModel,
  type PlanStep,
  type PlanStepKind,
  type ReasonKind,
  REASONS,
} from '@software-factory/contract'

// A plan's own page: the address, the one plan it names, its steps joined from the roadmap (where each stands) and the
// graph (what it waits for), and the words of its head. Pure: components/plan draws them.

/** From this many open steps the order is the list of chapters. */
export const CHAPTERS_FROM = 25
/** How many steps that can start a long plan shows before "N more". */
export const CAN_START_SHOWN = 6

const SHIPPED: ReadonlySet<string> = new Set(PLAN_SHIPPED_OUTCOMES)

const folderOf = (plan: string): string => plan.slice(plan.indexOf('/') + 1)
const projectOf = (plan: string): string => plan.split('/')[0] ?? plan

/** The address of a plan's page: by its project, which the page replaces with the product's key. */
export const planPage = (plan: string) => ({
  to: '/products/$name/plans/$plan' as const,
  params: { name: projectOf(plan), plan: folderOf(plan) },
})

/** Every plan of the roadmap as id and product. */
const listed = (model: PlanRoadmapModel): { plan: string; product: string }[] => [
  ...model.entries,
  ...model.recent,
  ...model.later,
]

/**
 * The plan ids an address may mean: the one of the roadmap whose folder it is, under the product or project it names;
 * else one per project of the product, for a plan the roadmap no longer lists.
 */
export function plansAt(
  model: PlanRoadmapModel | undefined,
  name: string,
  folder: string,
  /** the live product the address names, whose configured key need be neither a project nor its name */
  product: { product: string; repos: readonly string[] } | undefined,
): string[] {
  const at = name.toLowerCase()
  const named = (model ? listed(model) : []).filter(
    (one) =>
      folderOf(one.plan) === folder && (projectOf(one.plan).toLowerCase() === at || one.product === product?.product),
  )
  const inProject = named.find((one) => projectOf(one.plan).toLowerCase() === at)
  if (inProject) return [inProject.plan]
  const others = named[0] ? [named[0].plan] : [...(product?.repos ?? []), name].map((project) => `${project}/${folder}`)
  // an address that names a repo means its own plan first, which the roadmap may list no longer
  const own = product?.repos.find((repo) => repo.toLowerCase() === at)
  return [...new Set(own ? [`${own}/${folder}`, ...others] : others)]
}

/** What the roadmap of one plan says of it. */
export interface PlanFound {
  model: PlanRoadmapModel
  plan: string
  name: string
  product: string
  outcome: string | null
  entry: PlanRoadmapEntry | null
  done: PlanRoadmapDone | null
  later: PlanRoadmapLater | null
}

export function foundIn(model: PlanRoadmapModel, plan: string): PlanFound | null {
  const entry = model.entries.find((one) => one.plan === plan) ?? null
  const done = model.recent.find((one) => one.plan === plan) ?? null
  const later = model.later.find((one) => one.plan === plan) ?? null
  const one = entry ?? done ?? later
  if (!one) return null
  return { model, plan, name: one.name, product: one.product, outcome: one.outcome, entry, done, later }
}

export interface PlanPageStep {
  /** the graph's node, else the row's key */
  id: string
  issue: number | null
  name: string
  kind: PlanStepKind
  chapter: string
  /** the ids of the open steps it waits for, with the days it waits after each */
  waits: { id: string; days: number | null }[]
  /** what holds it where no step of the plan does; null: nothing to say */
  cause: string | null
  closedAt: string | null
  minutes: number
  seat: { tier: string; effort: string | null } | null
  /** the end hangs on it */
  decides: boolean
}

const chapterOf = (chunks: PlanGraphModel['chunks'], key: string | null): string =>
  key === null ? 'Without a row' : chunkOfKey(chunks, key)

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

const keyOfStep = (step: PlanStep): string => (step.issue === null ? `key:${step.key}` : `issue:${step.issue}`)
const keysOfNode = (node: PlanGraphNode): string[] => [
  ...(node.issue === null ? [] : [`issue:${node.issue}`]),
  ...(node.key === null ? [] : [`key:${node.key}`]),
]

/**
 * The build steps of a plan in the order of its bar. An open plan's steps are the roadmap's, so every page counts the
 * same; a finished one has none there, and its steps are what the graph closed as shipped.
 */
export function planSteps(graph: PlanGraphModel, entry: PlanRoadmapEntry | null, later = false): PlanPageStep[] {
  const byKey = new Map(graph.nodes.flatMap((node) => keysOfNode(node).map((key) => [key, node] as const)))
  const found: { step: PlanStep | null; node: PlanGraphNode | undefined }[] = entry
    ? entry.steps.map((step) => ({ step, node: byKey.get(keyOfStep(step)) }))
    : graph.nodes
        // a finished plan is what it shipped; a later one has every row still ahead
        .filter((node) => (node.closed ? node.outcome === null || SHIPPED.has(node.outcome) : later))
        .map((node) => ({ step: null, node }))
  // a stopped row still holds what waits for it: only what shipped is out of the way
  const ids = new Set(
    found.flatMap(({ step, node }) => (step?.kind === 'shipped' || !node || (!step && node.closed) ? [] : [node.id])),
  )
  return found.map(({ step, node }, at): PlanPageStep => {
    const id = node?.id ?? step?.key ?? `step-${at}`
    const kind: PlanStepKind = step?.kind ?? (node && !node.closed ? 'cannot_yet' : 'shipped')
    const waits =
      kind === 'shipped'
        ? []
        : graph.edges.flatMap((edge) =>
            edge.to === id && !edge.satisfied && (edge.kind === 'after' || edge.kind === 'needs') && ids.has(edge.from)
              ? [{ id: edge.from, days: edge.days }]
              : [],
          )
    return {
      id,
      issue: node?.issue ?? step?.issue ?? null,
      name: step?.short ?? step?.title ?? node?.short ?? node?.title ?? step?.key ?? `#${step?.issue}`,
      kind,
      chapter: chapterOf(graph.chunks, node?.key ?? step?.key ?? null),
      waits,
      cause: kind === 'cannot_yet' && node?.root && node.root.class !== 'work' ? whyWords(node.root.why) : null,
      closedAt: node?.closedAt ?? null,
      minutes: node?.minutes ?? 1,
      seat: node?.seat ?? null,
      decides: step?.decides === true,
    }
  })
}

/** Why a step cannot start yet: what it waits for in the plan, else what holds it from outside. */
/** A root's reason in words: the graph sends the kind (`timer`, `external`), which no screen shows. */
function whyWords(why: string): string {
  const words = why in REASONS ? REASONS[why as ReasonKind].word : why
  return words.startsWith('on ') ? `Waits ${words}` : capital(words)
}

export function causeWords(step: PlanPageStep, names: ReadonlyMap<string, string>): string {
  const first = step.waits.map((wait) => names.get(wait.id)).find((name) => name !== undefined)
  if (first === undefined) return step.cause ?? 'Cannot start yet'
  return step.waits.length > 1 ? `Waits for ${first} and ${step.waits.length - 1} more` : `Waits for ${first}`
}

export interface PlanChapter {
  name: string
  steps: PlanPageStep[]
  done: number
  atWork: number
  /** "after Ground, Chat" or what holds it from outside; empty where nothing does */
  waits: string
}

/** The chapters of a plan: what moves first, then what is nearest its end; the finished ones last. */
export function planChapters(steps: readonly PlanPageStep[]): PlanChapter[] {
  const chapterAt = new Map(steps.map((step) => [step.id, step.chapter]))
  return [...Map.groupBy(steps, (step) => step.chapter)]
    .map(([name, own]): PlanChapter => {
      const before = [
        ...new Set(
          own.flatMap((step) =>
            step.waits.flatMap((wait) => {
              const from = chapterAt.get(wait.id)
              return from === undefined || from === name ? [] : [from]
            }),
          ),
        ),
      ]
      const more = before.length > 2 ? ` and ${before.length - 2} more` : ''
      const after = before.length > 0 ? `after ${before.slice(0, 2).join(', ')}${more}` : null
      const held = own.find((step) => step.cause !== null)?.cause ?? null
      return {
        name,
        steps: own,
        done: own.filter((step) => step.kind === 'shipped').length,
        atWork: own.filter((step) => step.kind === 'at_work' || step.kind === 'stuck').length,
        waits: [after, held].filter(Boolean).join(', '),
      }
    })
    .toSorted(
      (a, b) =>
        Number(b.atWork > 0) - Number(a.atWork > 0) ||
        Number(a.done === a.steps.length) - Number(b.done === b.steps.length) ||
        b.done / b.steps.length - a.done / a.steps.length,
    )
}

/** How many steps that can start or run wait for no step and hold nothing back: any other open one is held. */
export function looseSteps(steps: readonly PlanPageStep[]): number {
  const held = new Set(steps.flatMap((step) => step.waits.map((wait) => wait.id)))
  return steps.filter(
    (step) => (step.kind === 'can_start' || step.kind === 'at_work') && step.waits.length === 0 && !held.has(step.id),
  ).length
}

/** The steps that decide the end, the first to run first; empty when no end is known. */
export function decidingSteps(
  graph: PlanGraphModel,
  entry: PlanRoadmapEntry | null,
  steps: readonly PlanPageStep[],
): PlanPageStep[] {
  if (!entry || entry.end.by === 'unknown') return []
  const open = new Map(steps.flatMap((step) => (step.kind === 'shipped' ? [] : [[step.id, step] as const])))
  const chain = graph.critical.flatMap((id) => open.get(id) ?? [])
  return chain.length > 0 ? chain : [...open.values()].filter((step) => step.decides)
}

/**
 * What the end hangs on in one line, for a narrow page: how many steps, or chapters in a long plan, and the first to
 * run by name. `rest` holds the others, which stand a tap away: run together, their names cannot be read.
 */
export function hangsWords(chain: readonly PlanPageStep[], long: boolean): { words: string; rest: string[] } | null {
  const [first, ...rest] = long ? [...new Set(chain.map((step) => step.chapter))] : chain.map((step) => step.name)
  if (first === undefined) return null
  const count = `${rest.length + 1} ${long ? 'chapters' : 'steps'}, first: `
  return { words: `The end waits for ${rest.length > 0 ? count : ''}${first}.`, rest }
}

/** The hours of work left and the end, as one or two sentences; `day` writes the date. */
export function leftWords(end: PlanRoadmapEntry['end'], day: (at: string) => string | null): string {
  const hours = end.hoursLeft
  const work =
    hours === null
      ? null
      : hours < 1
        ? 'Under an hour of work is left.'
        : `About ${Math.round(hours)} ${Math.round(hours) === 1 ? 'hour' : 'hours'} of work ${Math.round(hours) === 1 ? 'is' : 'are'} left.`
  if (end.endsAt === null)
    return [work, end.why === null ? null : `${capital(end.why).replace(/\.$/, '')}.`].filter(Boolean).join(' ')
  const at = day(end.endsAt)
  return [work, at === null ? 'It ends today.' : `It ends on ${at}.`].filter(Boolean).join(' ')
}

/**
 * The line of a finished plan. Its count is the one its chat row gives, its build rows done; where the page draws more
 * than those (`changes`, follow-ups included), the larger number is named as that.
 */
export function finishedWords(
  done: Pick<PlanRoadmapDone, 'built' | 'total'>,
  changes: number,
  on: string,
  days: number,
): string {
  const { built, total } = done
  const after = days > 1 ? ` after ${days} days` : ''
  if (total === 0) return `Finished on ${on}${after}: ${changes} changes.`
  const more = changes > total ? `, ${changes} changes with follow-ups` : ''
  return `Finished on ${on}${after}: ${built} of ${total} steps shipped${more}.`
}

/** The shipped steps by day, every day from the first to the last one; `days` are `YYYY-MM-DD`. */
export function shippedByDay(
  steps: readonly PlanPageStep[],
  dayOf: (at: string) => string,
): { day: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const step of steps) {
    if (step.kind !== 'shipped' || step.closedAt === null) continue
    const day = dayOf(step.closedAt)
    counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  const [first, ...rest] = [...counts.keys()].toSorted()
  if (first === undefined) return []
  const last = rest.at(-1) ?? first
  const days: { day: string; count: number }[] = []
  for (let at = Date.parse(first); at <= Date.parse(last); at += 86_400_000) {
    const day = new Date(at).toISOString().slice(0, 10)
    days.push({ day, count: counts.get(day) ?? 0 })
  }
  return days
}
