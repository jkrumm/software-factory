import * as z from 'zod'
import { issuesMessage, PlanKey, parseYamlText } from './plan-file.ts'
import { type Need, PlanRowFile } from './plan-folder.ts'

/**
 * A plan template: `templates/<name>.yaml` holds `vars` and `steps`, row skeletons that `factory plan new` writes as real row
 * files. A step's `key` is relative (the row's key is `<plan>-<key>`), `{{var}}` is substituted in every string, `each: <var>`
 * repeats a step once per value, an edge naming a step's `key` means that step's rows, and a gate with `when: {var: value}`
 * is written only for that value. A subpath export
 * (`@software-factory/contract/plan-template`); pure, like the folder's parse.
 */

const VarName = z.string().regex(/^[a-z][a-z0-9_]*$/, 'a variable name: lowercase letters, digits, underscores')

export const PlanTemplate = z.strictObject({
  vars: z.array(
    z.strictObject({
      name: VarName,
      required: z.boolean().optional(),
      /** required only where each named variable has that value */
      requiredWhen: z.record(VarName, z.string()).optional(),
      description: z.string().trim().min(1).max(300),
      /** the only values it takes */
      values: z.array(z.string()).min(1).optional(),
    }),
  ),
  /** the fields beside `key` and `each` are a row file's; `PlanRowFile` judges them once substituted */
  steps: z
    .array(
      z.looseObject({
        key: z.string().trim().min(1).max(200),
        each: VarName.optional(),
        gates: z.array(z.looseObject({ when: z.record(VarName, z.string()).optional() })).optional(),
      }),
    )
    .min(1),
})
export type PlanTemplate = z.output<typeof PlanTemplate>

export type TemplateRow = { key: string; file: PlanRowFile }

export type Instance =
  | {
      ok: true
      rows: TemplateRow[]
      /** keys that were taken and got a suffix */
      renamed: { from: string; to: string }[]
    }
  | { ok: false; message: string }

/** Each variable's values, in the order given; a variable not given has none. */
type Scope = ReadonlyMap<string, readonly string[]>

const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g
const WHOLE = /^\{\{\s*([a-z][a-z0-9_]*)\s*\}\}$/

const substitute = (text: string, scope: Scope): string =>
  text.replace(PLACEHOLDER, (_, name: string) => (scope.get(name) ?? []).join(', '))

const substituteAll = (value: unknown, scope: Scope): unknown => {
  if (typeof value === 'string') return substitute(value, scope)
  if (Array.isArray(value)) return value.map((item) => substituteAll(item, scope))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, substituteAll(item, scope)]))
}

