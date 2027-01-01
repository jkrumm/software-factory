import { THREAD_FILE_MAX_BYTES, THREAD_FILE_UNNAMED_MS } from '@software-factory/contract'
import { join } from 'node:path'
import type { Pictures } from '../domains/quality/ports.ts'
import type { ThreadStore } from '../domains/threads/thread.ts'
import { PICTURE_TYPES, typeOf } from '../kernel/picture.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The pictures of messages: files on this host under `<data dir>/thread-files`, apart from the backed-up blobs. */
export interface ThreadFileStore {
  files: Pictures
  /** the directory the files lie in, so a take can say where */
  dir: string
}

export type ThreadFileRefusal = { kind: 'text'; detail: string }

const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex')

/** Whole megabytes and tenths, as a refusal says a size. */
const megabytes = (bytes: number): string => `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`

/** The base64 of so many bytes is at most this long, with its padding. */
const BASE64_MAX = Math.ceil(THREAD_FILE_MAX_BYTES / 3) * 4

const tooLarge = (bytes: number): ThreadFileRefusal => ({
  kind: 'text',
  detail: `the picture is ${megabytes(bytes)}: a message takes pictures of at most ${megabytes(THREAD_FILE_MAX_BYTES)}`,
})

const NO_PICTURE: ThreadFileRefusal = { kind: 'text', detail: 'the file is no png, jpeg or webp by its first bytes' }

/** The bytes of one upload, or why they are not read. */
function bytesOf(data: string): Result<Uint8Array, ThreadFileRefusal> {
  if (data.length > BASE64_MAX) return err(tooLarge(Math.floor((data.length * 3) / 4)))
  let bytes: Uint8Array
  try {
    bytes = Uint8Array.fromBase64(data)
  } catch {
    return err({ kind: 'text', detail: 'the picture is not base64' })
  }
  return ok(bytes)
}

/** Keeps bytes that are a picture by the rules above; the same bytes again are the same file, and renew its day. */
export async function keepPictureBytes(
  store: ThreadFileStore,
  bytes: Uint8Array,
): Promise<Result<{ sha: string }, ThreadFileRefusal | PortError>> {
  if (bytes.length > THREAD_FILE_MAX_BYTES) return err(tooLarge(bytes.length))
  const type = typeOf(bytes)
  if (!type) return err(NO_PICTURE)
  const sha = sha256(bytes)
  const put = await store.files.put({ name: `${sha}.${type}`, bytes })
  return put.ok ? ok({ sha }) : put
}

/** Keeps one uploaded picture and answers its sha256. */
export async function keepPicture(
  store: ThreadFileStore,
  data: string,
): Promise<Result<{ sha: string }, ThreadFileRefusal | PortError>> {
  const bytes = bytesOf(data)
  return bytes.ok ? keepPictureBytes(store, bytes.value) : bytes
}

/** The name a picture is stored under; null: none is kept by that sha256. */
export async function pictureName({ files }: ThreadFileStore, sha: string): Promise<string | null> {
  for (const type of PICTURE_TYPES) if (await files.has(`${sha}.${type}`)) return `${sha}.${type}`
  return null
}

/** Where each picture lies; one that is gone is left out. */
export async function picturePaths(store: ThreadFileStore, shas: readonly string[]): Promise<string[]> {
  const names = await Promise.all(shas.map((sha) => pictureName(store, sha)))
  return names.flatMap((name) => (name ? [join(store.dir, name)] : []))
}

/** A chat that ended is often reopened within a day or two: its build output stays that long. */
const ENDED_KEEPS_BUILDS_MS = 2 * 86_400_000

/** Removes the build and install output from the folders of long-ended chats, and answers how many directories. */
export async function clearEndedThreadBuilds(
  deps: {
    uow: UnitOfWork<{ threads: Pick<ThreadStore, 'endedBefore'> }>
    /** removes what can be made again from one chat's folder */
    clear: (thread: number) => Promise<Result<number, string>>
  },
  now: Date,
): Promise<Result<number>> {
  const before = new Date(now.getTime() - ENDED_KEEPS_BUILDS_MS)
  const ended = await deps.uow.run(async ({ threads }) => ok(await threads.endedBefore(before)))
  if (!ended.ok) return err(portError('gone', 'the ended chats could not be read from the database'))
  let removed = 0
  const failed: string[] = []
  // one folder that will not clear does not keep the others
  for (const thread of ended.value) {
    const cleared = await deps.clear(thread)
    if (cleared.ok) removed += cleared.value
    else failed.push(cleared.error)
  }
  return failed.length > 0 ? err(portError('unreadable', failed.join('; ').slice(0, 500))) : ok(removed)
}

/** Deletes each picture older than a day that no message names, and answers how many. */
export async function sweepThreadFiles(
  deps: { uow: UnitOfWork<{ threads: Pick<ThreadStore, 'namedFiles'> }> } & Pick<ThreadFileStore, 'files'>,
  now: Date,
): Promise<Result<number>> {
  const named = await deps.uow.run(async ({ threads }) => ok(await threads.namedFiles()))
  if (!named.ok) return err(portError('gone', 'the pictures messages name could not be read from the database'))
  const keep = new Set(named.value.flatMap((sha) => PICTURE_TYPES.map((type) => `${sha}.${type}`)))
  return deps.files.sweep({ keep, olderThan: new Date(now.getTime() - THREAD_FILE_UNNAMED_MS) })
}
