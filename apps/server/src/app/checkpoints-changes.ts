import { srcHash } from '@software-factory/contract'
import { compare, type Comparison, SENTENCE_LIMIT } from '../domains/checkpoints/changes.ts'
import type { ArtifactId } from '../domains/checkpoints/artifact.ts'
import { changesFrom } from '../domains/checkpoints/seen.ts'
import { err, ok } from '../kernel/result.ts'
import { readableBlocks } from '../kernel/readable-text.ts'
import { picturesOf } from './picture-copies.ts'
import type { CheckpointDeps, CheckpointResult } from './checkpoints.ts'

/** Comparisons kept in memory: a revision never changes, so an answer for two numbers holds. */
const KEPT = 200
const kept = new Map<string, Comparison>()

export interface ArtifactComparison extends Comparison {
  artifact: ArtifactId
  from: number | null
  to: number
}

const NOTHING: Comparison = { share: 0, rewritten: false, changes: [], headings: { added: [], removed: [] } }

/** A picture's link without its query: a signed link is another one every time. */
const unsigned = (src: string): string => (src.startsWith('data:') ? src : src.replace(/[?#].*$/, ''))

/**
 * What is new in revision `to` (the newest one, without it) since revision `from`; without `from`, since the one the owner
 * had open before this visit. `byOpening` false takes that never: then only a stated `from` compares.
 */
export async function artifactChanges(
  deps: CheckpointDeps,
  input: { artifactId: ArtifactId; from: number | null; to: number | null; byOpening: boolean },
): Promise<CheckpointResult<ArtifactComparison>> {
  const rows = await deps.uow.run(async ({ checkpoints }) => {
    const artifact = await checkpoints.artifact(input.artifactId)
    if (!artifact) return err({ kind: 'not_found' as const, what: 'artifact', id: input.artifactId })
    return ok({
      artifact,
      revisions: await checkpoints.revisions(artifact.id),
      mark: input.byOpening ? await checkpoints.openedMark(artifact.id) : null,
    })
  })
  if (!rows.ok) return rows
  const { artifact, revisions, mark } = rows.value
  const to = input.to ?? revisions.at(-1)?.n ?? 0
  const from = input.from ?? changesFrom(mark, to, deps.clock.now())
  const newer = revisions.find((revision) => revision.n === to)
  const older = from === null ? null : revisions.find((revision) => revision.n === from)
  if (!newer || older === undefined) {
    return err({ kind: 'invalid', detail: `${artifact.id} has no revision ${newer ? from : to}` })
  }
  const answer = (comparison: Comparison) => ok({ ...comparison, artifact: artifact.id, from, to })
  // a view's page is drawn from reads of today: its spec is no text he reads
  if (older === null || older.n === newer.n || artifact.format === 'view') return answer(NOTHING)

  const key = `${artifact.id}:${older.n}:${newer.n}`
  const known = kept.get(key)
  if (known) {
    // read again, so kept longest
    kept.delete(key)
    kept.set(key, known)
    return answer(known)
  }
  const before = await deps.blobs.get(older.blob)
  if (!before.ok) return before
  const after = await deps.blobs.get(newer.blob)
  if (!after.ok) return after
  // the factory's own copy says which picture a link shows: the same copy is the same picture
  const copies = new Map(
    [...(await picturesOf(deps.copies, before.value)), ...(await picturesOf(deps.copies, after.value))].flatMap(
      ({ hash, path }) => (path ? [[hash, path] as const] : []),
    ),
  )
  const comparison = compare(
    readableBlocks(before.value, artifact.format),
    readableBlocks(after.value, artifact.format),
    {
      identity: (src) => copies.get(srcHash(src)) ?? unsigned(src),
      bySentence: Math.max(before.value.length, after.value.length) <= SENTENCE_LIMIT,
    },
  )
  kept.set(key, comparison)
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string)
  return answer(comparison)
}
