import { parse, YAMLParseError } from 'yaml'
import * as z from 'zod'
import { filingAdvice } from './filing.ts'
import { NameInput } from './issues.ts'
import { CheckpointName, LaneName } from './lane.ts'
import { NotBefore, notBeforeMs } from './not-before.ts'
import { PLAN_LIMITS } from './planning.ts'
import { STRONG_ROLE } from './roles.ts'
import { PlanSeat, type Seat } from './seat.ts'
import { ISSUE_KINDS } from './vocab.ts'

/**
 * The plan file's schema and its hardened YAML read, shared by the server and the offline `factory plan check`.
 * A subpath export (`@software-factory/contract/plan`), not part of the index: the hook never loads `yaml`.
 */

export { notBeforeMs }

export const PLAN_VERSION = 1

/** What an `after` row's close must be for the row to be released: `closed` (any outcome) or `shipped` (`done` or `healed`). */
export const AFTER_NEEDS = ['closed', 'shipped'] as const
export type AfterNeeds = (typeof AFTER_NEEDS)[number]

export const PlanKey = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'a key like `docs-sweep`: lowercase letters, digits, dashes')

export const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,160}$/

/** A row of this file (`docs-sweep`) or of another project's plan (`dotfiles:docs-sweep`). */
export const RowRef = z
  .string()
  .regex(/^(?:[A-Za-z0-9][A-Za-z0-9._~-]{0,160}:)?[a-z0-9][a-z0-9-]*$/, 'a row key, or `<project>:<row key>`')

export const PlanRow = z
  .strictObject({
    key: PlanKey,
    title: z.string().trim().min(1).max(200).optional(),
    /** the short name pages show: a thing or an effect; none: made from the title */
    name: NameInput.optional(),
    /** what the filed Issue's lead reads: free-form; the conventional keys are `FACTS_KEYS` (packages/contract/src/filing.ts) */
    facts: z.record(z.string(), z.unknown()).optional(),
    /** what the Issue is; default `feature` */
    kind: z.enum(ISSUE_KINDS).optional(),
    /** the tier and effort its lead starts on: `{tier, effort}` or `{role}`; default the table's lead role */
    seat: PlanSeat.optional(),
    /** the resource its Issue runs in; the target project's `lanes:` caps how many of a lane run at once */
    lane: LaneName.optional(),
    /** the queue priority its Issue is filed with, as `factory issue prio` sets it: higher runs first among the queued of one plan rank; default 0 */
    prio: z.number().int().min(-1000).max(1000).optional(),
    /** `gate`: the row's lead owes a one-page Spec and waits for the owner's verdict. `spec` is retired: read so an old file parses, never evaluated */
    checkpoint: CheckpointName.optional(),
    /** a project name; default: the project whose plan this is */
    repo: z.string().regex(PROJECT_NAME, 'a project name').optional(),
    /** rows that must be done first, in this file or in another project's plan */
    after: z.array(RowRef).optional(),
    /** `shipped`: every `after` row must have shipped (closed `done` or `healed`); a dropped or cancelled one holds the row. Default `closed`: any close releases it (RS14) */
    after_needs: z.enum(AFTER_NEEDS).optional(),
    not_before: NotBefore.optional(),
    /** whole days the row also waits after the latest close of its `after` rows; needs `after` */
    after_days: z.number().int().min(1).max(365).optional(),
    /** retired (NL6, memory is the limit on parallel leads): read so an old file parses, never evaluated */
    stable_days: z.number().int().min(1).max(365).optional(),
    /** adopt an Issue filed by hand: the row is done when it closes, and nothing is filed for it */
    issue: z.number().int().min(1).optional(),
  })
  // These issues carry the row's path (`rows.<i>`): a nested refinement inherits its element's position.
  .superRefine((row, ctx) => {
    if (row.issue !== undefined) {
      for (const field of [
        'after',
        'after_needs',
        'not_before',
        'after_days',
        'stable_days',
        'repo',
        'kind',
        'seat',
        'lane',
        'prio',
        'checkpoint',
      ] as const) {
        if (row[field] !== undefined)
          ctx.addIssue({ code: 'custom', message: `row ${row.key}: an adopted row (issue) has no ${field}` })
      }
      return
    }
    if (row.title === undefined)
      ctx.addIssue({ code: 'custom', message: `row ${row.key}: title is required unless issue is set` })
    if (row.facts === undefined)
      ctx.addIssue({ code: 'custom', message: `row ${row.key}: facts is required unless issue is set` })
    const afterCount = row.after?.length ?? 0
    if (row.after_days !== undefined && afterCount === 0)
      ctx.addIssue({
        code: 'custom',
        message: `row ${row.key}: after_days counts from its after rows, so it needs after`,
      })
    if (row.after_needs !== undefined && afterCount === 0)
      ctx.addIssue({
        code: 'custom',
        message: `row ${row.key}: after_needs judges its after rows, so it needs after`,
      })
    if (afterCount > PLAN_LIMITS.maxAfter)
      ctx.addIssue({
        code: 'custom',
        message: `row ${row.key}: ${afterCount} after keys, at most ${PLAN_LIMITS.maxAfter} (issue new refuses more); remove edges already implied through other rows (a transitive reduction)`,
      })
  })
