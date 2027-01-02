import * as z from 'zod'
import {
  findCycle,
  localRef,
  issuesMessage,
  notBeforeMs,
  PlanKey,
  type PlanRow,
  PROJECT_NAME,
  parseYamlText,
  RowRef,
} from './plan-file.ts'
import { NameInput } from './issues.ts'
import { LaneName } from './lane.ts'
import { NotBefore } from './not-before.ts'
import { PLAN_LIMITS } from './planning.ts'
import type { PlanEdgeKind, PlanGateKind } from './read-models.ts'
import { PlanSeat } from './seat.ts'
import { ISSUE_KINDS, ISSUE_OUTCOMES, SHIPPED_ELSEWHERE } from './vocab.ts'

/**
 * A plan as a folder: `docs/plan/<plan>/` holds `plan.md`, one `<key>.yaml` per row and `done/`. This is the one parse of it,
 * shared by the server's reader and the CLI's check, split and tidy: a pure function over a map of path to text, so neither
 * touches a disk to share it. A subpath export (`@software-factory/contract/plan-folder`), like the legacy plan's.
 */

/** How a done row's Issue closed. */
export const DONE_OUTCOMES = [...ISSUE_OUTCOMES, SHIPPED_ELSEWHERE] as const

/** An Issue a row waits for by number: `'#5156'`. */
export const IssueNeed = z.string().regex(/^#[1-9][0-9]*$/, "an Issue like '#5156'")

/** A row (`docs-sweep`, `dotfiles:docs-sweep`) or an Issue (`'#5156'`). */
const Wait = z.union([RowRef, IssueNeed])

/**
 * What a row must wait for before it files: a row (`ch-row-schema`, `dotfiles:docs-sweep`) or an Issue (`'#5156'`) that shipped
 * (closed `done` or `healed`), or `{row, days}`: shipped, and `days` whole days after its close. `closed: true` on the
 * object form releases it on any close, not only a shipped one (the legacy plan's `after_days` without `after_needs: shipped`).
 */
export const Need = z.union([
  RowRef,
  IssueNeed,
  z
    .strictObject({
      row: Wait,
      days: z.number().int().min(1).max(365),
      closed: z.literal(true).optional(),
    })
    .meta({ id: 'PlanNeedDays' }),
])
export type Need = z.output<typeof Need>

const Words = z.string().trim().min(1).max(500)

/** What holds a row until something outside the plan happens: a date, a release, the owner's answer, a pull request's merge. */
export const Gate = z.union([
  z.strictObject({ date: NotBefore }),
  z.strictObject({ release: z.string().trim().min(1).max(200) }),
  /** `factory plan check` holds an open row's owner gate to all four (`ownerGateGaps`); a filed or done row may lack them */
  z.strictObject({
    owner: Words,
    /** each answer and what it does, in the order the owner reads them (a list: a stored map loses its order) */
    answers: z
      .array(z.strictObject({ answer: z.string().trim().min(1).max(120), does: Words }))
      .max(10)
      .optional(),
    default: Words.optional(),
    by: NotBefore.optional(),
  }),
  z.strictObject({ pr: z.string().trim().min(1).max(200) }),
])
export type Gate = z.output<typeof Gate>
export type OwnerGate = Extract<Gate, { owner: string }>

/** What an owner gate does not say, so that the owner could not act on its card; none for a whole one. */
export function ownerGateGaps({ owner, answers, default: fallback, by }: OwnerGate): string[] {
  const named = [...new Set((answers ?? []).map(({ answer }) => answer))]
  return [
    ...(owner.includes('?') ? [] : ['`owner` is the question itself, with its question mark, not a title']),
    ...(named.length >= 2 ? [] : ['`answers` names at least two answers, each with what it does']),
    ...(named.length === (answers?.length ?? 0) ? [] : ['`answers` names each answer once']),
    ...(fallback !== undefined && named.includes(fallback) ? [] : ['`default` is one of the `answers`']),
    ...(by === undefined ? ['`by` is the date the default is taken'] : []),
  ]
}

/** A plan's short name, as a list shows it. */
export const PlanName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((name) => name.split(/\s+/).length <= 3, 'at most 3 words')
export type PlanName = z.output<typeof PlanName>

/** The row's structure, in the order a file writes it; `facts` comes last, after the fields only a done file has. */
const HEAD = {
  title: z.string().trim().min(1).max(200),
  /** the short name pages show of the filed change: at most 60 characters, a thing or an effect */
  name: NameInput.optional(),
  /** what the filed Issue is; default `feature` */
  kind: z.enum(ISSUE_KINDS).optional(),
  /** a name that groups rows (a track) */
  group: z.string().trim().min(1).max(80).optional(),
  /** the tier and effort its lead starts on: `{tier, effort}` or `{role}` */
  seat: PlanSeat.optional(),
  /** a project name; default: the project whose plan this is */
  repo: z.string().regex(PROJECT_NAME, 'a project name').optional(),
  lane: LaneName.optional(),
  /** the queue priority its Issue is filed with; default 0 */
  prio: z.number().int().min(-1000).max(1000).optional(),
  /** the taste checkpoint: its lead owes a Spec and waits for the owner's verdict. Distinct from an owner gate (`gates`) */
  checkpoint: z.literal('gate').optional(),
  /** the parts of the repo the row owns */
  paths: z.array(z.string().trim().min(1).max(300)).optional(),
  /** rows or Issues this one orders after without needing them to have shipped: released by any close */
  after: z.array(Wait).optional(),
  needs: z.array(Need).optional(),
  gates: z.array(Gate).optional(),
  /** rows this one follows up */
  follows: z.array(RowRef).optional(),
  /** rows this one replaces */
  supersedes: z.array(RowRef).optional(),
  /** the template the row was written from, `<name>@<sha7>` of its text (`factory plan new` writes it) */
  template: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*(@[0-9a-f]{7})?$/, 'a template stamp like `read@1a2b3c4`')
    .optional(),
  /** a dated measurement, not a build */
  measures: z.string().trim().min(1).max(200).optional(),
} as const

