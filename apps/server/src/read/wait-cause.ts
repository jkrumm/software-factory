import {
  isQueueKind,
  OWNER_ENDS,
  OTHER_WORK,
  type StoredQueueKind,
  type WaitCause,
  type WaitCauseKind,
  type WaitKind,
  type WaitRef,
  type WaitTime,
  queueEndsWords,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { namedChange } from './short-name.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'
import { readProductRows } from './product-rows.ts'

/**
 * The place an Issue's wait is turned into its cause (`WaitCause`): the reads of an Issue ask here, so their kinds, their
 * words and their counts agree. A plan row with no Issue yet has its cause from the planning domain (`plan.ts`).
 */

/** Which thing a queue reason names, beside its kind: what admission and the chain carry with it. */
export interface HeldReason {
  kind: string
  opensAt?: Date | string | null | undefined
  cause?: WaitTime | undefined
  /** a wait on other changes: which, the first first */
  waitsFor?: readonly string[] | undefined
  /** a plan hold's plan, or a gate's reference */
  ref?: string | undefined
  gate?: string | undefined
  /** the incident that stopped the line */
  line?: string | undefined
  /** a blocker closed without shipping: only a mend moves it */
  broken?: boolean | undefined
  /** the row it waits for is of a plan that is later: that plan */
  later?: string | undefined
  /** the row or Issue it waits for that is not filed yet */
  target?: string | undefined
}

export interface QueuedWait {
  /** the reason the counts name it by; null: nothing keeps it out */
  kind: string | null
  /** the first reason, where it is of `kind` */
  reason?: HeldReason | undefined
  /** its project's product, for a wait on a place or a drain */
  product: string
  change: (id: string) => WaitRef
}

const ref = (kind: WaitRef['kind'], id: string, short: string, product: string | null): WaitRef => ({
  kind,
  id,
  short,
  title: short,
  product,
})

/** A thing of a work repo: that it is there, and nothing of what it is called. */
export const otherRef = (kind: WaitRef['kind']): WaitRef => ref(kind, OTHER_WORK, OTHER_WORK, OTHER_WORK)

const productRef = (product: string): WaitRef => ref('product', product, product, product)

const planRef = (plan: string, product: string): WaitRef =>
  product === OTHER_WORK
    ? ref('plan', OTHER_WORK, OTHER_WORK, product)
    : ref('plan', plan, plan.slice(plan.indexOf('/') + 1), product)

const iso = (at: Date | string | null | undefined): string | null =>
  at === null || at === undefined ? null : typeof at === 'string' ? at : at.toISOString()

const wait = (
  kind: WaitCauseKind,
  on: WaitRef[],
  { until = null, by = 'machine' }: { until?: string | null; by?: WaitCause['by'] } = {},
): WaitCause => ({ kind, on, until, by })

/** The host's room, an account or the pace of starts: only a free agent is missing. */
const room = (opensAt: Date | string | null | undefined): WaitCause => wait('room', [], { until: iso(opensAt) })

type QueueRule = (input: QueuedWait, reason: HeldReason) => WaitCause

const onChange: QueueRule = ({ change, product }, reason) => {
  const { cause: time, waitsFor, later, target, broken } = reason
  if (time?.kind === 'hold') return wait('date', [change(time.issue)], { until: time.endsAt })
  const blockers = (waitsFor ?? []).map(change)
  if (blockers.length > 0) return wait('change', blockers, { by: broken ? 'you' : 'machine' })
  if (later !== undefined) return wait('later_plan', [planRef(later, product)], { by: 'you' })
  return wait('change', target === undefined ? [] : [ref('change', target, target, product)])
}

const onGate: QueueRule = ({ product }, reason) => {
  const gate = reason.ref === undefined ? [] : [ref('gate', reason.ref, reason.ref, product)]
  const until = iso(reason.opensAt)
  if (reason.gate === 'owner') return wait('your_word', gate, { until, by: 'you' })
  if (reason.gate === 'date') return wait('date', [], { until })
  return wait('elsewhere', gate, { until })
}

const held: QueueRule = ({ product }, reason) =>
  wait('your_word', reason.ref === undefined ? [] : [planRef(reason.ref, product)], { by: 'you' })

const places: QueueRule = ({ product }) => wait('agents_at_once', [productRef(product)])

const host: QueueRule = (_, reason) => room(reason.opensAt)

/** Every stored queue kind has its rule: a new one fails `tsc` until it has one. */
const QUEUE_RULES: Record<StoredQueueKind, QueueRule> = {
  chain: onChange,
  line: ({ change, product }, { line }) =>
    wait('stopped_product', line === undefined ? [productRef(product)] : [change(line)]),
  finalizing: host,
  spec: () => wait('your_word', [], { by: 'you' }),
  date: (input, reason) =>
    // a date beside his open gate starts nothing
    reason.gate === 'owner'
      ? onGate(input, { ...reason, opensAt: null })
      : wait('date', [], { until: iso(reason.opensAt) }),
  gate: onGate,
  plan_paused: held,
  plan_shelved: held,
  plan_later: ({ product }, { ref: plan }) =>
    wait('later_plan', plan === undefined ? [] : [planRef(plan, product)], { by: 'you' }),
  unknown_project: ({ product }) => wait('stopped_product', [productRef(product)]),
  drain: ({ product }) => wait('stopped_product', [productRef(product)], { by: 'you' }),
  doctor: ({ product }) => wait('test', [productRef(product)]),
  boot: host,
  load: host,
  memory: host,
  disk: host,
  tests: host,
  window: host,
  cap: host,
  aim: host,
  lane: places,
  claim: places,
}

/** The cause of a queued Issue; one nothing keeps out, or that is still being filed, waits for room. */
export function queuedCause(input: QueuedWait): WaitCause {
  const { kind } = input
  if (kind === null || !isQueueKind(kind)) return room(null)
  const reason: HeldReason = input.reason?.kind === kind ? input.reason : { kind }
  const cause = QUEUE_RULES[kind](input, reason)
  return reason.cause ? { ...cause, time: reason.cause } : cause
}

/** The stored wait of a started Issue, as far as its cause needs it. */
export interface StartedWait {
  reason: WaitKind
  until?: string | null | undefined
  after?: readonly string[] | null | undefined
  /** `release:<package>@<range>` or `pr:<ref>` a dependency wait also waits for */
  gates?: readonly string[] | null | undefined
  /** what a review wait holds: the pull request */
  holds?: { id?: string | undefined } | null | undefined
  /** whether a change of `after` has closed: the stored list keeps those */
  closed?: (id: string) => boolean
  product: string
  change: (id: string) => WaitRef
}

/** A `release:` or `pr:` thing someone else ends; a work repo's is not named. */
const awaited = (gate: string, product: string): WaitRef =>
  product === OTHER_WORK ? otherRef('gate') : ref('gate', gate, gate.replace(/^(release|pr):/, ''), product)

const yours = (until: string | null): WaitCause => wait('your_word', [], { until, by: 'you' })

const STARTED_RULES: Record<WaitKind, (input: StartedWait) => WaitCause> = {
  timer: ({ until }) => wait('date', [], { until: until ?? null }),
  dependency: ({ after, gates, change, closed, product }) => {
    const pending = (after ?? []).filter((id) => !closed?.(id))
    // a release or pull request alone is someone else's to end, and no change is waited for
    if (pending.length > 0 || !gates?.length) return wait('change', pending.map(change))
    return wait(
      'elsewhere',
      gates.map((gate) => awaited(gate, product)),
    )
  },
  decision: () => yours(null),
  review: () => yours(null),
  errand: () => yours(null),
  paused: ({ until }) => yours(until ?? null),
  external: ({ holds, product }) =>
    wait('elsewhere', holds?.id === undefined ? [] : [awaited(`pr:${holds.id}`, product)]),
  wall: ({ until }) => room(until),
  unreported: () => room(null),
  blocked: () => room(null),
  lead_gone: () => room(null),
  regressed: ({ product }) => wait('test', [productRef(product)]),
}

export const startedCause = (input: StartedWait): WaitCause => STARTED_RULES[input.reason](input)

const ChangeRow = z.object({
  id: z.string(),
  repo: z.string(),
  state: z.string(),
  title: z.string(),
  name: z.string().nullable(),
})

/** The things a wait names, read once for a page: the changes' names and the product of each repo. */
export async function readWaitNames(
  sql: SQL,
  options: { productsFile: string; ids: readonly string[]; names?: boolean },
): Promise<{
  change: (id: string) => WaitRef
  closed: (id: string) => boolean
  productOf: (repo: string) => string
  /** hides what a plan or unfiled-row ref of a project that is not open names, where `names` is false */
  mask: (cause: WaitCause) => WaitCause
}> {
  const ids = [...new Set(options.ids)]
  const [rows, products, projects] = await Promise.all([
    ids.length === 0
      ? Promise.resolve([] as unknown[])
      : (sql`
          SELECT i.id, i.repo, i.state, f.payload->>'title' AS title, i.name FROM factory.issues i
          JOIN factory.issue_events f ON f.issue_id = i.id AND f.kind = 'filed' AND f.version = 1
          WHERE i.id IN ${sql(ids)}` as Promise<unknown[]>),
    readProductRows(sql, options.productsFile),
    loadOpenProjects(sql),
  ])
  const found = new Map(rows.map((raw) => ChangeRow.parse(raw)).map((row) => [row.id, row]))
  const productOf = products.shownAs
  const open = new Set(projects.map((project) => project.name))
  /** a plan is `<project>/<plan>`, a row not filed yet `<project>:<key>`; an Issue's ref is masked by `change` */
  const masked = (on: WaitRef): WaitRef => {
    // a pull request's address names its repo; its bare number and a published package name nothing hidden
    if (on.kind === 'gate') return on.id.includes('://') ? otherRef(on.kind) : on
    const named = on.kind === 'plan' || (on.kind === 'change' && !on.id.startsWith('issue_'))
    return named && !open.has(on.id.split(/[/:]/)[0] ?? '') ? otherRef(on.kind) : on
  }
  return {
    mask: (cause) => (options.names === false ? { ...cause, on: cause.on.map(masked) } : cause),
    productOf,
    closed: (id) => found.get(id)?.state === 'closed',
    change: (id) => {
      const row = found.get(id)
      const number = `#${id.replace(/^issue_/, '')}`
      if (!row) return ref('change', id, number, null)
      if (options.names === false && isWorkRepo(row.repo, projects)) return ref('change', id, OTHER_WORK, OTHER_WORK)
      return {
        kind: 'change',
        id,
        ...namedChange(row.name, row.title, row.repo),
        product: productOf(row.repo),
      }
    },
  }
}

/** The ids a queue reason names, for `readWaitNames`. */
export const namedBy = (reason: HeldReason | undefined): string[] => [
  ...(reason?.waitsFor ?? []),
  ...(reason?.line === undefined ? [] : [reason.line]),
  ...(reason?.cause?.kind === 'hold' ? [reason.cause.issue] : []),
]

/** The words of a wait that is the owner's where its kind alone would not say so, from the same facts as `QUEUE_RULES`. */
export const yourEnds = (reason: HeldReason): string => {
  if (reason.gate === 'owner') return OWNER_ENDS.gate
  if (reason.broken) return OWNER_ENDS.broken
  return queueEndsWords(reason.later === undefined ? reason.kind : 'plan_later')
}
