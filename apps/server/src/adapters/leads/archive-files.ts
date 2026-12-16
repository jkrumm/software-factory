import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { constants, createZstdCompress, createZstdDecompress } from 'node:zlib'
import { ARCHIVE_SUFFIX, type ArchiveTidy, attemptArchiveDir } from '../../kernel/transcript-archive.ts'

/** zstd level 6: a 305 MB transcript is 58 MB (5.2x) in 7 s; gzip -6 left it at 165 MB. */
const LEVEL = 6

const PARTIAL = '.partial'

/** The directory of an attempt's archive that holds the worktree's untracked files (`adapters/git/worktrees.ts`): not a transcript. */
const UNTRACKED_DIR = 'worktree'

/** A `.partial` untouched this long is a crash's leftover. */
const STALE_PARTIAL_MS = 86_400_000

interface Digest {
  bytes: number
  sha: string
}

async function digestOf(stream: AsyncIterable<Buffer | string>): Promise<Digest> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of stream) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    bytes += buffer.length
    hash.update(buffer)
  }
  return { bytes, sha: hash.digest('hex') }
}

/** What compressing one file saved. */
export interface Compressed {
  from: number
  to: number
}

/**
 * `to` is `from` compressed, and only after reading it back (decompressed) gives the same bytes: the temporary file is
 * written beside it and renamed over, so a crash leaves a `.partial` and never a half file under the real name. Throws when
 * the copy does not verify; `from` is never touched.
 */
export async function compressFile(from: string, to: string): Promise<Compressed> {
  await mkdir(dirname(to), { recursive: true })
  const partial = `${to}${PARTIAL}`
  try {
    await pipeline(
      createReadStream(from),
      createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: LEVEL } }),
      createWriteStream(partial, { mode: 0o600 }),
    )
    const [plain, packed] = await Promise.all([
      digestOf(createReadStream(from)),
      digestOf(createReadStream(partial).pipe(createZstdDecompress())),
    ])
    if (plain.bytes !== packed.bytes || plain.sha !== packed.sha)
      throw new Error(`the archive copy of ${from} does not read back`)
    await rename(partial, to)
  } catch (cause) {
    await rm(partial, { force: true })
    throw cause
  }
  return { from: (await stat(from)).size, to: (await stat(to)).size }
}

/** Every regular file under `dir`, relative to it; links are not followed. */
async function filesUnder(dir: string): Promise<string[]> {
  const files: string[] = []
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) files.push(relative(dir, path))
    }
  }
  await walk(dir)
  return files
}

/** `from` (a directory) compressed file by file into `to`, each as `<name>.zst`. */
export async function compressTree(from: string, to: string): Promise<Compressed> {
  const sum = { from: 0, to: 0 }
  for (const file of await filesUnder(from)) {
    const done = await compressFile(join(from, file), `${join(to, file)}${ARCHIVE_SUFFIX}`)
    sum.from += done.from
    sum.to += done.to
  }
  return sum
}

export const emptyReport = (): ArchiveTidy => ({
  expired: 0,
  trimmed: { attempts: 0, sessionDirs: 0, bytes: 0 },
  converted: { files: 0, from: 0, to: 0 },
  projectsRemoved: 0,
})

const numeric = (name: string): boolean => /^\d+$/.test(name)