const FACTS = { facts: z.record(z.string(), z.unknown()) } as const

/** One open row: the file `<key>.yaml`. The key is the file name, never a field. */
export const PlanRowFile = z.strictObject({ ...HEAD, ...FACTS })
export type PlanRowFile = z.output<typeof PlanRowFile>

/** A done row: the row as filed plus its Issue, how it closed and, where known, when. */
export const PlanDoneFile = z.strictObject({
  ...HEAD,
  issue: z.number().int().min(1),
  outcome: z.enum(DONE_OUTCOMES),
  closed: NotBefore.optional(),
  ...FACTS,
})
export type PlanDoneFile = z.output<typeof PlanDoneFile>

/**
 * A done row of which only its Issue is known: what `plan split` writes for an adopted row of the legacy plan (`issue`), with
 * that row's title and facts where it had them. The Issue is its record.
 */
export const PlanDoneStub = z.strictObject({
  issue: z.number().int().min(1),
  title: HEAD.title.optional(),
  name: HEAD.name,
  facts: FACTS.facts.optional(),
})
export type PlanDoneStub = z.output<typeof PlanDoneStub>

const STUB_FIELDS: ReadonlySet<string> = new Set(Object.keys(PlanDoneStub.shape))

/** The schema a file in `done/` is held to: a stub when it says nothing a stub cannot, else a whole done row. */
export const doneSchemaOf = (value: unknown): typeof PlanDoneStub | typeof PlanDoneFile =>
  value !== null && typeof value === 'object' && Object.keys(value).every((name) => STUB_FIELDS.has(name))
    ? PlanDoneStub
    : PlanDoneFile

/** The fields of a row file in the order a writer puts them. */
export const ROW_FIELD_ORDER: readonly string[] = [...Object.keys(HEAD), 'issue', 'outcome', 'closed', 'facts']

