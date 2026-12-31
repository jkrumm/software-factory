import { err, ok } from '../kernel/result.ts'
import type { OwnerActor } from '../kernel/events.ts'
import type { Permission } from '../domains/checkpoints/permission.ts'
import type { CheckpointDeps, CheckpointError, CheckpointResult } from './checkpoints.ts'

/** `factory permission list [project]`: every standing word, the taken back ones too, newest first. */
export function listPermissions(deps: CheckpointDeps, project?: string): Promise<CheckpointResult<Permission[]>> {
  return deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.permissions.list(project ? { project } : {})))
}

/** How long after it was taken back a word can be opened again: this is an Undo, not a way to revive an old word. */
const UNDO_MS = 10 * 60_000

/** `factory permission restore <id>`: the Undo of a take-back. A word that stands is answered as it is. */
export function restorePermission(deps: CheckpointDeps, id: string): Promise<CheckpointResult<Permission>> {
  return deps.uow.run<Permission, CheckpointError>(async ({ checkpoints }) => {
    await checkpoints.permissions.restore(id, new Date(deps.clock.now().getTime() - UNDO_MS))
    const word = await checkpoints.permissions.get(id)
    if (!word) return err({ kind: 'not_found' as const, what: 'Standing word', id })
    return word.withdrawnAt
      ? err({ kind: 'invalid' as const, detail: `${id} was taken back too long ago to undo` })
      : ok(word)
  })
}

/** `factory permission withdraw <id>`: the word holds no longer. What was done under it stays; a second call changes nothing. */
export function withdrawPermission(
  deps: CheckpointDeps,
  input: { id: string; by: OwnerActor },
): Promise<CheckpointResult<Permission>> {
  return deps.uow.run(async ({ checkpoints }) => {
    await checkpoints.permissions.withdraw(input.id, deps.clock.now(), input.by)
    const word = await checkpoints.permissions.get(input.id)
    return word ? ok(word) : err({ kind: 'not_found' as const, what: 'Standing word', id: input.id })
  })
}