const namesIn = (value: unknown): string[] => {
  if (typeof value === 'string') return [...value.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '')
  if (value === null || typeof value !== 'object') return []
  return Object.values(value).flatMap(namesIn)
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const freeKey = (key: string, taken: ReadonlySet<string>): string => {
  let next = key
  for (let n = 2; taken.has(next); n += 1) next = `${key}-${n}`
  return next
}

type Step = PlanTemplate['steps'][number]

/** One row a step makes: its variables, its key and, for an `each` step, the value it was made for. */
type Planned = { step: Step; scope: Scope; key: string; value: string | undefined }

/** The template's steps and the rows they made. */
type Rows = { steps: readonly Step[]; planned: readonly Planned[] }

const EDGES = ['after', 'needs', 'follows', 'supersedes'] as const

/**
 * The refs one edge entry stands for: the rows of the step it names (of the same value, when both repeat over the same
 * variable), one per value of a variable that is the whole ref, else its substituted text.
 */
function refsOf(ref: string, row: Planned, { steps, planned }: Rows): string[] {
  const step = steps.find((other) => other.key === ref)
  if (step !== undefined) {
    // a step that made no rows leaves no edge
    const paired = step.each !== undefined && step.each === row.step.each
    return planned
      .filter((other) => other.step === step && (!paired || other.value === row.value))
      .map((other) => other.key)
  }
  const whole = WHOLE.exec(ref)?.[1]
  return whole === undefined ? [substitute(ref, row.scope)] : [...(row.scope.get(whole) ?? [])]
}

function edgesOf(entries: readonly unknown[], row: Planned, rows: Rows): unknown[] {
  return entries.flatMap((entry): unknown[] => {
    if (typeof entry === 'string') return refsOf(entry, row, rows)
    const need = entry as Exclude<Need, string> | null
    if (typeof need?.row !== 'string') return [entry]
    return refsOf(need.row, row, rows).map((ref) => ({ ...need, row: ref }))
  })
}

/** The gates a row gets: one with `when` only where every named variable has that value, written without the `when`. */
const gatesOf = (gates: NonNullable<Step['gates']>, scope: Scope): unknown[] =>
  gates.flatMap(({ when, ...gate }) =>
    Object.entries(when ?? {}).every(([name, value]) => scope.get(name)?.includes(value)) ? [gate] : [],
  )

/** The variables given, checked against the template's: none unknown, every required one set. */
function scopeOf(
  template: PlanTemplate,
  vars: readonly (readonly [string, string])[],
): { ok: true; scope: Map<string, string[]> } | { ok: false; message: string } {
  const declared = new Set(template.vars.map((v) => v.name))
  const used = namesIn(template.steps).concat(
    template.steps.flatMap((step) => step.each ?? []),
    template.steps.flatMap((step) => (step.gates ?? []).flatMap((gate) => Object.keys(gate.when ?? {}))),
  )
  const undeclared = used.find((name) => !declared.has(name))
  if (undeclared !== undefined)
    return { ok: false, message: `the template uses {{${undeclared}}} and declares no such var` }
  const scope = new Map<string, string[]>()
  for (const [name, value] of vars) {
    if (!declared.has(name))
      return { ok: false, message: `no var ${name}; the template takes ${[...declared].join(', ')}` }
    const values = template.vars.find((v) => v.name === name)?.values
    if (values !== undefined && !values.includes(value))
      return { ok: false, message: `--var ${name} takes ${values.join(' or ')}, got: ${value}` }
    if (values !== undefined && scope.has(name)) return { ok: false, message: `--var ${name} is given once` }
    if (value.trim() !== '') scope.set(name, [...(scope.get(name) ?? []), value])
  }
  const holds = (when: Record<string, string>) =>
    Object.entries(when).every(([name, v]) => scope.get(name)?.includes(v))
  const missing = template.vars.filter(
    (v) => (v.required || (v.requiredWhen !== undefined && holds(v.requiredWhen))) && !scope.has(v.name),
  )
  if (missing.length > 0)
    return { ok: false, message: `missing ${missing.map((v) => `--var ${v.name}=... (${v.description})`).join(', ')}` }
  return { ok: true, scope }
}

/** A template's text as its shape. */
export function parseTemplate(text: string): { ok: true; template: PlanTemplate } | { ok: false; message: string } {
  const read = parseYamlText(text)
  if (!read.ok) return read
  const parsed = PlanTemplate.safeParse(read.value)
  return parsed.success ? { ok: true, template: parsed.data } : { ok: false, message: issuesMessage(parsed.error) }
}

/** The rows a template makes for one plan. Pure; never throws. */
export function instantiate(input: {
  template: PlanTemplate
  /** the plan's name: the prefix of every row's key */
  plan: string
  /** what each row is stamped with: `<name>@<sha7>` */
  stamp: string
  /** name and value as given; a name given twice is a list */
  vars: readonly (readonly [string, string])[]
  /** the keys already used */
  taken: ReadonlySet<string>
}): Instance {
  const { template, plan, stamp, taken } = input
  const given = scopeOf(template, input.vars)
  if (!given.ok) return given
  const used = new Set(taken)
  const renamed: { from: string; to: string }[] = []
  // keys first: an edge may name a step written after it
  const planned: Planned[] = []
  for (const step of template.steps) {
    const values = step.each === undefined ? [undefined] : (given.scope.get(step.each) ?? [])
    for (const value of values) {
      const scope = value === undefined ? given.scope : new Map([...given.scope, [step.each ?? '', [value]]])
      const wanted = slug(`${plan}-${substitute(step.key, scope)}`)
      const key = freeKey(wanted, used)
      if (!PlanKey.safeParse(key).success) return { ok: false, message: `step ${step.key} makes no key` }
      if (key !== wanted) renamed.push({ from: wanted, to: key })
      used.add(key)
      planned.push({ step, scope, key, value })
    }
  }
  const rows: TemplateRow[] = []
  for (const row of planned) {
    const { key: _key, each: _each, gates, ...skeleton } = row.step
    const raw: Record<string, unknown> = { ...skeleton }
    const held = gatesOf(gates ?? [], row.scope)
    if (held.length > 0) raw.gates = held
    for (const field of EDGES) {
      const entries = raw[field]
      if (!Array.isArray(entries)) continue
      const refs = edgesOf(entries, row, { steps: template.steps, planned })
      if (refs.length > 0) raw[field] = refs
      else delete raw[field]
    }
    const values = Object.fromEntries(
      Object.entries(raw).map(([name, value]) => [
        name,
        (EDGES as readonly string[]).includes(name) ? value : substituteAll(value, row.scope),
      ]),
    )
    const parsed = PlanRowFile.safeParse({ ...values, template: stamp })
    if (!parsed.success) return { ok: false, message: `row ${row.key}: ${issuesMessage(parsed.error)}` }
    rows.push({ key: row.key, file: parsed.data })
  }
  return { ok: true, rows, renamed }
}
