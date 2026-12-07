import { createHash } from 'node:crypto'
import { readdir, readFile as readHostFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, sep } from 'node:path'
import { firstLine, parseYamlText } from '@software-factory/contract/plan'
import { PLAN_LIMITS } from '@software-factory/contract'
import { PLAN_FOLDER, type PlanFolderFile, type PlanFolderRead } from '../../domains/planning/folder.ts'
import { MAX_PLAN_BYTES } from '../../domains/planning/plan.ts'
import type { ProjectSource, RepoRef } from '../../domains/planning/ports.ts'
import { isProjectDirName, MAX_PROJECT_BYTES } from '@software-factory/contract/project'
import type { BranchProjectFiles, FileRead, RepoRead } from '../../domains/planning/sync.ts'
import { PassStopped, passStop } from '../../kernel/pass-stop.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { CannotExecute, EXIT_STOPPED, GitTimeout, gitIn } from '../process.ts'

export interface GitProjectsOptions {
  /** directories whose direct children are repos */
  roots: readonly string[]
  /** single repos outside the roots (`FACTORY_REPO_ALLOW`): each is a repo itself, not a directory of repos */
  allow?: readonly string[]
  /** the directory of host-local project files, `<directory>/<repo-name>.yaml`; null or unset: none is read */
  projectsDir?: string | null
  /** the commit the running server was built from; unset, or no commit of the repo read: nothing is ahead of it */
  release?: string
  timeoutMs: number
}

const PROJECT_FILE = { path: 'project.yaml', max: MAX_PROJECT_BYTES }
const PLAN_FILE = { path: 'docs/plan.yaml', max: MAX_PLAN_BYTES }

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

export { parseYamlText }

/** The text of one blob a sync stored (a plan's `plan.md`), as the repo holds it. */
export const gitBlobText =
  (options: { timeoutMs: number }) =>
  async (repo: string, blob: string): Promise<Result<string, PortError>> => {
    try {
      const done = await gitIn(repo, ['cat-file', 'blob', blob], {
        timeoutMs: options.timeoutMs,
        group: true,
        env: { LC_ALL: 'C' },
      })
      return done.exitCode === 0
        ? ok(done.stdout)
        : err(portError('gone', `git cat-file blob in ${repo}: ${(done.stderr ?? '').split('\n')[0]}`))
    } catch (error) {
      if (error instanceof GitTimeout) return err(portError('timeout', `git cat-file blob in ${repo}: timed out`))
      if (error instanceof CannotExecute) return err(portError('gone', error.message))
      throw error
    }
  }

/**
 * Reads `project.yaml`, `docs/plan.yaml` and the `docs/plan/` folder from the default branch of git repos, as last fetched: a feature branch
 * checked out, an edit not committed, or a checkout that is behind is not what the factory runs on.
 */