export type PlanRow = z.output<typeof PlanRow>

/** The keys of one cycle in a file's own `after` edges, closed (first = last), or `undefined`. */
export function findCycle(edges: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const state = new Map<string, 'walking' | 'done'>()
  const walk = (node: string, path: string[]): string[] | undefined => {
    if (state.get(node) === 'done' || !edges.has(node)) return undefined
    if (state.get(node) === 'walking') return [...path.slice(path.indexOf(node)), node]
    state.set(node, 'walking')
    for (const next of edges.get(node) ?? []) {
      const found = walk(next, [...path, node])
      if (found) return found
    }
    state.set(node, 'done')
    return undefined
  }
  for (const node of edges.keys()) {
    const found = walk(node, [])
    if (found) return found
  }
  return undefined
}

/** A ref as the row of `project` names it: `<project>:<key>` is that project's own row, so its key. */
export const localRef = (ref: string, project: string | undefined): string =>
  project !== undefined && ref.startsWith(`${project}:`) ? ref.slice(project.length + 1) : ref

/**
 * The self-wait or cycle that `<project>:<key>` refs make in a parsed file, which the schema cannot see without the
 * project's name: where it sits and what it says. Undefined where no project is given or the refs make neither.
 */
export function prefixedWait(
  plan: PlanFile,
  project: string | undefined,
): { path: (string | number)[]; message: string } | undefined {
  if (project === undefined) return undefined
  const edges = new Map<string, string[]>()
  for (const [i, row] of plan.rows.entries()) {
    const after = (row.after ?? []).map((on) => localRef(on, project))
    const self = after.indexOf(row.key)
    if (self >= 0) return { path: ['rows', i, 'after', self], message: `row ${row.key} waits for itself` }
    edges.set(
      row.key,
      after.filter((on) => !on.includes(':')),
    )
  }
  const cycle = findCycle(edges)
  if (!cycle) return undefined
  const first = plan.rows.findIndex((row) => row.key === cycle[0])
  return { path: ['rows', Math.max(first, 0), 'after'], message: `after forms a cycle: ${cycle.join(' -> ')}` }
}

/**
 * The plan file's schema. `home` are the keys of the plan a fragment joins (`factory plan check --home`): an `after` may name
 * one of them without its row being in this file. Every other key must be a row of this file.
 */
export const planFileSchema = (home: readonly string[] = []) =>
  z
    .strictObject({
      version: z.literal(PLAN_VERSION),
      rows: z.array(PlanRow),
    })
    .superRefine((plan, ctx) => {
      const keys = new Set<string>()
      plan.rows.forEach((row, i) => {
        if (keys.has(row.key))
          ctx.addIssue({ code: 'custom', message: `duplicate key ${row.key}`, path: ['rows', i, 'key'] })
        keys.add(row.key)
      })
      const own = new Map<string, string[]>()
      plan.rows.forEach((row, i) => {
        own.set(row.key, [])
        ;(row.after ?? []).forEach((on, j) => {
          const path = ['rows', i, 'after', j]
          if (on === row.key) ctx.addIssue({ code: 'custom', message: `row ${row.key} waits for itself`, path })
          if (on.includes(':')) return
          if (!keys.has(on) && !home.includes(on))
            ctx.addIssue({ code: 'custom', message: `row ${row.key}: after names unknown key ${on}`, path })
          own.get(row.key)?.push(on)
        })
      })
      const cycle = findCycle(own)
      if (!cycle) return
      const first = plan.rows.findIndex((row) => row.key === cycle[0])
      ctx.addIssue({
        code: 'custom',
        message: `after forms a cycle: ${cycle.join(' -> ')}`,
        path: ['rows', Math.max(first, 0), 'after'],
      })
    })