/** A segment of a row key after its first dash: the `eff` of `ag-eff-spike`. */
const ChunkSegment = z.string().regex(/^[a-z0-9]+$/, 'a key segment: lowercase letters and digits')

/**
 * The named chunks of a plan: a readable name to the row-key segments it holds. A segment that no entry names is its own chunk,
 * named by the segment. A segment in two chunks is refused, and so is a name with no segment.
 */
export const PlanChunks = z
  .record(z.string().trim().min(1).max(80), z.array(ChunkSegment).min(1).max(40))
  .superRefine((chunks, ctx) => {
    const owner = new Map<string, string>()
    for (const [name, segments] of Object.entries(chunks))
      segments.forEach((segment, index) => {
        const first = owner.get(segment)
        if (first !== undefined && first !== name)
          ctx.addIssue({
            code: 'custom',
            path: [name, index],
            message: `segment ${segment} is in chunks ${first} and ${name}`,
          })
        else owner.set(segment, name)
      })
  })
export type PlanChunks = z.output<typeof PlanChunks>

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "a month like '2027-03'")

/** The months a later plan aims at: a target, never a gate. */
export const LaterWindow = z
  .strictObject({ from: Month, to: Month.optional() })
  .refine(({ from, to }) => to === undefined || to >= from, { path: ['to'], message: '`to` is not before `from`' })
export type LaterWindow = z.output<typeof LaterWindow>

/** A plan as another plan names it: `<project>/<plan>`. */
export const PlanRef = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._~-]{0,160}\/[a-z0-9][a-z0-9-]*$/, "a plan like 'software-factory/demo'")
export type PlanRef = z.output<typeof PlanRef>

/** What says a plan is later, and what it waits for; an empty block says only that. */
export const PlanLater = z.strictObject({
  window: LaterWindow.optional(),
  when: z.string().trim().min(1).max(200).optional(),
  after: z
    .array(PlanRef)
    .min(1)
    .max(5)
    .refine((refs) => new Set(refs).size === refs.length, 'names each plan once')
    .optional(),
})
export type PlanLater = z.output<typeof PlanLater>

/** The frontmatter of `plan.md`; its body is free text. */
export const PlanMdFront = z.strictObject({
  product: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  name: PlanName.optional(),
  /** the projects the plan builds */
  about: z
    .array(z.string().regex(PROJECT_NAME, 'a project name'))
    .min(1)
    .max(10)
    .refine((names) => new Set(names).size === names.length, 'names each project once')
    .optional(),
  /** what is true once the plan is built */
  outcome: z.string().trim().min(1).max(200).optional(),
  /** what the plan did not look at, said before it starts */
  not_looked_at: z.string().trim().min(1).max(500).optional(),
  /** where the concept lives: a vault page or a Report */
  concept: z.string().trim().min(1).max(500).optional(),
  appetite: z.strictObject({ usd: z.number().min(0), days: z.number().int().min(1).max(3650) }).optional(),
  /** what the owner settled, dated, in his words */
  decided: z
    .array(
      z.strictObject({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date like 2026-12-06'),
        words: Words,
      }),
    )
    .optional(),
  /** readable names for groups of row-key segments (the second segment of a key is its chunk): `Launch: [v1, cutover]` */
  chunks: PlanChunks.optional(),
  /** the plan is not being built yet */
  later: PlanLater.optional(),
  /** all tests run once and one release leaves, both after the plan's last row has landed; absent: as the repo's own rules say */
  release: z.literal('together').optional(),
})
export type PlanMdFront = z.output<typeof PlanMdFront>

export type FrontmatterParse<T> = { ok: true; front: T; body: string } | { ok: false; message: string }

