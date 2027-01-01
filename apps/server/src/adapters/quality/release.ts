import { existsSync } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { GREEN_BRANCH } from '@software-factory/contract'
import { condense } from '../../domains/quality/output.ts'
import type { Proof } from '../../domains/quality/ports.ts'
import type { ReleaseRun, ReleaseRunner, ReleaseVersions } from '../../domains/quality/release.ts'
import { passStop } from '../../kernel/pass-stop.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { childEnv, gitIn } from '../process.ts'
import { deployedHolds, originDefault, ownersCheckout, syncCheckout } from './git.ts'
import { targetsOf } from './projects.ts'

const FETCH_TIMEOUT_MS = 90_000
const MAX_PROBLEM_CHARS = 200
const MAX_LOG_CHARS = 3_000
/** A deploy settles for a moment: red checks run once more after this long. */
const VERIFY_AGAIN_S = 60
/** A release makes its directory and then says its process: one with no process for this long died between the two. */
const STARTING_MS = 60_000

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const unreadable = (detail: string) => err(portError('unreadable', detail))

/** A git call that throws (a timeout, no git) is an unreadable repo, never an answer. */
async function asked<T>(read: () => Promise<Result<T, PortError>>): Promise<Result<T, PortError>> {
  try {
    return await read()
  } catch (error) {
    return unreadable(message(error))
  }
}

export function gitReleaseVersions(options: { proof: Proof }): ReleaseVersions {
  const git = async (repo: string, args: string[], timeoutMs?: number) => {
    const signal = passStop()
    return gitIn(repo, args, { ...(signal ? { signal } : {}), ...(timeoutMs ? { timeoutMs } : {}) })
  }
  const failed = (what: string, done: { stderr?: string; exitCode: number }) =>
    unreadable(`${what} failed: ${done.stderr?.trim().slice(-MAX_PROBLEM_CHARS) || done.exitCode}`)

  return {
    refs: ({ repo, tested }) =>
      asked(async () => {
        const fetched = await git(repo, ['fetch', '--quiet', '--prune', 'origin'], FETCH_TIMEOUT_MS)
        if (fetched.exitCode !== 0) return failed('git fetch', fetched)
        const branch = await originDefault(repo, {})
        if (!branch) return unreadable('origin has no default branch')
        const head = await git(repo, ['rev-parse', '--verify', `${branch}^{commit}`])
        if (head.exitCode !== 0) return failed(`git rev-parse ${branch}`, head)
        const newest = head.stdout.trim()
        if (!tested) return ok({ target: newest, head: newest })
        const green = await git(repo, ['rev-parse', '-q', '--verify', `refs/remotes/origin/${GREEN_BRANCH}`])
        return ok({ target: green.exitCode === 0 ? green.stdout.trim() : null, head: newest })
      }),

    live: ({ repo, head, deployPaths }) =>
      asked(async () => {
        const read = await options.proof.run(
          {
            repo,
            makeVerify: false,
            probes: [],
            version: { landedAt: head, ...(deployPaths ? { deployPaths: [...deployPaths] } : {}) },
          },
          passStop() ?? new AbortController().signal,
        )
        if (!read.ok) return read
        const version = read.value.find((check) => check.name === 'deployed version')
        if (version?.deployed) return ok(version.deployed)
        return unreadable(version?.detail ?? read.value[0]?.detail ?? '`make version` gave no answer')
      }),

    ready: ({ repo }) =>
      asked(async () => {
        const signal = passStop()
        const sync = await syncCheckout(repo, signal ? { signal } : {})
        if (sync.state === 'unknown') return unreadable(sync.detail)
        const remote = await originDefault(repo, {})
        if (!remote) return unreadable('origin has no default branch')
        // one that lacks nothing may still be its owner's
        const owners =
          sync.state === 'blocked' ? sync.detail : await ownersCheckout(repo, remote, signal ? { signal } : {})
        return owners ? err(portError('refused', `no release leaves: ${owners}`)) : ok(undefined)
      }),

    holds: ({ repo, at, commit, deployPaths }) =>
      asked(async () => {
        const held = await deployedHolds(repo, at, commit, deployPaths ? { deployPaths } : {})
        if (held.ok) return ok(true)
        return held.lacks ? ok(false) : unreadable(held.detail)
      }),

    addedSql: ({ repo, from, to }) =>
      asked(async () => {
        const diff = ['-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=A', '--no-renames', '-z']
        const added = await git(repo, [...diff, from, to, '--', '*.sql'])
        if (added.exitCode !== 0) return failed('git diff', added)
        const paths = added.stdout.split('\0').filter(Boolean)
        if (paths.length === 0) return ok([])
        // one call for all of them; exit 1: no file has such a line
        const found = await git(repo, ['grep', '-z', '-n', '-E', '-e', '^--[[:space:]]*contract:', to, '--', '*.sql'])
        if (found.exitCode > 1) return failed('git grep', found)
        const first = new Map<string, string>()
        for (const line of found.stdout.split('\n')) {
          const [at = '', number, text = ''] = line.split('\0')
          if (number === '1') first.set(at.slice(to.length + 1), text)
        }
        return ok(paths.map((path) => ({ path, firstLine: first.get(path) ?? '' })))
      }),
  }
}

