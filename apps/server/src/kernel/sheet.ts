import * as z from 'zod'

/**
 * An Issue's facts as data: the free text it was filed with (a plan row's head line) and its named facts in filing order.
 * Order is a list's, not an object's: `jsonb` does not keep a key order. A value is the text the lead reads.
 */
const Fact = z.object({ name: z.string(), value: z.string() })
export type Fact = z.infer<typeof Fact>
export const Sheet = z.object({ body: z.string(), facts: z.array(Fact) })
export type Sheet = z.infer<typeof Sheet>

/** The one key a caller inside the server writes; no filer's key, and the brief shows it apart. */
export const STEWARD_KEY = 'steward'

const EMPTY_SHEET: Sheet = { body: '', facts: [] }

/** The named facts of a JSON object: a string as it is, anything else as JSON. */
export const factsOf = (facts: Record<string, unknown>): Fact[] =>
  Object.entries(facts).map(([name, value]) => ({
    name,
    value: typeof value === 'string' ? value : JSON.stringify(value),
  }))

/** What the lead reads: the free text, then the facts as `name: value` lines. */
export const sheetText = ({ body, facts }: Sheet): string =>
  [body, ...facts.map((fact) => `${fact.name}: ${fact.value}`)].filter(Boolean).join('\n')

/** A fact's first line in a note stored without its sheet: a lowercase name, so `Tests: ...` inside a value is not one. */
const FACT_LINE = /^([a-z][A-Za-z0-9_-]*): (.*)$/

/** The sheet of a facts note filed before notes carried one: the lines before the first fact are the free text. */
function parseSheet(text: string): Sheet {
  const body: string[] = []
  const facts: Fact[] = []
  for (const line of text.split('\n')) {
    const named = FACT_LINE.exec(line)
    const last = facts.at(-1)
    if (named) facts.push({ name: named[1] ?? '', value: named[2] ?? '' })
    else if (last) last.value = `${last.value}\n${line}`
    else body.push(line)
  }
  return { body: body.join('\n'), facts }
}

/** The later facts over the earlier ones: a name already there keeps its place. */
function overlaid(facts: readonly Fact[], later: readonly Fact[]): Fact[] {
  const merged = new Map(facts.map((fact) => [fact.name, fact.value]))
  for (const fact of later) merged.set(fact.name, fact.value)
  return [...merged].map(([name, value]) => ({ name, value }))
}

/**
 * The keys of the notes that carry an Issue's facts, for the notes filed before they carried their sheet: `issue new`'s
 * first note, a plan row's, and the planning pass's later notes of a row's changed facts.
 */
const FACTS_NOTE_KEY = /^(request:request%3A[^:]*:note|plan:[^:]+:[^:]+:facts(:[0-9a-f]+)?)$/

/** What the current facts are read from: an applied event, with its key where the store has it. */
export interface SheetRecord {
  kind: string
  payload: unknown
  actor: string
  at: Date
  version: number
  key?: string | undefined
}

export interface CurrentSheet {
  sheet: Sheet
  /** the versions of the facts notes the sheet already holds */
  notes: number[]
  /** whether an `amended` event was applied */
  amended: boolean
  /** whether the steward wrote its key: a `steward` fact a filing carries is the filer's and is shown with the rest */
  bySteward: boolean
  /** when a filer last amended it; null when none did (the steward's key alone is no amendment of what was filed) */
  amendedAt: Date | null
}

const Stored = z.object({ text: z.string().optional(), sheet: Sheet.optional() })

/** The facts as the Issue's applied events leave them: each facts note over the last, an amend replacing the whole. */
export function currentSheet(records: readonly SheetRecord[]): CurrentSheet {
  const current: CurrentSheet = { sheet: EMPTY_SHEET, notes: [], amended: false, bySteward: false, amendedAt: null }
  for (const record of records) {
    if (record.kind !== 'noted' && record.kind !== 'amended') continue
    const stored = Stored.safeParse(record.payload).data
    if (record.kind === 'amended') {
      if (!stored?.sheet) continue
      current.sheet = stored.sheet
      current.amended = true
      if (record.actor === 'steward' || record.actor === 'plan-steward') current.bySteward = true
      else current.amendedAt = record.at
      continue
    }
    if (!stored?.sheet && !FACTS_NOTE_KEY.test(record.key ?? '')) continue
    const next = stored?.sheet ?? parseSheet(stored?.text ?? '')
    // The first facts note is the filing; a later one (a changed plan row) names only what changed, under its own head.
    current.sheet =
      current.notes.length === 0 && !current.amended
        ? next
        : { body: current.sheet.body, facts: overlaid(current.sheet.facts, next.facts) }
    // a note that names the steward's key makes its value the filer's again
    if (next.facts.some((fact) => fact.name === STEWARD_KEY)) current.bySteward = false
    current.notes.push(record.version)
  }
  return current
}

/** The current facts of an amended Issue as one text, a facts note recorded since the amend included; empty while nobody amended. */
export function amendedText(records: readonly SheetRecord[]): string {
  const current = currentSheet(records)
  return current.amended ? sheetText(current.sheet) : ''
}

/** One key an amend changed, with its new text in full; null: the key is gone. */
export const ChangedFact = z.object({ name: z.string().min(1), value: z.string().nullable() })
export type ChangedFact = z.infer<typeof ChangedFact>

export function changedFacts(before: Sheet, after: Sheet): ChangedFact[] {
  const old = new Map(before.facts.map((fact) => [fact.name, fact.value]))
  const kept = new Set(after.facts.map((fact) => fact.name))
  return [
    ...after.facts.filter((fact) => old.get(fact.name) !== fact.value),
    ...before.facts.filter((fact) => !kept.has(fact.name)).map((fact) => ({ name: fact.name, value: null })),
  ]
}

/** What a filer changes: the whole facts object or single keys (an empty value removes one), and the free text. */
export interface SheetChange {
  facts?: Fact[] | undefined
  set?: Fact[] | undefined
  body?: string | undefined
}

/** The sheet after a change. A whole new facts object replaces every fact but the steward's key, which is not the filer's. */
export function amendedSheet(before: Sheet, change: SheetChange): Sheet {
  let facts = before.facts
  if (change.facts) facts = [...change.facts, ...before.facts.filter((fact) => fact.name === STEWARD_KEY)]
  for (const set of change.set ?? []) {
    facts = set.value === '' ? facts.filter((fact) => fact.name !== set.name) : overlaid(facts, [set])
  }
  return { body: change.body ?? before.body, facts }
}

/** The sheet as the brief shows it: the filer's facts, and apart from them the key the steward wrote. */
export function sheetParts({ sheet, bySteward }: Pick<CurrentSheet, 'sheet' | 'bySteward'>): {
  filed: string
  steward: string | null
} {
  const apart = (fact: Fact) => bySteward && fact.name === STEWARD_KEY
  return {
    filed: sheetText({ body: sheet.body, facts: sheet.facts.filter((fact) => !apart(fact)) }),
    steward: sheet.facts.find(apart)?.value ?? null,
  }
}