/** YAML frontmatter between `---` lines, held to `schema`, then the body; `what` names the file in the refusal. */
export function parseFrontmatter<T>(text: string, schema: z.ZodType<T>, what: string): FrontmatterParse<T> {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(text)
  if (!match) return { ok: false, message: `${what} starts with a frontmatter between two --- lines` }
  const read = parseYamlText(match[1] ?? '')
  if (!read.ok) return { ok: false, message: read.message }
  const parsed = schema.safeParse(read.value)
  if (!parsed.success) return { ok: false, message: issuesMessage(parsed.error) }
  return { ok: true, front: parsed.data, body: match[2] ?? '' }
}

export type PlanMdParse = FrontmatterParse<PlanMdFront>

/** `plan.md`: its frontmatter, then the body. */
export const parsePlanMd = (text: string): PlanMdParse => parseFrontmatter(text, PlanMdFront, 'plan.md')

export type PlanProblem = {
  file: string
  level: 'error' | 'warning'
  message: string
  /** where in the file's YAML it sits (`['after', 1]`); absent: the file as a whole (its name is the key) */
  at?: (string | number)[]
  /** the file's text did not read as YAML or did not fit its schema: a reader with the document can place each issue */
  unread?: true
}

export type RowEdge = { ref: string; kind: PlanEdgeKind; days: number | null }

/** The edges a row writes, as a picture draws them; `{row, days, closed}` is released by any close, so it is an `after` edge. */
export const rowEdges = (row: Partial<PlanRowFile>): RowEdge[] => [
  ...(row.after ?? []).map((ref): RowEdge => ({ ref, kind: 'after', days: null })),
  ...(row.needs ?? []).map((need): RowEdge =>
    typeof need === 'string'
      ? { ref: need, kind: 'needs', days: null }
      : { ref: need.row, kind: need.closed ? 'after' : 'needs', days: need.days },
  ),
  ...(row.follows ?? []).map((ref): RowEdge => ({ ref, kind: 'follows', days: null })),
  ...(row.supersedes ?? []).map((ref): RowEdge => ({ ref, kind: 'supersedes', days: null })),
]

/** By the field that names it, never by key order: a stored row comes out of `jsonb` with its keys shortest first. */
const gateKind = (gate: Gate): PlanGateKind => {
  if ('owner' in gate) return 'owner'
  if ('date' in gate) return 'date'
  return 'release' in gate ? 'release' : 'pr'
}

/** The gates a row waits on, each once: a days wait is a date, the taste checkpoint is the owner's. */
export const rowGates = (row: Partial<PlanRowFile>): PlanGateKind[] => [
  ...new Set<PlanGateKind>([
    ...(row.gates ?? []).map(gateKind),
    ...(rowEdges(row).some((edge) => edge.days !== null) ? (['date'] as const) : []),
    ...(row.checkpoint === 'gate' ? (['owner'] as const) : []),
  ]),
]

export type FolderRow = { key: string; file: string; done: boolean; row: PlanRowFile | PlanDoneFile | PlanDoneStub }

export type PlanFolder = {
  rows: FolderRow[]
  plan: { front: PlanMdFront; body: string } | null
  problems: PlanProblem[]
}

/** Why a row file has no place in the layout. */
export const MISPLACED_ROW = 'a row file lives in docs/plan/<plan>/ or its done/'

/** Where a path below `docs/plan/` sits: its plan's folder and whether it is in `done/`; null: outside the layout. */
export function rowPlace(below: string): { plan: string; done: boolean } | null {
  const parts = below.split('/')
  const done = parts.length === 3 && parts[1] === 'done'
  return parts.length === 2 || done ? { plan: parts[0] ?? '', done } : null
}

export type PlanFolderInput = {
  /** path to text: `<key>.yaml`, `done/<key>.yaml`, `plan.md`, under any prefix; other files are ignored */
  files: Readonly<Record<string, string>> | ReadonlyMap<string, string>
  /** the keys of the legacy `docs/plan.yaml`, so a key in both layouts is found */
  legacyKeys?: Iterable<string>
  /** the legacy plan's own edges (its `after` lists), so a cycle through it is found too */
  legacyEdges?: ReadonlyMap<string, readonly string[]>
  /** the legacy plan's path, named in a problem; default `docs/plan.yaml` */
  legacyFile?: string
  /** the plan's project name: a `<project>:<key>` ref to its own row is that row, for the self-wait and the cycle */
  project?: string
}