/**
 * The whole release, so that it goes on when its own deploy restarts the server. The directory is the claim: a second start
 * of the same key finds it and does nothing. Each step leaves its exit code in a file, and `done` says all have.
 */
const SCRIPT = `
dir=$1 factory=$2 project=$3 repo=$4 back=$5 again=$6
shift 6
mkdir "$dir" 2>/dev/null || exit 0
put() { echo "$2" >"$dir/$1.tmp" && mv "$dir/$1.tmp" "$dir/$1"; }
put pid $$
exec >>"$dir/log" 2>&1
locked() { "$factory" deploy-lock --project "$project" -- make -B -C "$repo" "$1"; }
checks() { for target; do make -C "$repo" "$target" || return; done; }
locked deploy
rc=$?
put deploy $rc
if [ $rc -eq 0 ] && [ $# -gt 0 ]; then
  checks "$@" || { sleep "$again"; checks "$@"; }
  rc=$?
  put verify $rc
  if [ $rc -ne 0 ] && [ "$back" = yes ]; then
    locked rollback
    put back $?
  fi
fi
put done 0
`

/** What `make` and the factory's own settings would carry into the repo's recipes; the lock's directory is shared on purpose. */
function releaseEnv(path: string, lockDir: string): Record<string, string> {
  const inherited = Object.entries(childEnv()).filter(([name]) => !/^(?:FACTORY_|MAKE|MFLAGS$)/.test(name))
  return { ...Object.fromEntries(inherited), PATH: path, FACTORY_DEPLOY_LOCK_DIR: lockDir, GIT_TERMINAL_PROMPT: '0' }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

export function detachedReleases(options: {
  /** where each release leaves its steps and its log */
  dir: string
  factoryBin: string
  path: string
  lockDir: string
  verifyAgainS?: number
}): ReleaseRunner {
  const dirOf = (key: string) => join(options.dir, key.replaceAll(/[^A-Za-z0-9._-]/g, '-'))
  const text = (key: string, name: string) => readFile(join(dirOf(key), name), 'utf8')
  const code = async (key: string, name: string) =>
    existsSync(join(dirOf(key), name)) ? Number(await text(key, name)) : null

  return {
    async start({ key, project, repo, verify }) {
      try {
        await mkdir(options.dir, { recursive: true })
        const targets = targetsOf(await readFile(join(repo, 'Makefile'), 'utf8'))
        const back = targets.has('rollback') ? 'yes' : 'no'
        const again = String(options.verifyAgainS ?? VERIFY_AGAIN_S)
        Bun.spawn(
          ['/bin/sh', '-c', SCRIPT, 'release', dirOf(key), options.factoryBin, project, repo, back, again, ...verify],
          {
            cwd: repo,
            env: releaseEnv(options.path, options.lockDir),
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
            detached: true,
          },
        ).unref()
        return ok(undefined)
      } catch (error) {
        return err(portError('refused', message(error)))
      }
    },

    async read(key): Promise<Result<ReleaseRun | 'absent' | 'running' | 'gone', PortError>> {
      try {
        if (!existsSync(dirOf(key))) return ok('absent')
        const pid = await code(key, 'pid')
        const starting = pid === null && Date.now() - (await stat(dirOf(key))).mtimeMs < STARTING_MS
        const ended = pid === null ? !starting : !alive(pid)
        // read after the process: one that ended between the two reads has left its result
        const deploy = existsSync(join(dirOf(key), 'done')) ? await code(key, 'deploy') : null
        if (deploy === null) return ok(ended ? 'gone' : 'running')
        return ok({
          deploy,
          verify: await code(key, 'verify'),
          back: await code(key, 'back'),
          log: condense(await text(key, 'log'), MAX_LOG_CHARS),
        })
      } catch (error) {
        return unreadable(message(error))
      }
    },
  }
}
