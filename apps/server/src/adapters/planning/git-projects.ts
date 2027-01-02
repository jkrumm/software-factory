import { createHash } from 'node:crypto'
import { readdir, readFile as readHostFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, sep } from 'node:path'
import { firstLine, parseYamlText } from '@software-factory/contract/plan'
import { PLAN_LIMITS } from '@software-factory/contract'
import { PLAN_FOLDER, type PlanFolderFile, type PlanFolderRead, ROADMAP_FOLDER } from '../../domains/planning/folder.ts'
import { MAX_PLAN_BYTES } from '../../domains/planning/plan.ts'
import type { ProjectSource, RepoRef } from '../../domains/planning/ports.ts'
import { isProjectDirName, MAX_PROJECT_BYTES } from '@software-factory/contract/project'
import type { BranchProjectFiles, FileRead, RepoRead } from '../../domains/planning/sync.ts'
import { PassStopped, passStop } from '../../kernel/pass-stop.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { CannotExecute, EXIT_STOPPED, GitTimeout, gitIn, type Run } from '../process.ts'

export interface GitProjectsOptions {
  /** directories whose direct children are repos */
  roots: readonly string[]
  /** single repos outside the roots (`FACTORY_REPO_ALLOW`): each is a repo itself, not a directory of repos */
  allow?: readonly string[]
  /** the directory of host-local project files, `<directory>/<repo-name>.yaml`; null or unset: none is read */
  projectsDir?: string | null
  /** the directory of the bare repos that hold work projects' plans (`planStorePath`); unset: none is read */
  planStoreDir?: string
  /** the commit the running server was built from; unset, or no commit of the repo read: nothing is ahead of it */
  release?: string
  timeoutMs: number
  /** the runner of every git call; unset: the server's own (a test counts the processes it starts) */
  run?: Run
}

const PROJECT_FILE = { path: 'project.yaml', max: MAX_PROJECT_BYTES }
const PLAN_FILE = { path: 'docs/plan.yaml', max: MAX_PLAN_BYTES }
const PLAN_FOLDER_PREFIX = `${PLAN_FOLDER}/`
const ROADMAP_FOLDER_PREFIX = `${ROADMAP_FOLDER}/`
/** the modes a git file may have: a symlink (120000) and a submodule (160000) are not regular files */
const REGULAR_MODES = new Set(['100644', '100755'])
/** one `git ls-tree -l` line: mode, type, object, size (`-` for a non-blob), then the path */
const LISTING_LINE = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t([\s\S]+)$/

/** One entry of a commit's listing. */
interface Listed {
  mode: string
  type: string
  blob: string
  size: string
  path: string
}

const isPlanFolderFile = (path: string): boolean =>
  path.startsWith(PLAN_FOLDER_PREFIX) && /(\.ya?ml|\/plan\.md)$/.test(path)
/** `docs/roadmap/<name>.md`; a file below a folder of it is none */
const isInitiativeFile = (path: string): boolean =>
  path.startsWith(ROADMAP_FOLDER_PREFIX) && /^[^/]+\.md$/.test(path.slice(ROADMAP_FOLDER_PREFIX.length))

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Blob texts kept in memory, by object id: a blob never changes under its id. */
const MAX_KEPT_BLOBS = 512

/** What git answered of a repo while its ref files stood as `stamp` says. Only answers are kept, never a failure. */
interface SeenRepo {
  stamp: string
  branch?: Promise<{ branch: string | null; sure: boolean }>
  commit?: string
  /** `project.yaml` is on the default branch */
  hasFile?: boolean
  listed?: { commit: string; files: Listed[] }
  ahead?: boolean
}

/** The files git rewrites when the default branch, or which branch is the default, changes: loose refs, `packed-refs`, a reftable's list. */
const REF_FILES = [
  'packed-refs',
  'reftable/tables.list',
  'refs/remotes/origin/HEAD',
  'refs/remotes/origin/main',
  'refs/remotes/origin/master',
  'refs/heads/main',
  'refs/heads/master',
]

/**
 * Inode, size and change time of the ref files. Git replaces a ref file by a rename, so a moved ref is always a new inode.
 * Null where none can be read (`.git` is a file, a bare repo): nothing would say that a ref moved, so nothing is kept.
 */