const sizeOf = (text: string): number => new TextEncoder().encode(text).length

/** A reference to a row of this plan: not another project's (`a:b`) and not an Issue (`#5`). */
const ownRef = (ref: string): boolean => !ref.includes(':') && !ref.startsWith('#')

type Ref = { ref: string; at: (string | number)[] }

const listRefs = (field: string, refs: readonly string[] = []): Ref[] => refs.map((ref, i) => ({ ref, at: [field, i] }))

/** What a row waits for, each with its place in the file. */
const waitsOf = (row: Partial<PlanRowFile>): Ref[] => [
  ...listRefs('after', row.after),
  ...(row.needs ?? []).map((need, i) =>
    typeof need === 'string' ? { ref: need, at: ['needs', i] } : { ref: need.row, at: ['needs', i, 'row'] },
  ),
]

/**
 * The folder as rows and problems. Pure; never throws. An error problem means the folder is broken (the server keeps the last
 * valid one); a warning is for the filer to read. Every problem names its file.
 */
export function parsePlanFolder(input: PlanFolderInput): PlanFolder {
  const entries = input.files instanceof Map ? [...input.files] : Object.entries(input.files)
  const problems: PlanProblem[] = []
  const error = (file: string, message: string, at?: PlanProblem['at']) =>
    problems.push({ file, level: 'error', message, ...(at ? { at } : {}) })
  const warn = (file: string, message: string, at: PlanProblem['at']) =>
    problems.push({ file, level: 'warning', message, ...(at ? { at } : {}) })
  const unread = (file: string, message: string) => problems.push({ file, level: 'error', message, unread: true })
  const rows: FolderRow[] = []
  let plan: PlanFolder['plan'] = null
  let planFile = ''
  const byKey = new Map<string, FolderRow>()

  for (const [path, text] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    const parts = path.split('/')
    const name = parts[parts.length - 1] ?? path
    const size = sizeOf(text)
    if ((name === 'plan.md' || name.endsWith('.yaml')) && size > PLAN_LIMITS.maxRowFileBytes) {
      error(path, `${size} bytes, at most ${PLAN_LIMITS.maxRowFileBytes} per file`)
      continue
    }
    if (name === 'plan.md') {
      const parsed = parsePlanMd(text)
      if (!parsed.ok) unread(path, parsed.message)
      else if (planFile) error(path, `a second plan.md: ${planFile} is the plan's`)
      else {
        plan = { front: parsed.front, body: parsed.body }
        planFile = path
      }
      continue
    }
    if (name.endsWith('.yml')) {
      error(path, 'a row file ends in .yaml')
      continue
    }
    if (!name.endsWith('.yaml')) continue
    const key = name.slice(0, -'.yaml'.length)
    const done = parts[parts.length - 2] === 'done'
    if (!PlanKey.safeParse(key).success) {
      error(path, `file name ${name} is not a key: lowercase letters, digits, dashes, then .yaml`)
      continue
    }
    const read = parseYamlText(text)
    if (!read.ok) {
      unread(path, read.message)
      continue
    }
    const parsed = (done ? doneSchemaOf(read.value) : PlanRowFile).safeParse(read.value)
    if (!parsed.success) {
      unread(path, issuesMessage(parsed.error))
      continue
    }
    const seen = byKey.get(key)
    if (seen) {
      error(path, `key ${key} is also in ${seen.file}: a key is one file, open or done`)
      continue
    }
    const row: FolderRow = { key, file: path, done, row: parsed.data }
    byKey.set(key, row)
    rows.push(row)
  }

  const legacy = new Set(input.legacyKeys ?? [])
  const legacyFile = input.legacyFile ?? 'docs/plan.yaml'
  for (const row of rows)
    if (legacy.has(row.key)) error(row.file, `key ${row.key} is also in ${legacyFile}: a key is in one layout`)

  const known = (ref: string): boolean => byKey.has(ref) || legacy.has(ref)
  const edges = new Map<string, string[]>()
  for (const [key, refs] of input.legacyEdges ?? [])
    if (!byKey.has(key)) edges.set(key, refs.map((ref) => localRef(ref, input.project)).filter(ownRef))
  for (const { key, file, done, row: parsed } of rows) {
    const row: Partial<PlanRowFile> = parsed
    const waits = waitsOf(row).filter(({ ref }) => ownRef(ref))
    const self = waitsOf(row).find(({ ref }) => localRef(ref, input.project) === key)
    if (self) error(file, `row ${key} waits for itself`, self.at)
    const count = (row.after?.length ?? 0) + (row.needs?.length ?? 0)
    if (!done && count > PLAN_LIMITS.maxAfter)
      error(
        file,
        `${count} after and needs keys, at most ${PLAN_LIMITS.maxAfter}; remove edges already implied through other rows`,
        [row.after ? 'after' : 'needs'],
      )
    for (const { ref, at } of [
      ...waits,
      ...listRefs('follows', row.follows),
      ...listRefs('supersedes', row.supersedes),
    ])
      if (ownRef(ref) && ref !== key && !known(ref)) warn(file, `row ${key} names unknown key ${ref}`, at)
    if (!done && !isReadRow(parsed))
      for (const { ref, at } of waits)
        if (isReadRow(byKey.get(ref)?.row) && !byKey.get(ref)?.done)
          warn(
            file,
            `row ${key} waits for read row ${ref}: a build behind a read stands still for its days; wait for the build the read measures`,
            at,
          )
    edges.set(
      key,
      waitsOf(row)
        .map(({ ref }) => localRef(ref, input.project))
        .filter((ref) => ownRef(ref) && ref !== key),
    )
  }
  const cycle = findCycle(edges)
  if (cycle) {
    const at = cycle.findIndex((key) => byKey.has(key))
    const first = byKey.get(cycle[at] ?? '')
    const next = first && waitsOf(first.row).find(({ ref }) => localRef(ref, input.project) === cycle[at + 1])
    error(first?.file ?? legacyFile, `after and needs form a cycle: ${cycle.join(' -> ')}`, next?.at)
  }
  return { rows, plan, problems }
}

