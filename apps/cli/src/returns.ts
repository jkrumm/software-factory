import { chmodSync, copyFileSync, lstatSync, readdirSync, readlinkSync, realpathSync, symlinkSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, posix } from 'node:path'
import { collect } from './collect.ts'

/**
 * The way back of a step run off the mini: the files its `returns` names (project.yaml) are copied from the slot's copy on
 * the host into the worktree. Everything is fetched into a directory of its own first, so a host that goes away mid-copy
 * leaves the worktree as it was. A path the worktree changed since the snapshot is never overwritten or deleted.
 */

/** A return larger than this fails the step. */
const MAX_RETURN_KIB = 500 * 1024

const RSYNC_TIMEOUT_MS = 10 * 60_000
const LIST_TIMEOUT_MS = 60_000

/** `.git` in any case, as a shell and rsync pattern. */
const GIT_DIRS = '.[gG][iI][tT]'

/** A file or symlink as git stores it: its mode and the hash of its content. */
interface Entry {
  mode: string
  sha: string
}

const statOf = (path: string) => {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

/** Whether a link at `path` (repo-relative) points out of the returned directory `top`. */
const leaves = (path: string, target: string, top: string): boolean => {
  const to = posix.join(posix.dirname(path), target)
  return isAbsolute(target) || (top === '' ? to === '..' || to.startsWith('../') : !to.startsWith(`${top}/`))
}

/** Git's own files and installed packages are never returned, so their absence on the way back says nothing. */
const neverReturned = (path: string): boolean =>
  path.split('/').some((part) => part.toLowerCase() === '.git' || part === 'node_modules')

/** The files and links under the fetched `path`, repo-relative. */
function filesUnder(staging: string, path: string): string[] {
  const stat = statOf(join(staging, path))
  if (stat === null) return []
  if (!stat.isDirectory()) return [path]
  return readdirSync(join(staging, path))
    .filter((name) => !neverReturned(name))
    .flatMap((name) => filesUnder(staging, `${path}/${name}`))
}

export type Returned =
  /** `kept`: the paths left as the worktree has them, because it changed them since the snapshot */
  | { kept: string[] }
  /** the host did not give the files: nothing was copied */
  | { lost: string }
  /** more than the limit: nothing was copied */
  | { refused: string }

export async function returnFiles(input: {
  /** the ssh command and its options */
  ssh: readonly string[]
  /** the ssh command as rsync's `-e` takes it */
  remoteShell: string
  target: string
  /** the slot's copy on the host, relative to the remote user's home */
  dir: string
  root: string
  /** the snapshot's tree: what the worktree held when the step left */
  tree: string
  returns: readonly string[]
  /** only a green run deletes */
  green: boolean
  env: Readonly<Record<string, string | undefined>>
}): Promise<Returned> {
  // the paths are the contract's `isReturnPath`: no quote, space or glob, so they go into a shell line between quotes
  const words = input.returns.map((path) => `'${path}'`).join(' ')
  const list = `cd "$HOME"/'${input.dir}' || exit 1; for p in ${words}; do if [ -e "$p" ] || [ -L "$p" ]; then n=$(find "$p" \\( -name node_modules -o -name "${GIT_DIRS}" \\) -prune -o -type f -exec du -k {} + | awk "{ s += \\$1 } END { print s + 0 }"); printf "%s\\t%s\\n" "$n" "$p"; fi; done; echo end`
  const listed = await collect([...input.ssh, input.target, `sh -c '${list.replaceAll("'", `'\\''`)}'`], {
    timeoutMs: LIST_TIMEOUT_MS,
  })
  const lines = listed.stdout.trim().split('\n')
  if (listed.code !== 0 || lines.pop() !== 'end') return { lost: 'the files the step returns could not be listed' }
  const sizes = lines.map((line) => line.split('\t'))
  const total = sizes.reduce((sum, [kib]) => sum + Number(kib), 0)
  if (total > MAX_RETURN_KIB)
    return {
      refused: `the step returns ${Math.ceil(total / 1024)} MiB (${sizes.map(([kib, path]) => `${path} ${Math.ceil(Number(kib) / 1024)} MiB`).join(', ')}), over the limit of ${MAX_RETURN_KIB / 1024} MiB; nothing was copied`,
    }
  const staging = await mkdtemp(join(tmpdir(), 'factory-returns-'))
  try {
    for (const [, path = ''] of sizes) {
      await mkdir(join(staging, dirname(path)), { recursive: true })
      const copied = await collect(
        [
          'rsync',
          '-a',
          '--safe-links',
          '--exclude=node_modules',
          `--exclude=${GIT_DIRS}`,
          '-e',
          input.remoteShell,
          `${input.target}:${input.dir}/${path}`,
          `${join(staging, dirname(path))}/`,
        ],
        { timeoutMs: RSYNC_TIMEOUT_MS },
      )
      if (copied.code !== 0) return { lost: `rsync of ${path} failed (exit ${copied.code})` }
    }
    return await applyReturns({ ...input, staging })
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** How the worktree is compared with the snapshot's tree and written: only where it still holds what the step started from. */
function worktreeWriter(input: {
  root: string
  env: Readonly<Record<string, string | undefined>>
  base: ReadonlyMap<string, Entry>
}) {
  const { root, base } = input
  const git = (args: string[], stdin?: string) =>
    collect(['git', '-C', root, ...args], {
      timeoutMs: 120_000,
      env: input.env,
      ...(stdin === undefined ? {} : { stdin }),
    })
  const realRoot = realpathSync(root)
  /** Whether writing at `path` stays in the worktree: a link among its parents could lead out. */
  const inside = (path: string): boolean => {
    let parent = dirname(join(root, path))
    while (statOf(parent) === null) parent = dirname(parent)
    try {
      const real = realpathSync(parent)
      return real === realRoot || real.startsWith(`${realRoot}/`)
    } catch {
      return false
    }
  }
  const unchanged = async (path: string): Promise<boolean> => {
    const was = base.get(path)
    const stat = statOf(join(root, path))
    if (stat === null) return was === undefined
    if (was === undefined) return false
    if (stat.isSymbolicLink()) {
      if (was.mode !== '120000') return false
      return (await git(['hash-object', '--stdin'], readlinkSync(join(root, path)))).stdout.trim() === was.sha
    }
    if (!stat.isFile() || was.mode !== (stat.mode & 0o100 ? '100755' : '100644')) return false
    return (await git(['hash-object', '--', path])).stdout.trim() === was.sha
  }
  const same = async (from: string, to: string): Promise<boolean> => {
    const [a, b] = [statOf(from), statOf(to)]
    if (a === null || b === null) return false
    if (a.isSymbolicLink() || b.isSymbolicLink())
      return a.isSymbolicLink() && b.isSymbolicLink() && readlinkSync(from) === readlinkSync(to)
    if (!a.isFile() || !b.isFile() || (a.mode & 0o100) !== (b.mode & 0o100)) return false
    return (await readFile(from)).equals(await readFile(to))
  }
  return {
    git,
    /** Removes `path` and the directories below `top` that leaves empty (`top` '': up to the root). False: kept. */
    async remove(path: string, top: string): Promise<boolean> {
      if (!inside(path) || !(await unchanged(path))) return false
      await rm(join(root, path), { force: true })
      const emptied = (parent: string): boolean =>
        parent !== '.' && (top === '' || parent === top || parent.startsWith(`${top}/`))
      for (let parent = posix.dirname(path); emptied(parent);)
        try {
          await rmdir(join(root, parent))
          parent = posix.dirname(parent)
        } catch {
          break
        }
      return true
    },
    /** Writes the file or link fetched at `from` to `path`. 'same': the worktree holds it already. */
    async put(from: string, path: string): Promise<'written' | 'same' | 'kept'> {
      const to = join(root, path)
      // a link among the parents is judged first: a file behind it is not the worktree's
      if (inside(path) && (await same(from, to))) return 'same'
      if (!inside(path) || !(await unchanged(path))) return 'kept'
      try {
        await mkdir(dirname(to), { recursive: true })
        await rm(to, { force: true })
        if (statOf(from)?.isSymbolicLink()) symlinkSync(readlinkSync(from), to)
        else {
          copyFileSync(from, to)
          chmodSync(to, (statOf(from)?.mode ?? 0o644) & 0o777)
        }
      } catch {
        return 'kept'
      }
      return 'written'
    },
  }
}

/** The files of the snapshot's tree at or below `paths` (none: all of it). Null: git cannot say. */
async function baseOf(input: {
  root: string
  tree: string
  paths: readonly string[]
  env: Readonly<Record<string, string | undefined>>
}): Promise<Map<string, Entry> | null> {
  const listed = await collect(
    ['git', '-C', input.root, 'ls-tree', '-r', '-z', '--full-tree', input.tree, '--', ...input.paths],
    { timeoutMs: 120_000, env: input.env },
  )
  if (listed.code !== 0) return null
  const base = new Map<string, Entry>()
  for (const record of listed.stdout.split('\0')) {
    const [meta = '', path] = record.split('\t')
    const [mode, , sha] = meta.split(' ')
    if (path !== undefined && mode && sha && !neverReturned(path)) base.set(path, { mode, sha })
  }
  return base
}

export type Changed =
  /** `copied`: written or removed in the worktree; `kept`: the worktree's own version stays */
  { copied: string[]; kept: string[] } | { lost: string } | { refused: string }

/**
 * The files the command changed in a warm box, git-ignored ones aside, into the worktree: each only where the worktree
 * still holds what the box started from. Removed files are removed only after a green run.
 */
export async function returnChanged(input: {
  ssh: readonly string[]
  remoteShell: string
  target: string
  dir: string
  root: string
  tree: string
  /** new or changed files, repo-relative */
  written: readonly string[]
  removed: readonly string[]
  green: boolean
  env: Readonly<Record<string, string | undefined>>
}): Promise<Changed> {
  const base = await baseOf({ root: input.root, tree: input.tree, paths: [], env: input.env })
  if (base === null) return { lost: 'the snapshot could not be read' }
  const writer = worktreeWriter({ root: input.root, env: input.env, base })
  const staging = await mkdtemp(join(tmpdir(), 'factory-changed-'))
  try {
    if (input.written.length > 0) {
      const sized = await collect(
        [...input.ssh, input.target, `cd "$HOME"/'${input.dir}' && xargs -0 du -k -- && echo end`],
        { stdin: input.written.map((path) => `${path}\0`).join(''), timeoutMs: LIST_TIMEOUT_MS },
      )
      const lines = sized.stdout.trim().split('\n')
      if (sized.code !== 0 || lines.pop() !== 'end') return { lost: 'the files the step changed could not be listed' }
      const total = lines.reduce((sum, line) => sum + Number(line.split('\t')[0]), 0)
      if (total > MAX_RETURN_KIB)
        return {
          refused: `the step changed ${Math.ceil(total / 1024)} MiB in ${input.written.length} files, over the limit of ${MAX_RETURN_KIB / 1024} MiB; nothing was copied`,
        }
      const copied = await collect(
        [
          'rsync',
          '-a',
          '--safe-links',
          '--files-from=-',
          '-e',
          input.remoteShell,
          `${input.target}:${input.dir}/`,
          `${staging}/`,
        ],
        { stdin: input.written.map((path) => `${path}\n`).join(''), timeoutMs: RSYNC_TIMEOUT_MS },
      )
      if (copied.code !== 0) return { lost: `rsync of the changed files failed (exit ${copied.code})` }
    }
    const done: { copied: string[]; kept: string[] } = { copied: [], kept: [] }
    // removals first: a file may stand where a directory was
    for (const path of input.green ? input.removed : []) {
      if (statOf(join(input.root, path)) === null) continue
      ;((await writer.remove(path, '')) ? done.copied : done.kept).push(path)
    }
    for (const path of input.written) {
      const from = join(staging, path)
      const stat = statOf(from)
      // a link that leaves the tree is not fetched (`--safe-links`) and not followed
      if (stat === null || (stat.isSymbolicLink() && leaves(path, readlinkSync(from), ''))) {
        done.kept.push(path)
        continue
      }
      const put = await writer.put(from, path)
      if (put === 'written') done.copied.push(path)
      else if (put === 'kept') done.kept.push(path)
    }
    return done
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** The fetched files into the worktree: deletions first (a green run, inside a returned directory), then what is new or changed. */
export async function applyReturns(input: {
  staging: string
  root: string
  tree: string
  returns: readonly string[]
  green: boolean
  env: Readonly<Record<string, string | undefined>>
}): Promise<{ kept: string[] } | { lost: string }> {
  const { root, staging } = input
  const base = await baseOf({ root, tree: input.tree, paths: input.returns, env: input.env })
  if (base === null) return { lost: 'the snapshot could not be read' }
  const writer = worktreeWriter({ root, env: input.env, base })
  const kept: string[] = []
  const got = new Map<string, string>()
  for (const top of input.returns) {
    // a returned path the step turned into a link out of itself says nothing of the files under it
    const stat = statOf(join(staging, top))
    if (stat?.isSymbolicLink()) {
      kept.push(top)
      continue
    }
    for (const path of filesUnder(staging, top)) {
      const from = join(staging, path)
      if (statOf(from)?.isSymbolicLink() && leaves(path, readlinkSync(from), top)) continue
      got.set(path, top)
    }
  }
  if (input.green) {
    for (const [path, was] of base) {
      const top = input.returns.find((dir) => path.startsWith(`${dir}/`))
      if (top === undefined || got.has(path) || kept.includes(top)) continue
      const at = join(root, path)
      if (statOf(at) === null) continue
      // a link that leaves the directory is never fetched, so its absence says nothing
      if (was.mode === '120000' && leaves(path, (await writer.git(['cat-file', 'blob', was.sha])).stdout, top)) continue
      if (!(await writer.remove(path, top))) kept.push(path)
    }
  }
  for (const path of got.keys()) if ((await writer.put(join(staging, path), path)) === 'kept') kept.push(path)
  return { kept }
}