async function refStamp(repo: string, branch: string | null): Promise<string | null> {
  const own = `refs/remotes/${branch}`
  const files = branch === null || REF_FILES.includes(own) ? REF_FILES : [...REF_FILES, own]
  const marks = await Promise.all(
    files.map((file) =>
      stat(join(repo, '.git', file), { bigint: true }).then(
        (s) => `${s.ino}.${s.size}.${s.mtimeNs}`,
        () => '-',
      ),
    ),
  )
  return marks.every((mark) => mark === '-') ? null : marks.join('|')
}

export { parseYamlText }

/** The bare repo on this host that holds a work project's plans on its `main` (docs/plan.md "A work repo's plans"). */
export const planStorePath = (dir: string, project: string): string => join(dir, `${project}.git`)

/** The text of one blob a sync stored (a plan's `plan.md`): the repo holds it, or the project's plan store. */
export const planText = (options: { timeoutMs: number; storeDir: string; run?: Run }) => {
  const read = gitBlobText(options)
  return async (repo: string, blob: string, project: string): Promise<Result<string, PortError>> => {
    const path = planStorePath(options.storeDir, project)
    const there = await stat(path).catch(() => null)
    return read(there ? path : repo, blob)
  }
}

/** The text of one blob, as a repo holds it. */
const gitBlobText =
  (options: { timeoutMs: number; run?: Run }) =>
  async (repo: string, blob: string): Promise<Result<string, PortError>> => {
    try {
      const done = await gitIn(repo, ['cat-file', 'blob', blob], {
        timeoutMs: options.timeoutMs,
        group: true,
        env: { LC_ALL: 'C' },
        ...(options.run ? { run: options.run } : {}),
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
 * Reads `project.yaml`, `docs/plan.yaml`, the `docs/plan/` folder and `docs/roadmap/*.md` from the default branch of git repos, as last fetched: a feature branch
 * checked out, an edit not committed, or a checkout that is behind is not what the factory runs on.
 */
export function gitProjectSource(options: GitProjectsOptions): ProjectSource & BranchProjectFiles {
  /** What git said of each repo, for as long as its ref files are the same: an unchanged repo costs no process. */
  const seen = new Map<string, SeenRepo>()
  /** the default branch each repo had last, so its own ref file is in the stamp whatever its name is */
  const lastBranch = new Map<string, string>()
  const blobs = new Map<string, string>()
  /** the first failed fetch of each repo with an origin, until a fetch of it works: the text stays the same meanwhile */
  const fetchErrors = new Map<string, string>()

  async function seenOf(repo: string): Promise<SeenRepo> {
    // taken before git is asked: a ref that moves meanwhile leaves an old stamp, so the next pass asks again
    const stamp = await refStamp(repo, lastBranch.get(repo) ?? null)
    if (stamp === null) return { stamp: '' }
    const kept = seen.get(repo)
    if (kept?.stamp === stamp) return kept
    const fresh: SeenRepo = { stamp }
    seen.set(repo, fresh)
    return fresh
  }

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
        ...(options.run ? { run: options.run } : {}),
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

  /** A failed fetch of a repo with an origin is kept; the repo is still read as last fetched. */
  async function fetchOrigin(repo: string): Promise<void> {
    const done = await git(repo, ['fetch', '--quiet', 'origin'])
    if (done.code === 0) {
      fetchErrors.delete(repo)
      return
    }
    // exit 1 is git's "no such key"; any other answer is not knowing, so the failure is kept
    const origin = await git(repo, ['config', '--get', 'remote.origin.url'])
    if (!origin.timedOut && origin.code === 1) fetchErrors.delete(repo)
    else if (!fetchErrors.has(repo)) fetchErrors.set(repo, failure(repo, 'fetch origin', done).detail)
  }

  /**
   * `origin/HEAD`'s branch, else the first of main and master that exists on the remote, then locally. Not `sure` when
   * there is none or a call before it ran out of time: that answer serves this pass and is not kept.
   */
  async function findDefaultBranch(repo: string): Promise<{ branch: string | null; sure: boolean }> {
    const head = await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
    if (head.code === 0 && head.stdout.trim()) return { branch: head.stdout.trim(), sure: true }
    let sure = !head.timedOut
    for (const ref of [
      'refs/remotes/origin/main',
      'refs/remotes/origin/master',
      'refs/heads/main',
      'refs/heads/master',
    ]) {
      const found = await git(repo, ['rev-parse', '--verify', '--quiet', ref])
      if (found.code === 0) return { branch: ref.replace(/^refs\/(remotes|heads)\//, ''), sure }
      sure &&= !found.timedOut
    }
    return { branch: null, sure: false }
  }

  async function defaultBranch(repo: string, at: SeenRepo): Promise<string | null> {
    // a pass that was stopped rejects: that is no answer to keep
    at.branch ??= findDefaultBranch(repo).catch((error: unknown) => {
      delete at.branch
      throw error
    })
    const { branch, sure } = await at.branch
    if (!sure) {
      delete at.branch
      seen.delete(repo)
    }
    if (branch !== null && lastBranch.get(repo) !== branch) {
      lastBranch.set(repo, branch)
      if (!REF_FILES.includes(`refs/remotes/${branch}`)) seen.delete(repo)
    }
    return branch
  }

  async function blobText(
    repo: string,
    blob: string,
  ): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> {
    const kept = blobs.get(blob)
    if (kept !== undefined) return { code: 0, stdout: kept, stderr: '', timedOut: false }
    const done = await git(repo, ['cat-file', 'blob', blob])
    if (done.code === 0) {
      if (blobs.size >= MAX_KEPT_BLOBS) blobs.delete(blobs.keys().next().value ?? '')
      blobs.set(blob, done.stdout)
    }
    return done
  }

  /**
   * The entries under `paths` in a commit's tree, one `ls-tree` run: every file under a listed directory is listed too,
   * and each line carries the size, so no file needs a `cat-file -s`.
   */
  async function listFiles(
    repo: string,
    commit: string,
    paths: readonly string[],
  ): Promise<Result<Listed[], PortError>> {
    const tree = await git(repo, ['ls-tree', '-r', '-z', '-l', commit, '--', ...paths])
    if (tree.code !== 0) return err(failure(repo, `ls-tree ${commit}`, tree))
    const listed: Listed[] = []
    for (const line of tree.stdout.split('\0').filter(Boolean)) {
      const [, mode, type, blob, size, path] = LISTING_LINE.exec(line) ?? []
      if (!mode || !type || !blob || !size || !path) {
        return err(portError('unreadable', `git ls-tree printed: ${line.slice(0, 200)}`))
      }
      listed.push({ mode, type, blob, size, path })
    }
    return ok(listed)
  }

  /** A single file (`project.yaml`, `docs/plan.yaml`) out of a listing: absent when it is not listed, refused when it is not a regular file or too large. */
  async function readListedFile(
    repo: string,
    listed: readonly Listed[],
    file: { path: string; max: number },
  ): Promise<Result<FileRead, PortError>> {
    const entry = listed.find((item) => item.path === file.path)
    // a directory of that name lists its files, and is not a regular file
    const directory = listed.some((item) => item.path.startsWith(`${file.path}/`))
    if (!entry && !directory) return ok({ state: 'absent' })
    if (entry?.type !== 'blob' || !REGULAR_MODES.has(entry.mode)) {
      return ok({ state: 'unreadable', sha: null, message: `${file.path} is not a regular file` })
    }
    if (Number(entry.size) > file.max) {
      return ok({ state: 'unreadable', sha: entry.blob, message: `${file.path} is larger than ${file.max} bytes` })
    }
    const blob = await blobText(repo, entry.blob)
    if (blob.code !== 0) return err(failure(repo, 'cat-file blob', blob))
    const sha = sha256(blob.stdout)
    const parsed = parseYamlText(blob.stdout)
    return ok(
      parsed.ok ? { state: 'text', sha, value: parsed.value } : { state: 'unreadable', sha, message: parsed.message },
    )
  }

  /**
   * The files of a listing that `wanted` takes: the row files and `plan.md`s of `docs/plan/`, or the initiative files of
   * `docs/roadmap/`. A file whose blob `known` holds for its path is listed and not read.
   */
  async function readFolder(
    repo: string,
    commit: string,
    listed: readonly Listed[],
    known: ReadonlyMap<string, string>,
    wanted: (path: string) => boolean,
  ): Promise<Result<PlanFolderRead, PortError>> {
    const files: PlanFolderFile[] = []
    for (const { mode, blob, size, path } of listed) {
      if (!wanted(path)) continue
      const file = { path, blob }
      if (known.get(path) === blob) files.push({ ...file, state: 'unchanged' })
      else if (!REGULAR_MODES.has(mode)) files.push({ ...file, state: 'unreadable', message: 'not a regular file' })
      else if (Number(size) > PLAN_LIMITS.maxRowFileBytes) {
        const message = `${size} bytes, at most ${PLAN_LIMITS.maxRowFileBytes} per file`
        files.push({ ...file, state: 'unreadable', message })
      } else {
        const text = await blobText(repo, blob)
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
   * running release does not hold. Any answer git cannot give is no; null when git ran out of time, which says nothing to keep.
   */
  async function aheadOfRelease(repo: string, branch: string): Promise<boolean | null> {
    const release = options.release
    // a full sha only: `dev` (a server with no sha of its own) could name a branch
    if (!release || !/^[0-9a-f]{40}$/.test(release)) return false
    const held = await git(repo, ['cat-file', '-e', `${release}^{commit}`])
    if (held.timedOut) return null
    if (held.code !== 0) return false
    const changed = await git(repo, ['rev-list', '-1', branch, '--', PROJECT_FILE.path])
    if (changed.timedOut) return null
    const sha = changed.stdout.trim()
    if (changed.code !== 0 || !sha) return false
    const ancestor = await git(repo, ['merge-base', '--is-ancestor', sha, release])
    return ancestor.timedOut ? null : ancestor.code === 1
  }

  /** Whether a repo has a project file the factory reads: one committed on its default branch, or a host-local one. */
  async function hasProjectFile(path: string, directory: string): Promise<boolean> {
    const at = await seenOf(path)
    const branch = await defaultBranch(path, at)
    if (branch) {
      if (at.hasFile === undefined) {
        const file = await git(path, ['ls-tree', branch, '--', PROJECT_FILE.path])
        if (file.code === 0) at.hasFile = file.stdout.trim() !== ''
      }
      if (at.hasFile) return true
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
      const listed = await listFiles(repo.path, ref, [PROJECT_FILE.path])
      if (!listed.ok) return listed
      return readListedFile(repo.path, listed.value, PROJECT_FILE)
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

    async stored(project, known) {
      if (!options.planStoreDir) return ok(null)
      const path = planStorePath(options.planStoreDir, project)
      const there = await stat(join(path, 'HEAD')).catch((error: NodeJS.ErrnoException) => error)
      if (there instanceof Error) {
        return there.code === 'ENOENT' ? ok(null) : err(portError('unreadable', `${path}: ${there.message}`))
      }
      const head = await git(path, ['rev-parse', '--verify', 'main^{commit}'])
      if (head.code !== 0) return err(failure(path, 'rev-parse main', head))
      const commit = head.stdout.trim()
      const listed = await listFiles(path, commit, [PLAN_FOLDER_PREFIX])
      if (!listed.ok) return listed
      return readFolder(path, commit, listed.value, known ?? new Map(), isPlanFolderFile)
    },

    async read(repo, { fetch, known }) {
      if (fetch) await fetchOrigin(repo.path)
      const at = await seenOf(repo.path)
      const branch = await defaultBranch(repo.path, at)
      if (!branch)
        return err(portError('gone', `${repo.path}: no default branch to read (no origin/HEAD, main or master)`))
      // one commit and one listing for all the files: every read of this repo comes from the same tree
      if (at.commit === undefined) {
        const head = await git(repo.path, ['rev-parse', '--verify', `${branch}^{commit}`])
        if (head.code !== 0) return err(failure(repo.path, `rev-parse ${branch}`, head))
        at.commit = head.stdout.trim()
      }
      const commit = at.commit
      const listed =
        at.listed?.commit === commit
          ? ok(at.listed.files)
          : await listFiles(repo.path, commit, [
              PROJECT_FILE.path,
              PLAN_FILE.path,
              PLAN_FOLDER_PREFIX,
              ROADMAP_FOLDER_PREFIX,
            ])
      if (!listed.ok) return listed
      at.listed = { commit, files: listed.value }
      const project = await readListedFile(repo.path, listed.value, PROJECT_FILE)
      if (!project.ok) return project
      const plan = await readListedFile(repo.path, listed.value, PLAN_FILE)
      if (!plan.ok) return plan
      const folder = await readFolder(repo.path, commit, listed.value, known ?? new Map(), isPlanFolderFile)
      if (!folder.ok) return folder
      const initiatives = await readFolder(repo.path, commit, listed.value, known ?? new Map(), isInitiativeFile)
      if (!initiatives.ok) return initiatives
      const fetchError = fetchErrors.get(repo.path)
      const read: RepoRead = {
        branch,
        ...(fetchError ? { fetchError } : {}),
        project: project.value,
        hostFile: await readLocal(repo.directory),
        plan: plan.value,
        folder: folder.value,
        initiatives: initiatives.value,
        ...(project.value.state !== 'absent' && (at.ahead ??= (await aheadOfRelease(repo.path, branch)) ?? undefined)
          ? { projectAheadOfRelease: true }
          : {}),
      }
      return ok(read)
    },
  }
}
