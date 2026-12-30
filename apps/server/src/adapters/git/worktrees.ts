import { existsSync } from 'node:fs'
import { appendFile, cp, lstat, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  SavedWork,
  Worktree,
  WorktreeRemoval,
  WorktreeRemovalInput,
  Worktrees,
} from '../../domains/leads/ports.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import {
  CannotExecute,
  childEnv,
  EXIT_TIMEOUT,
  GitTimeout,
  gitIn as runGit,
  type ProcessResult,
  type Run,
  runProcess,
} from '../process.ts'
import { forgetWorktree, realTreePath } from '../worktree-record.ts'

const FETCH_TIMEOUT_MS = 90_000
const GIT_TIMEOUT_MS = 30_000
/** `git worktree remove` deletes file by file, ignored ones included: one killed part way leaves tracked files gone and the rest. */
const REMOVE_TIMEOUT_MS = 600_000
/** The repo's own `wtp` hooks install dependencies and copy env files. */
const WTP_TIMEOUT_MS = 300_000
/** `git worktree add` checks out a whole tree, which a large repo on a loaded host does not finish in `GIT_TIMEOUT_MS`. */
const ADD_TIMEOUT_MS = 300_000
/** A checkout's first install (a fresh clone): the dependencies of a larger JS repo can take minutes. */
const INSTALL_TIMEOUT_MS = 600_000
/**
 * The lock `git worktree add` holds while it makes a tree: one still there with nothing running means the add was killed.
 * git translates the word, so the adds run under `LC_ALL=C`.
 */
const HALF_MADE_LOCK = 'initializing'
/** In the worktree's git directory, not its files, so it never reads as a change: written last, it says the setup finished. */
const READY_MARKER = 'factory-ready'

class Failed extends Error {
  constructor(
    message: string,
    readonly kind: PortError['kind'] = 'gone',
  ) {
    super(message)
  }
}

const CAUSE_MAX = 300

/** The command's last line on stderr, which names the cause (a host that does not resolve, a credential not given). */
function stderrCause(stderr: string): string {
  // scrubbed as one text, so a key block that ends on the last line is still seen as one
  const line = scrub(stderr)
    .split(/[\r\n]+/)
    .map((part) => part.trim())
    .findLast(Boolean)
  return line ? `: ${line.slice(0, CAUSE_MAX)}` : ''
}

/** git in a repo, giving its trimmed output, or nothing when it fails. */
export type GitProbe = (repo: string, ...args: string[]) => Promise<string | undefined>

/** `origin/<default>` of the repo, as the last fetch left it. */
export async function originDefaultOf(gitIn: GitProbe, repo: string): Promise<string | undefined> {
  const head = await gitIn(repo, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD')
  if (head) return head
  for (const candidate of ['origin/master', 'origin/main']) {
    if (await gitIn(repo, 'rev-parse', '-q', '--verify', candidate)) return candidate
  }
  return undefined
}

/**
 * Whether the ship vouches for what the ref holds: a shipped commit is on the base (the merge rewrote the branch), and
 * every commit of the ref that is not on the base is one the ship recorded. A merge whose merged-in parents are on the
 * base needs no record. Anything git cannot say is a no.
 */
export async function shippedHolds(
  gitIn: GitProbe,
  repo: string,
  ref: string,
  base: string,
  shipped: readonly string[],
): Promise<boolean> {
  const recorded = shipped.filter((sha) => /^[0-9a-f]{7,64}$/.test(sha))
  let landed = false
  for (const sha of recorded) {
    landed = (await gitIn(repo, 'merge-base', '--is-ancestor', sha, base)) !== undefined
    if (landed) break
  }
  if (!landed) return false
  const listed = await gitIn(repo, 'rev-list', '--parents', ref, '--not', base)
  if (listed === undefined) return false
  const commits = listed
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' '))
  const ahead = new Set(commits.map(([commit]) => commit))
  return commits.every(
    ([commit = '', , ...mergedIn]) =>
      recorded.some((sha) => commit.startsWith(sha)) ||
      (mergedIn.length > 0 && mergedIn.every((parent) => !ahead.has(parent))),
  )
}

/**
 * Whether everything the ref holds is on the base: no commit ahead, a merge that changes nothing, or every commit's patch
 * already there. A missing ref holds nothing, and only git's own empty answer says it is missing: a probe that fails
 * falls through to the checks below, which answer no. `HEAD` and an object name are never asked, they are there.
 */