/** Whether a row measures what a build did: it says so (`measures`) or came from the `read` template. */
export const isReadRow = (row: FolderRow['row'] | undefined): boolean =>
  row !== undefined &&
  (('measures' in row && row.measures !== undefined) || ('template' in row && row.template?.split('@')[0] === 'read'))

/** Whether a folder has no error problem. */
export const folderOk = (folder: PlanFolder): boolean => !folder.problems.some((problem) => problem.level === 'error')

export type RowConversion<T> = { ok: true; value: T } | { ok: false; message: string }

const set = <T extends object>(target: T, values: Partial<Record<keyof T | string, unknown>>): T => {
  for (const [name, value] of Object.entries(values))
    if (value !== undefined) (target as Record<string, unknown>)[name] = value
  return target
}

/**
 * A legacy `PlanRow` as a row file and its key. An adopted row (`issue`) has none: its Issue is the record. `checkpoint: spec`
 * and `stable_days` have no place in the new shape and are dropped (read as none and ignored in the legacy plan too).
 */
export function fromLegacyRow(input: { row: PlanRow }): RowConversion<{ key: string; file: PlanRowFile }> {
  const { row } = input
  if (row.issue !== undefined)
    return { ok: false, message: `row ${row.key} adopts Issue ${row.issue}: it has no row file` }
  if (row.title === undefined || row.facts === undefined)
    return { ok: false, message: `row ${row.key} has no title or facts` }
  const deps = row.after ?? []
  const days = row.after_days
  const shipped = row.after_needs === 'shipped'
  let after: string[] | undefined
  let needs: Need[] | undefined
  if (deps.length > 0) {
    if (days === undefined && !shipped) after = [...deps]
    else if (days === undefined) needs = [...deps]
    else needs = deps.map((ref) => (shipped ? { row: ref, days } : { row: ref, days, closed: true as const }))
  }
  const file = set({} as PlanRowFile, {
    title: row.title,
    name: row.name,
    kind: row.kind,
    seat: row.seat,
    repo: row.repo,
    lane: row.lane,
    prio: row.prio,
    checkpoint: row.checkpoint === 'gate' ? 'gate' : undefined,
    after,
    needs,
    gates: row.not_before === undefined ? undefined : [{ date: row.not_before }],
    facts: row.facts,
  })
  return { ok: true, value: { key: row.key, file } }
}

