import { type PictureType, pictureTypeOfName } from '../domains/quality/pictures.ts'
import type { Pictures } from '../domains/quality/ports.ts'
import type { QualityView } from '../domains/quality/store.ts'
import type { IssueId } from '../kernel/ids.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { IssueWriteError } from './issues.ts'
import type { QualityUnit } from './quality-ship.ts'
import { replay } from '../domains/work/machine.ts'

/** What the ship gate and the watch recorded for an Issue, newest last. */
export function showQuality(
  deps: { uow: QualityUnit },
  issueId: IssueId,
): Promise<Result<QualityView, IssueWriteError | PortError>> {
  return deps.uow.run(async ({ work, quality }) => {
    if (!(await work.history(issueId))) return err<IssueWriteError>({ kind: 'unknown_issue', issueId })
    return ok(await quality.view(issueId))
  })
}

/** The picture of the Issue's newest ship that carries one, with the Issue's repo; null when there is none, or its file is gone. */
export async function shipPicture(
  deps: { uow: QualityUnit; pictures: Pictures },
  issueId: IssueId,
): Promise<
  Result<{ repo: string; picture: { type: PictureType; bytes: Uint8Array } | null }, IssueWriteError | PortError>
> {
  const found = await deps.uow.run(async ({ work, quality }) => {
    const history = await work.history(issueId)
    if (!history) return err<IssueWriteError>({ kind: 'unknown_issue', issueId })
    return ok({ repo: replay(issueId, history).repo, name: await quality.shippedPicture(issueId) })
  })
  if (!found.ok) return found
  const { repo, name } = found.value
  const type = name ? pictureTypeOfName(name) : null
  if (!name || !type) return ok({ repo, picture: null })
  const bytes = await deps.pictures.get(name)
  if (!bytes.ok) return bytes.error.kind === 'gone' ? ok({ repo, picture: null }) : bytes
  return ok({ repo, picture: { type, bytes: bytes.value } })
}

/** How long a shipped picture is kept, and how young a file nothing names yet may be and stay. */
const KEEP_NAMED_MS = 90 * 86_400_000
const KEEP_UNNAMED_MS = 86_400_000

/** Deletes each picture older than a day that no ship of the last 90 days names, and answers how many. */
export async function sweepShipPictures(
  deps: { uow: QualityUnit; pictures: Pictures },
  now: Date,
): Promise<Result<number>> {
  const named = await deps.uow.run(async ({ quality }) =>
    ok(await quality.picturesNamedSince(new Date(now.getTime() - KEEP_NAMED_MS))),
  )
  if (!named.ok) return err(portError('gone', 'the shipped pictures could not be read from the database'))
  return deps.pictures.sweep({ keep: new Set(named.value), olderThan: new Date(now.getTime() - KEEP_UNNAMED_MS) })
}
