import type { PlanRow } from '@software-factory/contract/plan'
import { type Fact, factsOf, type Sheet, sheetText } from './sheet.ts'

/**
 * A row's `after` ref with its project's own yaml name read as its storage name: `x:b` in a project stored as
 * `x~<hash>` is `x~<hash>:b`, so a row has one ref whichever way it is named. Any other ref is unchanged.
 */
export const storedRef = (project: string, yamlName: string, ref: string): string =>
  ref.startsWith(`${yamlName}:`) ? `${project}${ref.slice(yamlName.length)}` : ref

/** What an Issue was filed with: its title at filing and the facts notes the factory has put on it, oldest first. */
export interface FiledText {
  title: string
  notes: readonly string[]
}

/**
 * Whether a row's key was first used by another row: its title and its facts both differ from what the Issue of that key
 * was filed with. One of the two alone is an edit of the same row. An adopted row names its Issue itself.
 */
export function reusesKey(row: RowText, filed: FiledText): boolean {
  if (row.issue !== undefined || (row.title ?? row.key) === filed.title) return false
  return changedFactsSheet(row, factsNotesOf(row.key, filed.notes)) !== null
}

/** The parts of a row its Issue was filed from; a read model parses no more of a stored row than these. */
type RowText = Pick<PlanRow, 'key' | 'title' | 'facts' | 'issue'>

const rowFacts = (row: RowText): Fact[] => factsOf(row.facts ?? {})

/** The first line of the note that carries a row's facts at filing; `factsChangeHead` is that of a later one. */
export const factsHead = (row: string): string => `Plan row ${row}.`
export const factsChangeHead = (row: string): string => `Plan row ${row} changed.`

/** The Issue's facts as its first note keeps them: the row's head, then `why: …` lines (`sheetText`). */
export const rowSheet = (row: PlanRow): Sheet => ({ body: factsHead(row.key), facts: rowFacts(row) })
export const factsNote = (row: PlanRow): string => sheetText(rowSheet(row))

/** Of an Issue's factory notes, those that carry the facts of row `row`. */
export function factsNotesOf(row: string, notes: readonly string[]): string[] {
  const heads = new Set([factsHead(row), factsChangeHead(row)])
  return notes.filter((text) => heads.has(text.split('\n', 1)[0] ?? ''))
}

/**
 * The note that tells a lead which facts of its row changed since the notes it already holds (`sent`: the texts of the
 * row's facts notes, oldest first), or null when none did. A fact counts as changed when the latest note that named it
 * does not carry its current line, so a value changed back is sent again; a fact the row dropped is not mentioned.
 */
export function changedFactsSheet(row: RowText, sent: readonly string[]): Sheet | null {
  const changed = rowFacts(row).filter(({ name, value }) => {
    const last = sent.findLast((text) => text.includes(`\n${name}: `))
    return last === undefined || !`${last}\n`.includes(`\n${name}: ${value}\n`)
  })
  return changed.length === 0 ? null : { body: factsChangeHead(row.key), facts: changed }
}
