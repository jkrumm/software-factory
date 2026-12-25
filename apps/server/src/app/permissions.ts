import { err, ok } from '../kernel/result.ts'
import type { OwnerActor } from '../kernel/events.ts'
import type { Permission } from '../domains/checkpoints/permission.ts'
import type { CheckpointDeps, CheckpointResult } from './checkpoints.ts'

/** `factory permission list [project]`: every standing word, the taken back ones too, newest first. */
export function listPermissions(deps: CheckpointDeps, project?: string): Promise<CheckpointResult<Permission[]>> {
  return deps.uow.run(async ({ checkpoints }) =>
    ok(await checkpoints.permissions.list(project ? { project } : {})),
  )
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