export const PlanFile = planFileSchema()
export type PlanFile = z.output<typeof PlanFile>

export type PlanParse = { ok: true; plan: PlanFile; warnings: string[] } | { ok: false; message: string }

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text)

/** A seat that is above the lead row without reading the role table: the opus tier, or the `strong` row. */
const aboveLeadRow = (seat: Seat): boolean => ('role' in seat ? seat.role === STRONG_ROLE : seat.tier === 'opus')

/** A zod error as one line: every issue with its path, clipped. */
export const issuesMessage = (error: z.ZodError): string =>
  clip(
    error.issues.map((issue) => `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`).join('; '),
    600,
  )

/** What a row is warned about whichever layout wrote it: an undeclared lane, a seat above the lead row with no why. */
export function rowWarnings(rows: readonly PlanRow[], lanes: readonly string[] | null): string[] {
  const unknown =
    lanes === null
      ? []
      : rows
          .filter((row) => row.lane !== undefined && row.repo === undefined && !lanes.includes(row.lane))
          .map(
            (row) =>
              `row ${row.key}: lane ${row.lane} is not declared in project.yaml lanes (${lanes.length > 0 ? lanes.join(', ') : 'none declared'}): it is unlimited within leads`,
          )
  // A plan row is never refused for a missing `seat.why` (a refused row holds its whole plan at the last valid version): it
  // files on the lead row (`resolveSeat`) and warns.
  const unsaid = rows
    .filter((row) => row.seat !== undefined && !row.seat.why && aboveLeadRow(row.seat))
    .map(
      (row) =>
        `row ${row.key}: a seat above the lead row has no seat.why, so the row files on the lead row with move-up ({role: lead, moveUp: true}: the strong row only if its lead struggles); to start it on the seat it names, add seat.why (one sentence on what the work needs)`,
    )
  return [...unknown, ...unsaid]
}

/**
 * A parsed YAML document as a plan. Never throws. `lanes` are the lanes the plan's project declares: a row naming
 * another lane is a warning (the lane is then unlimited within `leads`), never a broken plan; `null` means the
 * project's lanes are unknown (no `project.yaml` at hand), so that warning is skipped. A row aimed at another
 * project (`repo`) is not checked here: this parse does not know that project's lanes. `project` is the plan's own name: a
 * `<project>:<key>` ref to its own row is that row for the self-wait and the cycle.
 */
export function parsePlan(
  raw: unknown,
  lanes: readonly string[] | null = [],
  project?: string,
  home: readonly string[] = [],
): PlanParse {
  const parsed = planFileSchema(home).safeParse(raw)
  if (!parsed.success) return { ok: false, message: issuesMessage(parsed.error) }
  const wait = prefixedWait(parsed.data, project)
  if (wait) return { ok: false, message: wait.message }
  const retired = parsed.data.rows
    .filter((row) => row.stable_days !== undefined)
    .map((row) => `row ${row.key}: stable_days is retired and ignored (memory is the limit, not a stable week)`)
  const unread = parsed.data.rows.filter((row) => row.checkpoint === 'spec').map((row) => row.key)
  const noCheckpoint =
    unread.length > 0
      ? [
          `checkpoint: spec is retired and ignored (rows ${unread.join(', ')}): delete the key, or write \`checkpoint: gate\` for an owner gate`,
        ]
      : []
  return {
    ok: true,
    plan: parsed.data,
    warnings: [...retired, ...noCheckpoint, ...rowWarnings(parsed.data.rows, lanes)],
  }
}

/** The most characters a row's facts may hold before `plan check` says to cut them. */
const FACTS_CHARS = 3000