export async function refOnBase(gitIn: GitProbe, repo: string, ref: string, base: string): Promise<boolean> {
  if (ref.startsWith('refs/') && (await gitIn(repo, 'for-each-ref', ref)) === '') return true
  if ((await gitIn(repo, 'rev-list', '--count', ref, '--not', base)) === '0') return true
  const merged = await gitIn(repo, 'merge-tree', '--write-tree', base, ref)
  if (merged !== undefined && merged === (await gitIn(repo, 'rev-parse', `${base}^{tree}`))) return true
  // A rebase or one-commit squash after which the base moved over the same lines: the merge conflicts, the patches are there.
  // `cherry` skips merge commits, whose own resolution no patch carries. Its patch ids cover binary and mode changes, which
  // quality's text-only `landedByPatch` skips, and ignore whitespace: a change that landed reformatted counts as landed.
  if ((await gitIn(repo, 'rev-list', '--count', '--merges', ref, '--not', base)) !== '0') return false
  const patches = await gitIn(repo, 'cherry', base, ref)
  return !!patches && patches.split('\n').every((line) => line.startsWith('- '))
}

/** More untracked bytes than this are no scratch: the worktree is kept and says so. */
const MAX_SCRATCH_BYTES = 50 * 1024 * 1024

/** The files that say how a checkout installs its dependencies; `node_modules` says whether it ever did. */
export const INSTALL_MARKERS = [
  'package.json',
  'bun.lock',
  'bun.lockb',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
]

/**
 * The command that installs a checkout's dependencies, chosen by the lockfile it holds, or nothing when it holds no
 * `package.json`. The lockfile is never rewritten (`--frozen-lockfile`, `npm ci`) and none is written when there is
 * none: the checkout is somebody else's, deployed from as it is.
 */
export function installCommandOf(files: readonly string[]): string[] | undefined {
  if (!files.includes('package.json')) return undefined
  if (files.includes('bun.lock') || files.includes('bun.lockb')) return ['bun', 'install', '--frozen-lockfile']
  if (files.includes('pnpm-lock.yaml')) return ['pnpm', 'install', '--frozen-lockfile']
  if (files.includes('package-lock.json')) return ['npm', 'ci']
  if (files.includes('yarn.lock')) return ['yarn', 'install', '--frozen-lockfile']
  return ['bun', 'install', '--no-save']
}

export interface GitWorktreesOptions {
  git?: string
  run?: Run
  /** null: git makes the tree and a `.wtp.yml` is not read */
  wtp?: string | null
  /** where the untracked files of a removed worktree go (`<dir>/<issue>/<attempt>/worktree/`); without it, any untracked file keeps the tree */
  archiveDir?: string
}

/**
 * Makes and removes a lead's worktree. `create` fetches the remote first, so the branch is cut from what is pushed, not
 * from a checkout that is behind, and is idempotent per branch: one made whole answers that worktree, one left half made
 * is removed and made again. `remove` takes it away only when nothing would be lost.
 */
