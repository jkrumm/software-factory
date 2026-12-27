import type { ArtifactChange, ArtifactChanges } from '@software-factory/contract'
import { persisted, useControl } from 'basalt-ui'
import { z } from 'zod'

/** A change as the document paints it. */
export interface ChangeMark {
  n: number
  kind: ArtifactChange['kind']
  quote: string
  path: string
  occurrence: number
  prefix: string
  suffix: string
  picture: number | null
  /** the old words, struck through before the new ones: only in a plain paragraph of Markdown */
  struck: string | null
}

/** Whether the old words of a change stand in the text itself; anywhere else they are a line at the step. */
const struckInText = (change: ArtifactChange, format: string): boolean =>
  format === 'markdown' && change.kind === 'changed' && (change.block === 'paragraph' || change.block === 'heading')

export const changeMarks = (changes: ArtifactChanges, format: string): ChangeMark[] =>
  changes.changes.map((change) => ({
    n: change.n,
    kind: change.kind,
    quote: change.quote,
    path: change.path,
    occurrence: change.occurrence,
    prefix: change.prefix,
    suffix: change.suffix,
    picture: change.picture,
    struck: struckInText(change, format) ? change.was : null,
  }))

/** The line at a step for words that are not struck through in the text; null where there are none to say. */
export function beforeLine(change: ArtifactChange, format: string): string | null {
  if (change.was === null || struckInText(change, format)) return null
  return change.kind === 'removed' ? `Removed: ${change.was}` : `Before: ${change.was}`
}

/** The documents he asked to see plain, each with the revision it held for. */
const plainDocuments = persisted<Record<string, number>>('console-changes-plain', {
  version: 1,
  initial: {},
  schema: z.record(z.string(), z.number()),
})

export function usePlain(id: string, revision: number | undefined): [boolean, (plain: boolean) => void] {
  const [kept] = useControl(plainDocuments)
  return [
    revision !== undefined && kept[id] === revision,
    (plain) => {
      const { [id]: _was, ...rest } = kept
      plainDocuments.set(plain && revision !== undefined ? { ...rest, [id]: revision } : rest)
    },
  ]
}