/**
 * A row file as today's `PlanRow`, so the old filing path serves folder rows until rows are filed from the folder. What the
 * legacy row cannot say is refused, with why: an Issue in `needs` or `after`, a gate other than a date, `after` beside `needs`, needs that differ
 * in days or in what releases them. `group`, `paths`, `follows`, `supersedes`, `template` and `measures` are not filing inputs and are dropped.
 */
export function toLegacyRow(input: { key: string; file: PlanRowFile }): RowConversion<PlanRow> {
  const { key, file } = input
  const refuse = (message: string): RowConversion<PlanRow> => ({ ok: false, message: `row ${key}: ${message}` })
  const gates = file.gates ?? []
  const other = gates.find((gate) => !('date' in gate))
  if (other) return refuse(`a ${gateKind(other)} gate has no legacy form`)
  const dates = gates.flatMap((gate) => ('date' in gate ? [gate.date] : []))
  const notBefore = dates.sort((a, b) => notBeforeMs(b) - notBeforeMs(a))[0]

  const orders = file.after ?? []
  const needs = file.needs ?? []
  let after: string[] | undefined
  let afterNeeds: 'shipped' | undefined
  let afterDays: number | undefined
  if (orders.length > 0 && needs.length > 0) return refuse('after beside needs has no legacy form')
  if (orders.some((ref) => ref.startsWith('#'))) return refuse('an Issue in after has no legacy form')
  if (orders.length > 0) after = [...orders]
  if (needs.length > 0) {
    const named = needs.map((need) =>
      typeof need === 'string' ? { ref: need } : { ref: need.row, days: need.days, closed: need.closed === true },
    )
    if (named.some((need) => need.ref.startsWith('#'))) return refuse('an Issue need has no legacy form')
    const first = named[0]
    if (named.some((need) => need.days !== first?.days || (need.closed ?? false) !== (first?.closed ?? false)))
      return refuse('needs differ in days or in what releases them: the legacy row has one of each')
    after = named.map((need) => need.ref)
    afterDays = first?.days
    if (!first?.closed) afterNeeds = 'shipped'
  }
  const legacy = set<PlanRow>(
    { key },
    {
      title: file.title,
      name: file.name,
      facts: file.facts,
      kind: file.kind,
      seat: file.seat,
      lane: file.lane,
      prio: file.prio,
      checkpoint: file.checkpoint,
      repo: file.repo,
      after,
      after_needs: afterNeeds,
      not_before: notBefore,
      after_days: afterDays,
    },
  )
  return { ok: true, value: legacy }
}

/** A row's `after` and `needs` refs rewritten, e.g. between `'#<issue>'` and the key of the done row that adopts it. */
export function mapRefs(file: PlanRowFile, map: (ref: string) => string): PlanRowFile {
  const need = (entry: Need): Need => (typeof entry === 'string' ? map(entry) : { ...entry, row: map(entry.row) })
  return {
    ...file,
    ...(file.after ? { after: file.after.map(map) } : {}),
    ...(file.needs ? { needs: file.needs.map(need) } : {}),
  }
}

/** A row file as the server stores it (`factory.plan_rows`). */
export interface StoredRowFile {
  key: string
  plan: string
  path: string
  /** false: the file is in `done/`, or gone from the branch */
  open: boolean
  /** the file's fields but `facts`; null when it never parsed */
  head: unknown
  facts: unknown
  parseError: string | null
}