/**
 * The sign that a row's change will pass 800 changed lines, tested on 589 closed steps (30 December 2026): over the newer
 * half of this repo's, 1,200 characters or six numbered steps of `change` marked 87 of 195, and 68 of those 87 passed 800
 * lines (68 of all 102 large ones). In other repos the sign did not hold (2 of 42), so it is this repo's alone.
 */
const LARGE_CHANGE_CHARS = 1200
const LARGE_CHANGE_STEPS = 6
const LARGE_SIGN_REPOS = ['software-factory']

/** A value's text: a string as it is, anything else as its JSON. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : (JSON.stringify(value) ?? ''))

/** The characters of one facts value: an array counts its items, a key is left out. */
const charsOf = (value: unknown): number =>
  Array.isArray(value) ? value.reduce<number>((sum, item) => sum + textOf(item).length, 0) : textOf(value).length

/** A value that says nothing: missing, null, blank, or an empty list or object. */
const isBlank = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) ? value.every((item) => isBlank(item)) : textOf(value).trim() === '' || textOf(value) === '{}')

/** The advice to split a row whose `change` reads like a large one; null for another repo or a small one. */
export const largeSign = (facts: Readonly<Record<string, unknown>>, repo: string): string | null => {
  const { change } = facts
  if (!LARGE_SIGN_REPOS.includes(repo) || isBlank(change)) return null
  const chars = charsOf(change)
  const steps = Array.isArray(change) ? change.length : (textOf(change).match(/^\d+\.\s/gm)?.length ?? 0)
  if (chars < LARGE_CHANGE_CHARS && steps < LARGE_CHANGE_STEPS) return null
  return `likely over 800 changed lines (${chars} characters, ${steps} steps in change; 8 of 10 such steps were): split it if a part can ship alone`
}

/** The advice on one row's facts: the filer's, then a missing `why` and facts over the 3,000-character limit. */
const factsAdvice = (facts: Readonly<Record<string, unknown>>): string[] => {
  const advice = filingAdvice(facts)
  if (isBlank(facts.why)) advice.push("facts.why is missing: say why in the owner's words and the evidence")
  const chars = Object.values(facts).reduce<number>((sum, value) => sum + charsOf(value), 0)
  if (chars > FACTS_CHARS)
    advice.push(`the facts hold ${chars} characters (over ${FACTS_CHARS}): cut to the outcome and the check`)
  return advice
}

/**
 * What `factory plan check` says about rows whose facts leave their lead short. The filer's alone: the server's
 * `warnings` (`parsePlan`) head every `plan show` a lead reads. An adopted row has no facts of its own.
 * `project` is the plan's own name, the repo of a row that names none.
 */
export const planAdvice = (plan: PlanFile, project: string): string[] =>
  plan.rows.flatMap((row) => {
    if (row.facts === undefined) return []
    const large = largeSign(row.facts, row.repo ?? project)
    const lines = [...factsAdvice(row.facts), ...(large === null ? [] : [large])]
    return lines.map((line) => `row ${row.key}: ${line}`)
  })

/** The options of the hardened YAML read: YAML 1.2 core, no merge keys, duplicate keys refused, few aliases. */
export const YAML_OPTIONS = {
  version: '1.2',
  schema: 'core',
  merge: false,
  uniqueKeys: true,
  maxAliasCount: PLAN_LIMITS.maxAliases,
} as const

export const firstLine = (message: string): string => {
  const line =
    message
      .split('\n')
      .find((l) => l.trim() !== '')
      ?.trim() ?? message
  return line.length > 300 ? `${line.slice(0, 300)}…` : line
}

/**
 * The hardened YAML read of the project and plan files: YAML 1.2 core, one document, no merge keys, duplicate keys
 * refused, at most 100 aliases. Whatever is wrong comes back as one message with a position where the parser has one.
 */
export function parseYamlText(text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    const value: unknown = parse(text, { ...YAML_OPTIONS, logLevel: 'error' })
    return { ok: true, value }
  } catch (error) {
    if (error instanceof YAMLParseError) {
      const at = error.linePos?.[0]
      return {
        ok: false,
        message: `${error.code}${at ? ` at line ${at.line}, column ${at.col}` : ''}: ${firstLine(error.message)}`,
      }
    }
    return { ok: false, message: `YAML: ${firstLine(error instanceof Error ? error.message : String(error))}` }
  }
}