export function gitWorktrees(options: GitWorktreesOptions = {}): Worktrees {
  const git = options.git ?? 'git'
  /** git calls cut at their time limit so far: a check that saw one did not answer */
  let timeouts = 0

  async function gitWithin(timeoutMs: number, repo: string, args: string[]): Promise<string | undefined> {
    try {
      const result = await runGit(repo, args, { git, timeoutMs, ...(options.run ? { run: options.run } : {}) })
      return result.exitCode === 0 ? result.stdout.trim() : undefined
    } catch (error) {
      if (!(error instanceof GitTimeout)) throw error
      timeouts++
      return undefined
    }
  }

  const gitIn: GitProbe = (repo, ...args) => gitWithin(GIT_TIMEOUT_MS, repo, args)

  const removeTree = (repo: string, ...args: string[]) =>
    gitWithin(REMOVE_TIMEOUT_MS, repo, ['worktree', 'remove', ...args])

  /** Whether git sees the directory as a tree of its own: a plain directory under a repo answers `rev-parse` with the repo's. */
  async function isTop(path: string): Promise<boolean> {
    const top = await gitIn(path, 'rev-parse', '--show-toplevel')
    return top !== undefined && realTreePath(top) === realTreePath(path)
  }

  /**
   * Brings back tracked files that are merely gone (nothing staged, nothing edited), as a removal cut off part way leaves
   * them: HEAD holds every one, and until they are back (`.gitignore` among them) the tree reads as work.
   */
  async function restoreDeleted(path: string): Promise<void> {
    // Without its `.git` file git answers for the checkout around it, and the restore would write there.
    if (!(await isTop(path))) return
    if ((await gitIn(path, 'diff', '--cached', '--name-only')) !== '') return
    const unstaged = await gitIn(path, 'diff', '--name-status')
    if (!unstaged || !unstaged.split('\n').every((line) => line.startsWith('D\t'))) return
    await gitWithin(REMOVE_TIMEOUT_MS, path, ['restore', '--worktree', '--', ':/'])
  }

  /** `group`: the program leads a process group, so the time limit kills what it started too. */
  async function run(
    cmd: string[],
    timeoutMs: number,
    what: string,
    { cwd, group, cLocale }: { cwd?: string; group?: boolean; cLocale?: boolean } = {},
  ): Promise<string> {
    const done: ProcessResult & { stderr?: string } = await (options.run ?? runProcess)(cmd, timeoutMs, {
      stderr: 'capture',
      ...(cwd ? { cwd } : {}),
      ...(group ? { group } : {}),
      ...(cLocale ? { env: childEnv({ LC_ALL: 'C' }) } : {}),
    })
    const result = { ...done, stderr: done.stderr ?? '' }
    if (result.exitCode === EXIT_TIMEOUT) {
      throw new Failed(`${what} did not finish in ${Math.round(timeoutMs / 1000)} s`, 'timeout')
    }
    if (result.exitCode !== 0) throw new Failed(`${what} failed (exit ${result.exitCode})${stderrCause(result.stderr)}`)
    return result.stdout.trim()
  }

  const originDefault = (repo: string) => originDefaultOf(gitIn, repo)

  /** Removes the records of these trees where the tree is gone, and no other record. */
  async function forget(repo: string, ...paths: (string | null | undefined)[]): Promise<void> {
    for (const path of new Set(paths)) if (path) await forgetWorktree(repo, path, { git, run: options.run })
  }

  /** The path `git worktree list --porcelain` gives for a branch, if any worktree has it checked out. */
  async function listed(repo: string, branch: string): Promise<string | undefined> {
    const listing = await run([git, '-C', repo, 'worktree', 'list', '--porcelain'], GIT_TIMEOUT_MS, 'git worktree list')
    for (const block of listing.split('\n\n')) {
      const lines = block.split('\n')
      const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length)
      if (path && lines.includes(`branch refs/heads/${branch}`)) return path
    }
    return undefined
  }

  async function marker(path: string): Promise<string | undefined> {
    const dir = await gitIn(path, 'rev-parse', '--absolute-git-dir')
    return dir ? join(dir, READY_MARKER) : undefined
  }

  /**
   * What a setup that did not finish left: nobody has worked in it. A `git worktree add` killed part way leaves its own
   * lock on the tree, which only a doubled `--force` removes. Answers why the branch is still there, else nothing.
   */
  async function discard(repo: string, branch: string): Promise<string | undefined> {
    let cause: string | undefined
    const attempt = async (timeoutMs: number, args: string[]): Promise<void> => {
      try {
        await run([git, '-C', repo, ...args], timeoutMs, `git ${args[0]}`)
      } catch (error) {
        if (!(error instanceof Failed)) throw error
        cause ??= error.message
      }
    }
    const path = await listed(repo, branch).catch(() => undefined)
    if (path) await attempt(REMOVE_TIMEOUT_MS, ['worktree', 'remove', '--force', '--force', path])
    await forget(repo, path)
    if ((await gitIn(repo, 'for-each-ref', `refs/heads/${branch}`)) === '') return undefined
    await attempt(GIT_TIMEOUT_MS, ['branch', '-D', branch])
    if ((await gitIn(repo, 'for-each-ref', `refs/heads/${branch}`)) === '') return undefined
    return `the half-made worktree of ${branch} could not be cleared${cause ? ` (${cause})` : ''}`
  }

  /**
   * Hides the leads' worktrees in the repo's `info/exclude`. A linter run in the main checkout (oxlint) reads that file
   * but not the user's global gitignore, so without the line it lints every nested worktree. Best effort: a lead starts
   * without it too.
   */
  async function excludeWorktrees(repo: string): Promise<void> {
    const common = await gitIn(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    if (!common) return
    const file = join(common, 'info', 'exclude')
    try {
      const text = existsSync(file) ? await Bun.file(file).text() : ''
      if (text.split('\n').some((line) => /^(\*\*\/|\/)?\.claude\/worktrees\/?$/.test(line.trim()))) return
      await mkdir(dirname(file), { recursive: true })
      await appendFile(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}.claude/worktrees/\n`)
    } catch {
      // an unwritable git directory costs the lint scope, not the lead
    }
  }

  /**
   * git's own maintenance, which an ordinary commit or fetch starts, runs `worktree prune`, and that deletes the record
   * an add is still making (no lock, no `gitdir` yet), whatever its age. This stops the task in the repo; the factory
   * prunes by its own calls. A `git gc` that does run (`maintenance.strategy=gc`, not git's default since 2.5x) still
   * prunes, and no setting stops that. Best effort, as above.
   */
  async function keepRecords(repo: string): Promise<void> {
    const key = 'maintenance.worktree-prune.auto'
    if ((await gitIn(repo, 'config', '--get', key)) !== '0') await gitIn(repo, 'config', '--local', key, '0')
  }

  /**
   * Installs the checkout's dependencies when it was never installed. A worktree nests inside the checkout, so a tool
   * that walks up from it (Vite reading a `tsconfig.json` whose `extends` names a package) reads the checkout's
   * `node_modules`: one never installed fails the worktree's build where the same tree outside the checkout builds
   * (issue 4302). A checkout that is installed, or holds no `package.json`, is left alone.
   */
  async function installCheckout(repo: string): Promise<void> {
    if (existsSync(join(repo, 'node_modules'))) return
    const command = installCommandOf(INSTALL_MARKERS.filter((name) => existsSync(join(repo, name))))
    if (!command) return
    await run(command, INSTALL_TIMEOUT_MS, command.join(' '), { cwd: repo })
  }

  /**
   * `cut`: a new branch from the base. `local` and `pushed` are a restored tree's: the branch as it is here, or as the
   * remote has it (checked out and tracking it).
   */
  async function make(
    repo: string,
    branch: string,
    base: string,
    mode: 'cut' | 'local' | 'pushed' = 'cut',
  ): Promise<string> {
    const wtp = options.wtp === null ? null : (options.wtp ?? Bun.which('wtp'))
    // As the base has it: a checkout that is behind must not decide how a worktree of what is pushed is set up.
    const wantsWtp = options.wtp !== null && (await gitIn(repo, 'cat-file', '-e', `${base}:.wtp.yml`)) !== undefined
    // Plain git would skip the repo's setup hooks (dependencies, env files): a lead in such a tree is worse than none.
    if (wantsWtp && !wtp) throw new Failed(`${repo} has a .wtp.yml and wtp is not on PATH: install wtp`, 'refused')
    await excludeWorktrees(repo)
    await keepRecords(repo)
    // Before the tree is made: one that cannot be installed is no tree this setup leaves behind.
    await installCheckout(repo)
    let path: string
    if (wtp && wantsWtp) {
      const args = mode === 'cut' ? ['add', '-b', branch, base, '--quiet'] : ['add', branch, '--quiet']
      const out = await run([wtp, ...args], WTP_TIMEOUT_MS, 'wtp add', { cwd: repo, group: true, cLocale: true })
      path = out.split('\n').pop()?.trim() ?? ''
    } else {
      path = `${repo}/.claude/worktrees/${branch.replaceAll('/', '-')}`
      const args = { cut: ['-b', branch, path, base], local: [path, branch], pushed: ['-b', branch, path, base] }[mode]
      const add = [git, '-C', repo, 'worktree', 'add', '-q', ...args]
      await run(add, ADD_TIMEOUT_MS, 'git worktree add', { group: true, cLocale: true })
    }
    if (!path || !existsSync(path)) throw new Failed(`worktree path '${path}' is missing after the create`)
    // A branch cut from origin/<default> must not track it: a bare `git push` would target the default branch.
    if (mode === 'cut') await gitIn(path, 'branch', '--unset-upstream', branch)
    return path
  }

  /** The object a ref points at, null when there is none; a git that fails throws. */
  async function refOf(repo: string, ref: string): Promise<string | null> {
    const cmd = [git, '-C', repo, 'for-each-ref', '--format=%(objectname)', ref]
    return (await run(cmd, GIT_TIMEOUT_MS, 'git for-each-ref')) || null
  }

  async function savedWork(input: Parameters<Worktrees['savedWork']>[0]): Promise<SavedWork | null> {
    const { repo, issue, attempts } = input
    await run([git, '-C', repo, 'fetch', '-q', 'origin'], FETCH_TIMEOUT_MS, 'git fetch origin')
    const base = await originDefault(repo)
    if (!base) throw new Failed(`no origin default branch in ${repo}`, 'refused')
    const read = (what: string, ...args: string[]) => run([git, '-C', repo, ...args], GIT_TIMEOUT_MS, what)
    for (const { attempt, branch, baseSha } of attempts.toSorted((a, b) => b.attempt - a.attempt)) {
      const save = await refOf(repo, `refs/factory/saves/${issue}-${attempt}`)
      const local = await refOf(repo, `refs/heads/${branch}`)
      const tip = local ?? (await refOf(repo, `refs/remotes/origin/${branch}`))
      if (!save && !tip) continue
      // a lead on a lead host may not have pushed: the save then sits on commits the branch here lacks
      const held = save ? await read('git rev-parse', 'rev-parse', `${save}^`) : null
      const behind = tip && held && tip !== held && (await read('git merge-base', 'merge-base', tip, held)) === tip
      const on = (behind ? held : (tip ?? held)) as string
      // Landed work, squashed or rebased too, is on the base already: only what a save holds beyond it is left to do.
      if ((await refOnBase(gitIn, repo, on, base)) || (await shippedHolds(gitIn, repo, on, base, input.shipped))) {
        if (!save) continue
        const trees = await read('git rev-parse', 'rev-parse', `${save}^{tree}`, `${save}^^{tree}`)
        if (new Set(trees.split('\n')).size === 1) continue
        const now = await read('git rev-parse', 'rev-parse', base)
        return { attempt, branch, tip: now, cut: now, save }
      }
      const cut = baseSha || (await read('git merge-base', 'merge-base', on, base))
      return { attempt, branch, tip: on, cut, save }
    }
    return null
  }

  /**
   * The save's own change on top of the tree, uncommitted: a three-way apply, so commits made since the save stay, and
   * where the two meet the file keeps conflict markers for the lead.
   */
  async function applySave(path: string, save: string): Promise<void> {
    const at = (what: string, ...args: string[]) => run([git, '-C', path, ...args], ADD_TIMEOUT_MS, what)
    if ((await at('git status', 'status', '--porcelain')) !== '') return
    try {
      await at('git cherry-pick', 'cherry-pick', '-n', save)
    } catch (error) {
      if (!(await at('git ls-files', 'ls-files', '--unmerged'))) throw error
    }
    await at('git reset', 'reset', '-q')
  }

  async function create(input: { repo: string; branch: string; from?: SavedWork }): Promise<Worktree> {
    const { repo, branch, from } = input
    await run([git, '-C', repo, 'fetch', '-q', 'origin'], FETCH_TIMEOUT_MS, 'git fetch origin')
    const base = await originDefault(repo)
    if (!base) throw new Failed(`no origin default branch in ${repo}`, 'refused')
    const sha = from?.cut ?? (await run([git, '-C', repo, 'rev-parse', base], GIT_TIMEOUT_MS, 'git rev-parse'))

    // The branch exists: its worktree is this one's earlier try, or the branch is somebody else's.
    if (await gitIn(repo, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`)) {
      const path = await listed(repo, branch)
      if (!path) throw new Failed(`branch ${branch} already exists in ${repo}`, 'refused')
      const file = await marker(path)
      const cut = file && existsSync(file) ? (await Bun.file(file).text()).trim() : ''
      if (/^[0-9a-f]{40,64}$/.test(cut)) return { path, base, sha: cut }
      // No marker, but commits say somebody worked here: it is not this code's to delete.
      const own = await gitIn(
        repo,
        'rev-list',
        '--count',
        `refs/heads/${branch}`,
        '--not',
        base,
        ...(from ? [from.tip] : []),
      )
      if (own !== '0') {
        throw new Failed(`branch ${branch} has commits and no finished setup: it is left as it is`, 'refused')
      }
      const stuck = await discard(repo, branch)
      if (stuck) throw new Failed(stuck)
    }
    try {
      const path = await make(repo, branch, from?.tip ?? base)
      if (from?.save) await applySave(path, from.save)
      const file = await marker(path)
      if (!file) throw new Failed(`${path} is no worktree`)
      await Bun.write(file, `${sha}\n`)
      return { path, base, sha }
    } catch (error) {
      const stuck = await discard(repo, branch)
      if (stuck && error instanceof Failed) throw new Failed(`${error.message}; ${stuck}`, error.kind)
      throw error
    }
  }

  /** Every path `git worktree list --porcelain` gives, with the branch it has checked out (none when detached). */
  async function entries(repo: string): Promise<{ path: string; branch: string | null }[]> {
    const listing = (await gitIn(repo, 'worktree', 'list', '--porcelain')) ?? ''
    return listing.split('\n\n').flatMap((block) => {
      const lines = block.split('\n')
      const path = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length)
      const branch = lines.find((line) => line.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length)
      return path ? [{ path, branch: branch ?? null }] : []
    })
  }

  /**
   * The attempt's worktree: by the path it was made at (a lead may detach HEAD or rename its branch, which leaves the
   * branch name pointing at nothing), else by the branch. None means git no longer knows one.
   */
  async function find(repo: string, branch: string, path: string | null): Promise<string | null> {
    const all = await entries(repo)
    if (path) {
      const wanted = realTreePath(path)
      const byPath = all.find((entry) => entry.path === path || realTreePath(entry.path) === wanted)
      if (byPath) return byPath.path
    }
    return all.find((entry) => entry.branch === branch)?.path ?? null
  }

  /** `target/` beside a tracked `Cargo.toml`, `node_modules` beside a tracked `package.json`: what a build left and a build brings back. */
  async function clearBuildOutput(path: string): Promise<void> {
    const listing =
      (await gitIn(path, 'ls-files', '-z', '--', '*Cargo.toml', '*package.json', 'Cargo.toml', 'package.json')) ?? ''
    const outputs = new Set(['node_modules'])
    for (const file of listing.split('\0')) {
      const name = file.split('/').pop()
      const dir = dirname(file)
      if (name === 'Cargo.toml') outputs.add(join(dir, 'target'))
      if (name === 'package.json') outputs.add(join(dir, 'node_modules'))
    }
    // Never a directory the repo tracks files in: one listing for them all, and none that fails deletes anything.
    const tracked = await gitIn(path, '--literal-pathspecs', 'ls-files', '-z', '--', ...outputs)
    if (tracked === undefined) return
    const files = tracked.split('\0').filter(Boolean)
    for (const output of outputs) {
      if (files.some((file) => file === output || file.startsWith(`${output}/`))) continue
      await rm(join(path, output), { recursive: true, force: true }).catch(() => undefined)
    }
  }

  /** Copies the untracked files to the archive; the reason it could not, else nothing. */
  async function archiveScratch(
    files: readonly string[],
    from: string,
    input: WorktreeRemovalInput,
  ): Promise<string | undefined> {
    if (!options.archiveDir) return 'it has uncommitted changes'
    let bytes = 0
    for (const file of files) {
      if (file.endsWith('/')) return `it holds a repository of its own (${file})`
      const info = await lstat(join(from, file)).catch(() => undefined)
      bytes += info?.size ?? 0
    }
    if (bytes > MAX_SCRATCH_BYTES) return `its untracked files are over ${MAX_SCRATCH_BYTES / 1024 / 1024} MB`
    const dest = join(options.archiveDir, String(input.issue), String(input.attempt), 'worktree')
    try {
      for (const file of files) {
        await mkdir(dirname(join(dest, file)), { recursive: true })
        await cp(join(from, file), join(dest, file), { verbatimSymlinks: true })
      }
    } catch (cause) {
      return `its untracked files could not be archived: ${String(cause)}`
    }
    return undefined
  }

  async function remove(input: WorktreeRemovalInput): Promise<WorktreeRemoval> {
    const { repo, branch, shipped } = input
    // A record of a tree that is gone would be taken for the attempt's worktree, or keep its branch checked out.
    await forget(repo, input.path, await find(repo, branch, input.path))
    const path = await find(repo, branch, input.path)
    if (path === null && input.path !== null && existsSync(input.path)) {
      if (!(await isTop(input.path))) {
        return { kept: 'git no longer lists this worktree, and its directory is still there', path: input.path }
      }
    }
    let scratch: string[] = []
    if (path) {
      await restoreDeleted(path)
      await clearBuildOutput(path)
      const status = (await gitIn(path, 'status', '--porcelain')) ?? ''
      const changes = status.split('\n').filter(Boolean)
      const tracked = changes.filter((line) => !line.startsWith('??'))
      if (tracked.length > 0) {
        const shown = tracked.slice(0, 3).map((line) => line.replace(/^\s*\S+\s+/, ''))
        const more = tracked.length > 3 ? `, +${tracked.length - 3} more` : ''
        return { kept: `it has uncommitted changes to tracked files (${shown.join(', ')}${more})`, path }
      }
      if (changes.length > 0) {
        scratch = ((await gitIn(path, 'ls-files', '-z', '--others', '--exclude-standard')) ?? '')
          .split('\0')
          .filter(Boolean)
        if (scratch.length === 0) return { kept: 'it has uncommitted changes', path }
      }
    }
    // A failed fetch checks against the base the last one left, which holds no more than origin's does now.
    if (!input.fetched) await gitIn(repo, 'fetch', '-q', 'origin')
    const base = await originDefault(repo)
    if (!base) return { kept: `${repo} has no origin default branch to check it against`, path }
    const answered = timeouts
    // The tree's own HEAD counts as much as the branch: a detached lead's commits sit on no branch.
    const safe = async (at: string, ref: string) =>
      (await refOnBase(gitIn, at, ref, base)) || (await shippedHolds(gitIn, at, ref, base, shipped))
    if (!((await safe(repo, `refs/heads/${branch}`)) && (path === null || (await safe(path, 'HEAD'))))) {
      // a check cut off says nothing about the commits: the next sweep asks again
      const unlanded = timeouts === answered ? ({ unlanded: true } as const) : {}
      return { kept: `its commits are not on ${base}`, path, ...unlanded }
    }
    if (path) {
      if (scratch.length > 0) {
        const why = await archiveScratch(scratch, path, input)
        if (why) return { kept: why, path }
      }
      // Forced only for the untracked files just archived: tracked changes were refused above.
      const args = scratch.length > 0 ? ['--force', path] : [path]
      if ((await removeTree(repo, ...args)) === undefined) return { kept: 'git worktree remove refused', path }
    }
    await gitIn(repo, 'branch', '-D', branch)
    return { removed: true }
  }

  async function refresh(repo: string): Promise<string | null> {
    await gitIn(repo, 'fetch', '-q', 'origin')
    const base = await originDefault(repo)
    return base ? ((await gitIn(repo, 'rev-parse', '-q', '--verify', base)) ?? null) : null
  }

  const tips = async (input: { path: string; branch: string }): Promise<string | null> =>
    (await gitIn(input.path, 'rev-parse', 'HEAD', `refs/heads/${input.branch}`))?.replaceAll('\n', ' ') ?? null

  /** A listing that fails says so: taking it for "not half made" would hand a lead the half tree. */
  async function isHalfMade(repo: string, path: string): Promise<boolean> {
    const listing = await run([git, '-C', repo, 'worktree', 'list', '--porcelain'], GIT_TIMEOUT_MS, 'git worktree list')
    return listing.split('\n\n').some((block) => {
      const lines = block.split('\n')
      const at = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length)
      return (
        !!at && (at === path || realTreePath(at) === realTreePath(path)) && lines.includes(`locked ${HALF_MADE_LOCK}`)
      )
    })
  }

  /**
   * Takes away a tree nobody has worked in, its branch kept. It is locked as half made before the first file goes, so one
   * cut off part way is cleared again; git itself refuses to remove a tree that lost its `.git` file.
   */
  async function clearTree(repo: string, path: string): Promise<void> {
    await gitIn(repo, 'worktree', 'lock', '--reason', HALF_MADE_LOCK, path)
    await rm(path, { recursive: true, force: true }).catch((cause) => {
      throw new Failed(`the half-made worktree at ${path} could not be cleared (${String(cause)})`)
    })
    await gitIn(repo, 'worktree', 'unlock', path)
    await forget(repo, path)
  }

  /**
   * A dormant lead's worktree, made again at the path it had when something removed it meanwhile: the session resumes by
   * that path. Set up as `create` sets one up (the repo's `wtp` hooks included). Its branch is checked out again (what it
   * committed survives); a branch gone too is cut from the remote's copy of it, else afresh from the base. What was
   * uncommitted in the old tree is gone, and so is anything installed in it beyond the repo's setup. A tree a killed add
   * left half made is no tree: it is made again, and so is one this call could not finish.
   */
  async function remake(input: { repo: string; branch: string; path: string }): Promise<{ restored: boolean }> {
    const { repo, branch, path } = input
    if (await isHalfMade(repo, path)) await clearTree(repo, path)
    else if (existsSync(path) && (await isTop(path))) return { restored: false }
    // git refuses an add at a recorded path, or of a branch a record still has checked out
    await forget(repo, path, await find(repo, branch, null))
    if (existsSync(path)) throw new Failed(`${path} exists and is no worktree: it is left as it is`, 'refused')
    const local = Boolean(await gitIn(repo, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`))
    // A branch that is here needs no network. One that is gone looks at the remote's copy, and a remote that cannot be read
    // is no answer: cutting afresh then would hand the lead a tree without the commits it pushed.
    if (!local) await run([git, '-C', repo, 'fetch', '-q', 'origin'], FETCH_TIMEOUT_MS, 'git fetch origin')
    const pushed = `origin/${branch}`
    const onRemote = !local && Boolean(await gitIn(repo, 'rev-parse', '-q', '--verify', `refs/remotes/${pushed}`))
    const base = onRemote ? pushed : await originDefault(repo)
    if (!base) throw new Failed(`no origin default branch in ${repo}`, 'refused')
    let made: string
    try {
      made = await make(repo, branch, base, local ? 'local' : onRemote ? 'pushed' : 'cut')
    } catch (error) {
      // nothing was at the path: what is there now is this call's, and must not pass for a whole tree next time
      const stuck = await clearTree(repo, path).then(
        () => undefined,
        (cause: unknown) => (cause instanceof Failed ? cause.message : String(cause)),
      )
      if (stuck && error instanceof Failed) throw new Failed(`${error.message}; ${stuck}`, error.kind)
      throw error
    }
    // An add killed after it cut the branch left it tracking the default, where a bare `git push` would go.
    if (local && (await gitIn(repo, 'rev-parse', '--abbrev-ref', `${branch}@{upstream}`)) === base) {
      await gitIn(repo, 'branch', '--unset-upstream', branch)
    }
    // The session resumes by the path it ran in: a tree anywhere else is no use to it.
    if (realTreePath(made) !== realTreePath(path)) {
      await removeTree(repo, '--force', made)
      throw new Failed(`the worktree came back at ${made}, not at ${path}`)
    }
    return { restored: true }
  }

  /** One restore of a path at a time: a second caller would take the running add's lock for a killed one's. */
  const restoring = new Map<string, Promise<{ restored: boolean }>>()

  function restore(input: { repo: string; branch: string; path: string }): Promise<{ restored: boolean }> {
    const running = restoring.get(input.path)
    if (running) return running
    const started = remake(input).finally(() => restoring.delete(input.path))
    restoring.set(input.path, started)
    return started
  }

  const guarded = async <T>(step: () => Promise<T>): Promise<Result<T>> => {
    try {
      return ok(await step())
    } catch (error) {
      if (error instanceof Failed) return err(portError(error.kind, error.message))
      if (error instanceof CannotExecute) return err(portError('gone', error.message))
      throw error
    }
  }
  return {
    create: (input) => guarded(() => create(input)),
    savedWork: (input) => guarded(() => savedWork(input)),
    applySave: (input) => guarded(() => applySave(input.path, input.save)),
    remove: (input) => guarded(() => remove(input)),
    refresh: (repo) => guarded(() => refresh(repo)),
    tips: (input) => guarded(() => tips(input)),
    restore: (input) => guarded(() => restore(input)),
  }
}