/** One row as the plan holds it, whichever layout wrote it. */
export interface ServedRow {
  row: PlanRow
  /** the plan folder's name; null for a row of `docs/plan.yaml` */
  plan: string | null
  path: string
  /** why the row's file was not taken over: the row is listed and never filed */
  error: string | null
  /** an open folder row's file as it parses now: what its Issue is filed from, edges and gates included */
  file?: PlanRowFile
}

export const LEGACY_PLAN_PATH = 'docs/plan.yaml'

export const legacyServed = <R>(rows: readonly R[]) =>
  rows.map((row) => ({ row, plan: null, path: LEGACY_PLAN_PATH, error: null }))

type StoredHead = Partial<PlanRowFile> & { issue?: number }

const headOf = (stored: StoredRowFile): StoredHead | null =>
  stored.head !== null && typeof stored.head === 'object' ? stored.head : null

/** Whether a stored path is a file of a plan's `done/`. */
export const isDonePath = (path: string): boolean => rowPlace(path.slice('docs/plan/'.length))?.done === true

/** In the branch's folder: an open file, or one in `done/`. A removed open row is not a row any more (a pruned one). */
export const listed = (stored: StoredRowFile): boolean => stored.open || isDonePath(stored.path)

/**
 * The stored folder rows of one project as legacy rows, by plan then key (a folder has no row order). A key
 * `docs/plan.yaml` holds is that file's. A done row that names its Issue is an adopted row; a `'#<issue>'` wait on it
 * is a wait on its key. A file that does not parse keeps its last good row and says why; one that never parsed is its
 * key alone.
 */
export function servedFolderRows(rows: readonly StoredRowFile[], legacyKeys: ReadonlySet<string>): ServedRow[] {
  const own = rows
    .filter((stored) => listed(stored) && !legacyKeys.has(stored.key))
    .sort((a, b) => a.plan.localeCompare(b.plan) || a.key.localeCompare(b.key))
  const adopted = new Map<string, string>()
  for (const stored of own) {
    const issue = headOf(stored)?.issue
    if (issue !== undefined && !adopted.has(`#${issue}`)) adopted.set(`#${issue}`, stored.key)
  }
  return own.map((stored) => {
    const { key, plan, path, parseError } = stored
    const served = (row: PlanRow, error = parseError): ServedRow => ({ row, plan, path, error })
    const head = headOf(stored)
    if (!head) return served({ key }, parseError ?? 'not a row file')
    const facts = (stored.facts ?? undefined) as PlanRowFile['facts'] | undefined
    const named = set<PlanRow>({ key }, { title: head.title, name: head.name, facts, kind: head.kind })
    if (head.issue !== undefined) return served({ ...named, issue: head.issue })
    const file = { ...head, facts } as PlanRowFile
    const filed = parseError === null && stored.open ? { file } : {}
    const legacy = toLegacyRow({ key, file: mapRefs(file, (ref) => adopted.get(ref) ?? ref) })
    if (legacy.ok) return { ...served(legacy.value), ...filed }
    // What a legacy row cannot say (a non-date gate, an Issue wait, needs of mixed days) is filed from the file: the row is
    // filable once the rows it waits for are done, and its Issue is held by the edges and gates the file writes.
    const waits = [...(head.after ?? []), ...(head.needs ?? []).map((n) => (typeof n === 'string' ? n : n.row))]
      .map((ref) => adopted.get(ref) ?? ref)
      .filter((ref) => !ref.startsWith('#'))
    const after = waits.length > 0 ? waits : undefined
    // the owner gate still counts: a Replan that touches the row waits for him
    const row = set<PlanRow>(named, { repo: head.repo, after, checkpoint: head.checkpoint })
    return parseError === null && stored.open
      ? { ...served(row, null), ...filed }
      : served(row, parseError ?? legacy.message)
  })
}
