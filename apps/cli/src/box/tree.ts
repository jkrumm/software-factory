import type { BigIntStats } from 'node:fs'
import { chmod, lstat, mkdir, readdir, readlink, rm, rmdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { BoxCall, BoxFile, BoxMode } from '@software-factory/contract'

/**
 * The files of a box's worktree: what they are now (`readTree`), what differs between two readings (`changesOf`), and a
 * change from outside written over them (`writeChanges`). A file's content is known by its git blob name, computed here and
 * kept as long as its stat stays the same. git itself answers which paths are ignored and names the whole tree.
 */

interface Entry {
  mode: BoxMode
  sha: string
  stamp: string
  /** its last change was well before its content was read, so the same stamp later means the same content */
  settled: boolean
}
export type Tree = ReadonlyMap<string, Entry>

/** Never looked into: installed or git's own, and too many files. */
const SKIPPED = new Set(['.git', 'node_modules'])
/** A file changed this shortly before it was read may change again under the same stamp (coarse clocks of mounts). */
const SETTLE_MS = 2_000
const READERS = 16

const missing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')

async function blobOf(path: string, stat: BigIntStats): Promise<string> {
  const hash = new Bun.CryptoHasher('sha1')
  if (stat.isSymbolicLink()) {
    const target = Buffer.from(await readlink(path))
    return hash.update(`blob ${target.length}\0`).update(target).digest('hex')
  }
  hash.update(`blob ${stat.size}\0`)
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk)
  return hash.digest('hex')
}

/**
 * Every file and link below `root`, by its path; `known` is an earlier reading whose unchanged files are not read again.
 * What cannot be read throws: a file left out would look removed.
 */