const dirsOf = async (path: string): Promise<string[]> =>
  (await readdir(path, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name)

/** The attempt directories of the archive: `[issue number, attempt]`. */
export async function archivedAttempts(archiveDir: string): Promise<[number, number][]> {
  const found: [number, number][] = []
  for (const issue of (await dirsOf(archiveDir)).filter(numeric))
    for (const attempt of (await dirsOf(join(archiveDir, issue))).filter(numeric))
      found.push([Number(issue), Number(attempt)])
  return found
}

/** Deletes an attempt's directory, and the issue's when that was its last. */
async function removeAttempt(archiveDir: string, issue: number, attempt: number): Promise<void> {
  await rm(attemptArchiveDir(archiveDir, issue, attempt), { recursive: true, force: true })
  const left = await readdir(join(archiveDir, String(issue))).catch(() => ['?'])
  if (left.length === 0) await rm(join(archiveDir, String(issue)), { recursive: true, force: true })
}

/** Deletes an attempt's transcripts and keeps the worktree's untracked files, which may be their only copy. */
async function removeTranscripts(archiveDir: string, issue: number, attempt: number): Promise<void> {
  const dir = attemptArchiveDir(archiveDir, issue, attempt)
  const info = await stat(dir)
  const names = await readdir(dir)
  if (!names.includes(UNTRACKED_DIR)) return removeAttempt(archiveDir, issue, attempt)
  for (const name of names) if (name !== UNTRACKED_DIR) await rm(join(dir, name), { recursive: true, force: true })
  await utimes(dir, info.atime, info.mtime)
}

/** Attempts whose archive is older than `days` go. 0 keeps everything. */
export async function expire(options: {
  archiveDir: string
  days: number
  now: Date
  attempts: readonly [number, number][]
}): Promise<{ expired: number; kept: [number, number][] }> {
  if (options.days <= 0) return { expired: 0, kept: [...options.attempts] }
  const cutoff = options.now.getTime() - options.days * 86_400_000
  const kept: [number, number][] = []
  let expired = 0
  for (const [issue, attempt] of options.attempts) {
    const info = await stat(attemptArchiveDir(options.archiveDir, issue, attempt)).catch(() => null)
    if (info && info.mtimeMs < cutoff) {
      await removeAttempt(options.archiveDir, issue, attempt)
      expired++
    } else kept.push([issue, attempt])
  }
  return { expired, kept }
}

/** A session's own directory (subagents, tool results) goes as if this many times older than its transcript: no reader here opens those files. */
const SESSION_DIR_AGE_WEIGHT = 4

/**
 * What an attempt's archive holds on disk (allocated blocks, as `du` counts them): in all, in each session's directory, and
 * in the worktree's untracked files.
 */
async function allocated(dir: string): Promise<{ total: number; sessions: Map<string, number>; untracked: number }> {
  const sessions = new Map<string, number>()
  let total = 0
  let untracked = 0
  for (const file of await filesUnder(dir).catch(() => [])) {
    const bytes = ((await stat(join(dir, file)).catch(() => null))?.blocks ?? 0) * 512
    total += bytes
    if (!file.includes(sep)) continue
    const top = file.slice(0, file.indexOf(sep))
    if (top === UNTRACKED_DIR) untracked += bytes
    else sessions.set(top, (sessions.get(top) ?? 0) + bytes)
  }
  return { total, sessions, untracked }
}

/**
 * The archived transcripts stay within `maxBytes` of disk: the oldest go first, a session's directory counted as older than it is (so
 * an attempt keeps its transcripts after it has lost its subagents' files), then the transcripts. The worktree's untracked
 * files are not counted (no item would free them) and stay until retention. The attempt keeps its time, which is the age. 0 sets no bound.
 */
export async function trimArchive(options: {
  archiveDir: string
  maxBytes: number
  now: Date
  attempts: readonly [number, number][]
}): Promise<{ trimmed: ArchiveTidy['trimmed']; kept: [number, number][] }> {
  const trimmed = { attempts: 0, sessionDirs: 0, bytes: 0 }
  if (options.maxBytes <= 0) return { trimmed, kept: [...options.attempts] }
  const items: { issue: number; attempt: number; session?: string; bytes: number; age: number }[] = []
  let total = 0
  for (const [issue, attempt] of options.attempts) {
    const dir = attemptArchiveDir(options.archiveDir, issue, attempt)
    const info = await stat(dir).catch(() => null)
    if (!info) continue
    const age = options.now.getTime() - info.mtimeMs
    const held = await allocated(dir)
    let rest = held.total - held.untracked
    total += rest
    for (const [session, bytes] of held.sessions) {
      rest -= bytes
      items.push({ issue, attempt, session, bytes, age: age * SESSION_DIR_AGE_WEIGHT })
    }
    // nothing but untracked files is left of an attempt trimmed before
    if (rest > 0) items.push({ issue, attempt, bytes: rest, age })
  }
  const gone = new Set<string>()
  for (const item of items.toSorted((a, b) => b.age - a.age)) {
    if (total <= options.maxBytes) break
    const dir = attemptArchiveDir(options.archiveDir, item.issue, item.attempt)
    if (item.session === undefined) {
      await removeTranscripts(options.archiveDir, item.issue, item.attempt)
      gone.add(`${item.issue}-${item.attempt}`)
      trimmed.attempts++
    } else {
      const info = await stat(dir)
      await rm(join(dir, item.session), { recursive: true, force: true })
      await utimes(dir, info.atime, info.mtime)
      trimmed.sessionDirs++
    }
    total -= item.bytes
    trimmed.bytes += item.bytes
  }
  return { trimmed, kept: options.attempts.filter(([issue, attempt]) => !gone.has(`${issue}-${attempt}`)) }
}

/**
 * The plain files of an attempt's archive (what the archive held before it was compressed) compressed in place: each is
 * removed only once its compressed copy reads back equal. The directory keeps its time, which is the age retention counts.
 */
export async function convertAttempt(
  archiveDir: string,
  issue: number,
  attempt: number,
): Promise<Compressed & { files: number }> {
  const dir = attemptArchiveDir(archiveDir, issue, attempt)
  const info = await stat(dir)
  const sum = { files: 0, from: 0, to: 0 }
  for (const file of await filesUnder(dir)) {
    // the untracked files a finalize kept from the worktree stay as they were, whatever they are called: a person reads them
    if (file.split(sep)[0] === UNTRACKED_DIR) continue
    if (file.endsWith(PARTIAL)) {
      // one an archive is writing right now is not a leftover: only a day-old one is
      const written = await stat(join(dir, file)).catch(() => null)
      if (written && Date.now() - written.mtimeMs > STALE_PARTIAL_MS) await rm(join(dir, file), { force: true })
      continue
    }
    if (file.endsWith(ARCHIVE_SUFFIX)) continue
    const done = await compressFile(join(dir, file), `${join(dir, file)}${ARCHIVE_SUFFIX}`)
    await rm(join(dir, file))
    sum.files++
    sum.from += done.from
    sum.to += done.to
  }
  if (sum.files > 0) await utimes(dir, info.atime, info.mtime)
  return sum
}

/**
 * A factory lead's worktree is `<repo>/.claude/worktrees/factory-<issue>-<attempt>`, or, where the repo's wtp config puts
 * it elsewhere, `<root>/worktrees/<repo>-factory-<issue>-<attempt>`; Claude names its project directory after the path.
 */
const WORKTREE_PROJECT = /-worktrees-(?:.*-)?factory-(\d+)-(\d+)$/

/**
 * Whether everything a session left in a Claude project directory has its archived copy: each top-level transcript, and
 * every file under a session's directory (all of it when its own transcript is there, else its subagents' and tool results'
 * files). What else lies there (memory) is not a transcript.
 * An archive still being written is not full yet, so its project stays.
 */
async function fullyArchived(project: string, attemptDir: string): Promise<boolean> {
  // a project that cannot be read whole is kept: an empty list would read as "nothing left to archive"
  const files = await filesUnder(project)
  const sessions = new Set(
    files.filter((f) => !f.includes(sep) && f.endsWith('.jsonl')).map((f) => f.slice(0, -'.jsonl'.length)),
  )
  for (const file of files) {
    const [top] = file.split(sep)
    const segments = file.split(sep)
    // a session's directory holds its subagents' and tool results' files, whether or not its own transcript is still there
    const owned = file.includes(sep)
      ? sessions.has(top ?? '') || segments.includes('subagents') || segments.includes('tool-results')
      : file.endsWith('.jsonl')
    if (!owned) continue
    if (
      !(await stat(join(attemptDir, `${file}${ARCHIVE_SUFFIX}`)).then(
        (s) => s.isFile(),
        () => false,
      ))
    )
      return false
  }
  return true
}

/**
 * The project directories of finished worktrees: `attempts` is the archive's (the ones that have a copy), and a directory
 * goes only when every transcript in it, subagents' included, has an archived copy. Without `only`, every attempt of `attempts` counts.
 */
export async function removeFinishedProjects(options: {
  projectRoots: readonly string[]
  archiveDir: string
  attempts: readonly [number, number][]
  only?: { issue: number; attempt: number }
}): Promise<number> {
  const archived = new Set(options.attempts.map(([issue, attempt]) => `${issue}-${attempt}`))
  let removed = 0
  for (const root of options.projectRoots) {
    for (const name of await dirsOf(root)) {
      const match = WORKTREE_PROJECT.exec(name)
      if (!match) continue
      const [issue, attempt] = [Number(match[1]), Number(match[2])]
      if (!archived.has(`${issue}-${attempt}`)) continue
      if (options.only && (options.only.issue !== issue || options.only.attempt !== attempt)) continue
      const project = join(root, name)
      // one project that cannot be read does not stop the rest
      const full = await fullyArchived(project, attemptArchiveDir(options.archiveDir, issue, attempt)).catch(
        () => false,
      )
      if (!full) continue
      await rm(project, { recursive: true, force: true })
      removed++
    }
  }
  return removed
}
