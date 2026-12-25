import type { CheckpointStore } from '../domains/checkpoints/ports.ts'
import { type PlacedDocument, planOf } from '../domains/checkpoints/plan-of.ts'
import type { ArtifactId } from '../domains/checkpoints/artifact.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { CheckpointError, CheckpointStores } from './checkpoints.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The documents one pass places. */
const PLACE_LIMIT = 100

async function place(
  checkpoints: CheckpointStore,
  documents: readonly PlacedDocument[],
  { at, productOf }: { at: Date; productOf?: (repo: string) => string },
): Promise<number> {
  if (documents.length === 0) return 0
  const facts = await checkpoints.planFacts(documents)
  for (const document of documents) {
    const placement = planOf(document, facts, productOf ?? ((repo) => repo))
    // at the filing the products are not at hand: the next pass reads it again and marks it
    await checkpoints.placeArtifact(document.id as ArtifactId, placement, at, productOf ? at : null)
  }
  return documents.length
}

/** The rules at a filing, inside its transaction. */
export const placeFiled = async (checkpoints: CheckpointStore, id: ArtifactId, at: Date): Promise<void> => {
  await place(checkpoints, await checkpoints.documents([id]), { at })
}

/** One pass: the documents that changed, or whose plans may have, at most a hundred. */
export async function documentPlansPass(deps: {
  uow: UnitOfWork<CheckpointStores>
  clock: { now(): Date }
  productOf?: (() => Promise<(repo: string) => string>) | undefined
}): Promise<Result<number, CheckpointError | PortError>> {
  if (!deps.productOf) return ok(0)
  const productOf = await deps.productOf()
  return deps.uow.run(async ({ checkpoints }) => {
    const at = deps.clock.now()
    return ok(await place(checkpoints, await checkpoints.documentsToPlace(PLACE_LIMIT), { at, productOf }))
  })
}