export async function readTree(root: string, known: Tree = new Map()): Promise<Tree> {
  const tree = new Map<string, Entry>()
  const paths: string[] = []
  const list = async (dir: string): Promise<void> => {
    const entries = await readdir(join(root, dir), { withFileTypes: true })
    await Promise.all(
      entries.map(async (entry) => {
        if (SKIPPED.has(entry.name)) return
        const path = dir === '' ? entry.name : `${dir}/${entry.name}`
        if (entry.isDirectory()) await list(path)
        else if (entry.isFile() || entry.isSymbolicLink()) paths.push(path)
      }),
    )
  }
  await list('')
  const read = async (path: string): Promise<void> => {
    const at = join(root, path)
    const now = Date.now()
    const stat = await lstat(at, { bigint: true })
    const mode: BoxMode = stat.isSymbolicLink() ? '120000' : stat.mode & 0o100n ? '100755' : '100644'
    const stamp = `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
    const was = known.get(path)
    const same = was !== undefined && was.settled && was.stamp === stamp
    const settled = Number(stat.ctimeMs) < now - SETTLE_MS
    tree.set(path, { mode, sha: same ? was.sha : await blobOf(at, stat), stamp, settled })
  }
  const waiting = paths.values()
  await Promise.all(
    Array.from({ length: READERS }, async () => {
      for (const path of waiting) await read(path)
    }),
  )
  return tree
}

type Change = Omit<BoxFile, 'ignored'>

/** What differs between two readings, by content and mode: a file only touched is not in it. */
export function changesOf(before: Tree, after: Tree): Change[] {
  const changes: Change[] = []
  for (const [path, now] of after) {
    const was = before.get(path)
    if (was === undefined) changes.push({ path, change: 'new', before: null })
    else if (was.sha !== now.sha || was.mode !== now.mode)
      changes.push({ path, change: 'changed', before: { mode: was.mode, sha: was.sha } })
  }
  for (const [path, was] of before)
    if (!after.has(path)) changes.push({ path, change: 'removed', before: { mode: was.mode, sha: was.sha } })
  return changes.sort((a, b) => (a.path < b.path ? -1 : 1))
}

async function git(root: string, args: readonly string[], stdin = ''): Promise<{ code: number; stdout: string }> {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env
  const proc = Bun.spawn(['git', '-C', root, ...args], {
    env,
    stdin: Buffer.from(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  // 1 is `check-ignore` finding nothing
  if (code !== 0 && !(args[0] === 'check-ignore' && code === 1))
    throw new Error(`git ${args[0]} failed in the box (${code}): ${stderr.trim()}`)
  return { code, stdout }
}

/** The changes with git's word on each; a file the index holds is never ignored, whatever `.gitignore` says. */
export async function withIgnored(root: string, changes: readonly Change[]): Promise<BoxFile[]> {
  if (changes.length === 0) return []
  const { stdout } = await git(root, ['check-ignore', '-z', '--stdin'], changes.map(({ path }) => `${path}\0`).join(''))
  const ignored = new Set(stdout.split('\0'))
  return changes.map((change) => ({ ...change, ignored: ignored.has(change.path) }))
}

/**
 * The tree a worktree is at when an agent starts: its index's, or null when a file differs from it or is not in it (bar
 * ignored ones and installs). An earlier agent's run may have left it so, and nobody would name those files again.
 */
export async function startTree(root: string): Promise<string | null> {
  const list = ['ls-files', '-z', '--modified', '--others', '--exclude-standard', '--exclude=node_modules']
  return (await git(root, list)).stdout === '' ? indexTree(root) : null
}

/** The tree the worktree's index holds. */
async function indexTree(root: string): Promise<string> {
  return (await git(root, ['write-tree'])).stdout.trim()
}

/** Removes what is at `path` and the directories that leaves empty; a path below a link or a file names nothing here. */
async function removePath(root: string, path: string): Promise<void> {
  const parts = path.split('/')
  for (let depth = 1; depth < parts.length; depth++)
    try {
      if (!(await lstat(join(root, ...parts.slice(0, depth)))).isDirectory()) return
    } catch (error) {
      if (missing(error)) return
      throw error
    }
  await rm(join(root, path), { force: true, recursive: true })
  for (let dir = dirname(path); dir !== '.'; dir = dirname(dir))
    try {
      await rmdir(join(root, dir))
    } catch {
      return
    }
}

/** The directories above `path`, each a real one: a link or a file in the way is removed, so no write leaves the worktree. */
async function makeParents(root: string, path: string): Promise<void> {
  const parts = path.split('/')
  for (let depth = 1; depth < parts.length; depth++) {
    const dir = join(root, ...parts.slice(0, depth))
    const stat = await lstat(dir).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
    if (stat?.isDirectory()) continue
    if (stat !== null) await rm(dir)
    await mkdir(dir)
  }
}

type Apply = Pick<Extract<BoxCall, { call: 'apply' }>, 'files' | 'deleted'>

/**
 * Writes a change over the worktree and into its index, and answers the tree the index then holds: the caller compares it
 * with the one it meant. `bytes` are the contents of `files`, one after the other.
 */
export async function writeChanges(root: string, change: Apply, bytes: Uint8Array): Promise<string> {
  for (const path of change.deleted) await removePath(root, path)
  let at = 0
  for (const { path, mode, size } of change.files) {
    const content = bytes.subarray(at, at + size)
    at += size
    const to = join(root, path)
    await makeParents(root, path)
    await rm(to, { force: true, recursive: true })
    if (mode === '120000') await symlink(Buffer.from(content).toString(), to)
    else {
      await writeFile(to, content, { flag: 'wx' })
      await chmod(to, mode === '100755' ? 0o755 : 0o644)
    }
  }
  // removals by name alone: a directory may stand there now
  const index = async (paths: readonly string[], flags: readonly string[]): Promise<void> => {
    if (paths.length > 0)
      await git(root, ['update-index', ...flags, '-z', '--stdin'], paths.map((path) => `${path}\0`).join(''))
  }
  await index(change.deleted, ['--force-remove'])
  await index(
    change.files.map(({ path }) => path),
    ['--add', '--replace'],
  )
  return indexTree(root)
}