export function gitProjectSource(options: GitProjectsOptions): ProjectSource & BranchProjectFiles {
  const git = async (
    repo: string,
    args: string[],
  ): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> => {
    try {
      const signal = passStop()
      const done = await gitIn(repo, args, {
        timeoutMs: options.timeoutMs,
        group: true,
        env: { LC_ALL: 'C' },
        ...(signal ? { signal } : {}),
      })
      // a read the stop ended is no answer about the repo
      if (done.exitCode === EXIT_STOPPED) throw new PassStopped()
      return { code: done.exitCode, stdout: done.stdout, stderr: done.stderr ?? '', timedOut: false }
    } catch (error) {
      if (error instanceof GitTimeout) return { code: -1, stdout: '', stderr: '', timedOut: true }
      if (error instanceof CannotExecute) return { code: 127, stdout: '', stderr: error.message, timedOut: false }
      throw error
    }
  }
  const failure = (repo: string, what: string, r: { stderr: string; timedOut: boolean }): PortError =>
    portError(
      r.timedOut ? 'timeout' : 'gone',
      `git ${what} in ${repo}: ${r.timedOut ? 'timed out' : firstLine(r.stderr)}`,
    )

  /** `origin/HEAD`'s branch, else the first of main and master that exists on the remote, then locally. */
  async function defaultBranch(repo: string): Promise<string | null> {
    const head = await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
    if (head.code === 0 && head.stdout.trim()) return head.stdout.trim()
    for (const ref of [
      'refs/remotes/origin/main',
      'refs/remotes/origin/master',
      'refs/heads/main',
      'refs/heads/master',
    ]) {
      const found = await git(repo, ['rev-parse', '--verify', '--quiet', ref])
      if (found.code === 0) return ref.replace(/^refs\/(remotes|heads)\//, '')
    }
    return null
  }

  async function readFile(
    repo: string,
    branch: string,
    file: { path: string; max: number },
  ): Promise<Result<FileRead, PortError>> {
    const tree = await git(repo, ['ls-tree', branch, '--', file.path])
    if (tree.code !== 0) return err(failure(repo, `ls-tree ${branch}`, tree))
    const line = tree.stdout.trim()
    if (!line) return ok({ state: 'absent' })
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t/.exec(line)
    if (!match?.[1] || !match[3]) return err(portError('unreadable', `git ls-tree printed: ${line.slice(0, 200)}`))
    if (match[2] !== 'blob' || (match[1] !== '100644' && match[1] !== '100755')) {
      return ok({ state: 'unreadable', sha: null, message: `${file.path} is not a regular file` })
    }
    const size = await git(repo, ['cat-file', '-s', match[3]])
    if (size.code !== 0) return err(failure(repo, 'cat-file -s', size))
    if (Number(size.stdout.trim()) > file.max) {
      return ok({ state: 'unreadable', sha: match[3], message: `${file.path} is larger than ${file.max} bytes` })
    }
    const blob = await git(repo, ['cat-file', 'blob', match[3]])
    if (blob.code !== 0) return err(failure(repo, 'cat-file blob', blob))
    const sha = sha256(blob.stdout)
    const parsed = parseYamlText(blob.stdout)
    return ok(
      parsed.ok ? { state: 'text', sha, value: parsed.value } : { state: 'unreadable', sha, message: parsed.message },
    )
  }

  /**
   * The row files and `plan.md`s of `docs/plan/` at the branch's commit. A file whose blob `known` holds for its path is
   * listed and not read.
   */
  async function readFolder(
    repo: string,
    branch: string,
    known: ReadonlyMap<string, string>,
  ): Promise<Result<PlanFolderRead, PortError>> {
    const head = await git(repo, ['rev-parse', '--verify', `${branch}^{commit}`])
    if (head.code !== 0) return err(failure(repo, `rev-parse ${branch}`, head))
    const commit = head.stdout.trim()
    const tree = await git(repo, ['ls-tree', '-r', '-z', '-l', commit, '--', `${PLAN_FOLDER}/`])
    if (tree.code !== 0) return err(failure(repo, `ls-tree -r ${branch}`, tree))
    const files: PlanFolderFile[] = []
    for (const line of tree.stdout.split('\0').filter(Boolean)) {
      const match = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t([\s\S]+)$/.exec(line)
      const [, mode, blob, size, path] = match ?? []
      if (!blob || !path) return err(portError('unreadable', `git ls-tree printed: ${line.slice(0, 200)}`))
      if (!/(\.ya?ml|\/plan\.md)$/.test(path)) continue
      const file = { path, blob }
      if (known.get(path) === blob) files.push({ ...file, state: 'unchanged' })
      else if (mode !== '100644' && mode !== '100755') {
        files.push({ ...file, state: 'unreadable', message: 'not a regular file' })
      } else if (Number(size) > PLAN_LIMITS.maxRowFileBytes) {
        const message = `${size} bytes, at most ${PLAN_LIMITS.maxRowFileBytes} per file`
        files.push({ ...file, state: 'unreadable', message })
      } else {
        const text = await git(repo, ['cat-file', 'blob', blob])
        if (text.code !== 0) return err(failure(repo, 'cat-file blob', text))
        files.push({ ...file, state: 'text', text: text.stdout })
      }
    }
    return ok({ commit, files })
  }

  /** The host-local project file of a repo, read from disk whatever the branch holds; absent when no directory is set or no file is there. */
  async function readLocal(directory: string): Promise<FileRead> {
    if (!options.projectsDir) return { state: 'absent' }
    const path = join(options.projectsDir, `${directory}.yaml`)
    const info = await stat(path).catch(() => null)
    if (!info) return { state: 'absent' }
    const name = `${directory}.yaml`
    if (!info.isFile()) return { state: 'unreadable', sha: null, message: `${name} is not a regular file` }
    if (info.size > PROJECT_FILE.max) {
      return { state: 'unreadable', sha: null, message: `${name} is larger than ${PROJECT_FILE.max} bytes` }
    }
    const text = await readHostFile(path, 'utf8').catch((error: unknown) =>
      error instanceof Error ? error : new Error(String(error)),
    )
    if (text instanceof Error) return { state: 'unreadable', sha: null, message: `${name}: ${text.message}` }
    const sha = sha256(text)
    const parsed = parseYamlText(text)
    return parsed.ok
      ? { state: 'text', sha, value: parsed.value }
      : { state: 'unreadable', sha, message: parsed.message }
  }

  /**
   * Whether the repo is the one the server was built from and its `project.yaml` was last changed by a commit the
   * running release does not hold. Any answer git cannot give is no.
   */
  async function aheadOfRelease(repo: string, branch: string): Promise<boolean> {
    const release = options.release
    // a full sha only: `dev` (a server with no sha of its own) could name a branch
    if (!release || !/^[0-9a-f]{40}$/.test(release)) return false
    if ((await git(repo, ['cat-file', '-e', `${release}^{commit}`])).code !== 0) return false
    const changed = await git(repo, ['rev-list', '-1', branch, '--', PROJECT_FILE.path])
    const sha = changed.stdout.trim()
    if (changed.code !== 0 || !sha) return false
    return (await git(repo, ['merge-base', '--is-ancestor', sha, release])).code === 1
  }

  /** Whether a repo has a project file the factory reads: one committed on its default branch, or a host-local one. */
  async function hasProjectFile(path: string, directory: string): Promise<boolean> {
    const branch = await defaultBranch(path)
    if (branch) {
      const file = await git(path, ['ls-tree', branch, '--', PROJECT_FILE.path])
      if (file.code === 0 && file.stdout.trim()) return true
    }
    return (await readLocal(directory)).state !== 'absent'
  }

  /** A repo has its own git directory. A linked worktree has a `.git` file pointing at another repo's, so it is not one. */
  const isRepo = async (path: string): Promise<boolean> =>
    (await stat(join(path, '.git')).catch(() => null))?.isDirectory() === true

  /** The roots after `realpath`, so a path that went through a symlink (`/tmp`) still lies in its root. */
  const realRoots = (): Promise<string[]> => Promise.all(options.roots.map((root) => realpath(root).catch(() => root)))

  const realAllow = (): Promise<string[]> =>
    Promise.all((options.allow ?? []).map((repo) => realpath(repo).catch(() => repo)))

  /** The allowed repo a path is, or is inside (a worktree of it). */
  const allowed = (path: string, repos: readonly string[]): RepoRef | null => {
    const hit = repos.find((repo) => path === repo || path.startsWith(repo.endsWith(sep) ? repo : `${repo}${sep}`))
    return hit ? { directory: basename(hit), path: hit } : null
  }

  const childOfRoot = (path: string, roots: readonly string[]): RepoRef | null => {
    for (const root of roots) {
      const prefix = root.endsWith(sep) ? root : `${root}${sep}`
      if (!path.startsWith(prefix)) continue
      const directory = path.slice(prefix.length).split(sep)[0]
      if (directory && isProjectDirName(directory)) return { directory, path: join(root, directory) }
    }
    return null
  }

  return {
    async projectOn(repo, branch) {
      const ref = `refs/remotes/origin/${branch}`
      const found = await git(repo.path, ['rev-parse', '--verify', '--quiet', ref])
      // a branch origin does not hold has no file; a git that timed out has not said so
      if (found.timedOut) return err(failure(repo.path, `rev-parse ${ref}`, found))
      if (found.code !== 0) return ok({ state: 'absent' })
      return readFile(repo.path, ref, PROJECT_FILE)
    },

    async discover() {
      const found: RepoRef[] = []
      for (const root of options.roots) {
        // By name: the directory order is the filesystem's, and every list the sync makes follows this one.
        const entries = (await readdir(root, { withFileTypes: true }).catch(() => [])).sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
        )
        for (const entry of entries) {
          if (!entry.isDirectory() || entry.name.startsWith('.') || !isProjectDirName(entry.name)) continue
          const path = await realpath(join(root, entry.name)).catch(() => null)
          if (!path || !(await isRepo(path))) continue
          if (await hasProjectFile(path, entry.name)) found.push({ directory: entry.name, path })
        }
      }
      for (const path of await realAllow()) {
        if (!isProjectDirName(basename(path)) || !(await isRepo(path))) continue
        if (await hasProjectFile(path, basename(path))) found.push({ directory: basename(path), path })
      }
      return ok(found)
    },

    async resolve(repo) {
      let path: string
      if (isAbsolute(repo)) {
        const real = await realpath(repo).catch(() => null)
        if (!real) return ok(null)
        path = real
      } else if (isProjectDirName(repo)) {
        const roots = await realRoots()
        const hit = (
          await Promise.all(roots.map(async (root) => ((await isRepo(join(root, repo))) ? join(root, repo) : null)))
        ).find((found) => found !== null)
        const byName = (await realAllow()).find((entry) => basename(entry) === repo)
        const found = hit ?? byName
        if (!found) return ok(null)
        path = found
      } else {
        return ok(null)
      }
      // A worktree of a repo is in the repo: the first directory below the root names it.
      const ref = childOfRoot(path, await realRoots()) ?? allowed(path, await realAllow())
      if (!ref || !(await isRepo(ref.path))) return ok(null)
      return ok({ directory: basename(ref.path), path: ref.path })
    },

    present: isRepo,

    async read(repo, { fetch, known }) {
      if (fetch) await git(repo.path, ['fetch', '--quiet', 'origin'])
      const branch = await defaultBranch(repo.path)
      if (!branch)
        return err(portError('gone', `${repo.path}: no default branch to read (no origin/HEAD, main or master)`))
      const project = await readFile(repo.path, branch, PROJECT_FILE)
      if (!project.ok) return project
      const plan = await readFile(repo.path, branch, PLAN_FILE)
      if (!plan.ok) return plan
      const folder = await readFolder(repo.path, branch, known ?? new Map())
      if (!folder.ok) return folder
      const read: RepoRead = {
        branch,
        project: project.value,
        hostFile: await readLocal(repo.directory),
        plan: plan.value,
        folder: folder.value,
        ...(project.value.state !== 'absent' && (await aheadOfRelease(repo.path, branch))
          ? { projectAheadOfRelease: true }
          : {}),
      }
      return ok(read)
    },
  }
}
