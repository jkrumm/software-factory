import { batchCheck, shipCheck, type BatchJudge } from '../../domains/quality/batch-proof.ts'
import type { Ci, Proof, ProofInput } from '../../domains/quality/ports.ts'
import { condense } from '../../domains/quality/output.ts'
import type { CiState } from '../../domains/quality/evidence.ts'
import { type Check, ciCheck, NO_VERSION_TARGET, type UnreadCode } from '../../domains/quality/watch.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { type CheckoutSync, deployedHolds, inScratchWorktree, syncCheckout } from './git.ts'
import { CannotExecute, childEnv, EXIT_STOPPED, EXIT_TIMEOUT, type Run, runProcess } from '../process.ts'

const MAKE_TIMEOUT_MS = 10 * 60_000
const VERSION_TIMEOUT_MS = 30_000
const PROBE_TIMEOUT_MS = 15_000
/** How long a CI that was not read waits before it is read once more: a run may not have been visible yet. */
const CI_RETRY_MS = 60_000
/** What of a check's output is kept: the failing part (`condense`), and for `make version` the end of a short output. */
const MAX_DETAIL_CHARS = 1_500

const tail = (text: string): string => (text.length > MAX_DETAIL_CHARS ? `…${text.slice(-MAX_DETAIL_CHARS)}` : text)

/** Waits `ms`, or less when the server stops: the caller reads `signal` after. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })

const SHA = /^[0-9a-f]{7,64}$/
const STDERR_MARK = '\n--stderr--\n'
/**
 * make's own top-level line for a target it does not have (or no Makefile at all), read under `LC_ALL=C`: `make: *** …`,
 * never a sub-make's `make[1]: *** …`, and never with the `Error` line a recipe that failed is followed by.
 */
const NO_VERSION_RULE =
  /^make: \*\*\* (?:No rule to make target\s+[`'‘"]version['’"]|No targets specified and no makefile found)/im
const RECIPE_FAILED = /^make: \*\*\* \[.*\] Error/m
/**
 * stdout is what `make version` prints and nothing else; stderr is caught by the shell through the pipe and shown, with
 * a marker, only when it failed. Started as a top-level make whatever started this server: an inherited MAKELEVEL
 * prefixes its lines `make[n]:`, and MAKEFLAGS could carry `-n`.
 */
const VERSION_SCRIPT = `unset MAKELEVEL MAKEFLAGS MFLAGS MAKEOVERRIDES MAKE_TERMOUT MAKE_TERMERR\nexec 3>&1
err=$(make --no-print-directory -s -C "$1" version 2>&1 1>&3 3>&-)
st=$?
if [ "$st" -ne 0 ]; then printf '%s' '${STDERR_MARK}'; printf '%s' "$err" | tail -c ${MAX_DETAIL_CHARS}; fi
exit "$st"`

/**
 * Verify: `make version` (the deployed commit, which must hold where the work landed), `make verify` in the repo, and an
 * HTTP GET per probe. Every check runs, the version check red or not, so the lead sees every signal. The only write to
 * the checkout is the first step: `syncCheckout` fast-forwards it to `origin/<default>` so that `make` reads what was
 * merged. A checkout it may not move (another branch, a tracked change, diverged) is the owner's and stays as it is:
 * `make version` and `make verify` then run in a throwaway worktree of `origin/<default>`, and only when that cannot
 * be made is the checkout a `blocked` check.
 */
export class MakeAndProbes implements Proof {
  constructor(
    private readonly options: {
      run?: Run
      sync?: (repo: string, signal: AbortSignal, base?: string) => Promise<CheckoutSync>
      fetch?: typeof fetch
      /** the wait before a CI that was not read is read again; tests make it instant */
      wait?: (ms: number, signal: AbortSignal) => Promise<void>
      /** GitHub's CI, for a project that ships by pull request; without it that check is left out */
      ci?: Ci
      /** what the full runs say of a commit, for a project with a `batch` rule */
      batches?: BatchJudge
    } = {},
  ) {}

  async run(input: ProofInput, signal: AbortSignal): Promise<Result<Check[]>> {
    const { repo, makeVerify, makeTargets = [], version, probes, ci, base } = input
    const sync = makeVerify || makeTargets.length > 0 || version ? await this.sync(repo, signal, base) : undefined
    const [ciChecks, checks] = await Promise.all([
      this.ci(repo, ci, base, signal),
      Promise.all(probes.map((probe) => this.probe(probe, signal))),
    ])
    if (signal.aborted) return err(portError('gone', 'the server is stopping'))
    if (sync?.state === 'blocked') {
      // The checkout is the owner's and is never touched: the shipped commit is read in a throwaway worktree of it.
      const { ref } = sync
      const scratch = ref
        ? await inScratchWorktree(repo, ref, (tree) => this.checks(tree, repo, input, signal), {
            run: this.options.run,
            signal,
          })
        : undefined
      if (signal.aborted) return err(portError('gone', 'the server is stopping'))
      if (!scratch)
        return ok([{ name: 'checkout', ok: false, blocked: true, detail: sync.detail }, ...ciChecks, ...checks])
      const held: Check = { name: 'checkout', ok: true, detail: `${sync.detail}; read in a scratch worktree of ${ref}` }
      return ok([held, ...scratch, ...ciChecks, ...checks])
    }
    const advanced: Check[] = sync?.state === 'advanced' ? [{ name: 'checkout', ok: true, detail: sync.detail }] : []
    const here = await this.checks(repo, repo, input, signal)
    // A check the server killed on its way down says nothing about production: the next server asks again.
    if (signal.aborted) return err(portError('gone', 'the server is stopping'))
    return ok([...advanced, ...here, ...ciChecks, ...checks])
  }

  /** `make version` and `make verify` in `tree`; git questions (does the deployed commit hold where it landed) go to `repo`. */
  private async checks(
    tree: string,
    repo: string,
    { makeVerify, makeTargets = [], version }: ProofInput,
    signal: AbortSignal,
  ): Promise<Check[]> {
    const deployed = version ? [await this.version(tree, repo, version, signal)] : []
    const verify: Check[] = []
    for (const target of [...(makeVerify ? ['verify'] : []), ...makeTargets])
      verify.push(await this.makeVerify(tree, target, signal))
    return [...deployed, ...verify]
  }

  /**
   * The default branch's CI for the exact landed commit. A CI that cannot be read is no hold on the watch: it passes with
   * the reason as its detail (the ship recorded it the same way) and marked `unread` with a code (`UnreadCode`), so a
   * missing token never stops a project's Issues. An unread one is read once more after `CI_RETRY_MS` before it stays so.
   */
  private async ci(
    repo: string,
    input: ProofInput['ci'],
    base: string | undefined,
    signal: AbortSignal,
  ): Promise<Check[]> {
    if (!input || !this.options.ci) return []
    const first = await this.readCi(repo, input, base)
    if (!first.unread) return [first]
    // A read that failed, or a commit whose run was not visible yet, is asked once more before it counts as unread.
    await (this.options.wait ?? pause)(CI_RETRY_MS, signal)
    if (signal.aborted) return [first]
    return [await this.readCi(repo, input, base)]
  }

  private async readCi(repo: string, input: NonNullable<ProofInput['ci']>, base?: string): Promise<Check> {
    const ci = this.options.ci
    if (!ci) throw new Error('readCi is called with a CI port')
    const { batches } = this.options
    if (input.batch && batches) return this.batchedCi({ ci, batches, repo, input, batch: input.batch, base })
    const sha = input.mergedSha ?? input.landedAt
    const head = input.head
    const read = await ci.ofCommit({ repo, sha, ...(head ? { head: head.sha } : {}) })
    return this.judgeCi(ci, repo, input, read, base)
  }

  /** The check by the commit's own CI. */
  private async judgeCi(
    ci: Ci,
    repo: string,
    input: NonNullable<ProofInput['ci']>,
    read: Result<CiState>,
    base: string | undefined,
  ): Promise<Check> {
    const sha = input.mergedSha ?? input.landedAt
    const head = input.head
    if (!read.ok) {
      const unreadCode: UnreadCode = read.error.detail === 'no token' ? 'no_token' : 'read_error'
      return { name: 'ci', ok: true, unread: true, unreadCode, detail: `CI was not read: ${read.error.detail}` }
    }
    // Only a red asks further. One a later commit has cleared is gone; else it is compared with the commit before it: the
    // same check red there was not this change's. A later commit that cannot be read leaves the red as it is.
    const red = read.value.status === 'red'
    const cleared = red ? await ci.clearedBy({ repo, sha, ...(base ? { base } : {}) }) : null
    const clearedBy = cleared?.ok ? cleared.value : null
    const parent = red && !clearedBy ? await ci.ofParent({ repo, sha }) : null
    const asked = {
      sha,
      mergedAt: input.mergedAt ? new Date(input.mergedAt) : null,
      now: new Date(input.now),
      parent: parent?.ok ? parent.value : null,
      clearedBy,
      head,
    }
    const check = ciCheck(read.value, asked)
    if (check.unreadCode !== 'no_run') return check
    // No run for this commit (one concurrency group can leave a burst of pushes without): a later commit that contains it
    // and has a green run stands in, as a later commit stands in for a red. A search that fails leaves it unread.
    const covered = await ci.coveredBy({ repo, sha, ...(base ? { base } : {}) })
    return covered.ok && covered.value ? ciCheck(read.value, { ...asked, coveredBy: covered.value }) : check
  }

  /**
   * The check where the project has a `batch` rule. Two things are judged, each once, and the worse answer stands: what
   * the commit has of its own (never a full run's jobs, which are not all its own), and the full runs for each landing of
   * the ship that has no green CI of its own or that a full run tested. Full runs that cannot be read pass nothing
   * but a single commit with a green CI.
   */
  private async batchedCi(args: {
    ci: Ci
    batches: BatchJudge
    repo: string
    input: NonNullable<ProofInput['ci']>
    batch: NonNullable<NonNullable<ProofInput['ci']>['batch']>
    base: string | undefined
  }): Promise<Check> {
    const { ci, batches, repo, input, base } = args
    const { afterMs, workflow, paths, commits = [] } = args.batch
    const sha = input.mergedSha ?? input.landedAt
    const head = input.head
    const has = (read: Result<CiState>) => read.ok && read.value.status !== 'missing' && read.value.byHead?.shown !== 0
    const isGreen = (read: Result<CiState>) => has(read) && read.ok && read.value.status === 'green'
    const read = await ci.ofCommit({ repo, sha, ownOnly: true, ...(head ? { head: head.sha } : {}) })
    const own = has(read) ? await this.judgeCi(ci, repo, input, read, base) : null
    const asked = await batches.of({ repo, sha, also: commits, workflow, paths, ...(base ? { base } : {}) })
    const when = { since: input.mergedAt ? new Date(input.mergedAt) : null, now: new Date(input.now), afterMs }

    let batch: Check | null = null
    const reads = [read]
    if (!asked.ok) {
      if (commits.every((commit) => sha.startsWith(commit))) {
        // green with a full run's jobs in it, if one tested this commit: nothing of it is left unproven
        const whole = await ci.ofCommit({ repo, sha, ...(head ? { head: head.sha } : {}) })
        if (whole.ok && whole.value.status === 'green') return this.judgeCi(ci, repo, input, whole, base)
      }
      const words = `the full runs were not read: ${asked.error.detail}`
      batch = batchCheck({ state: 'waiting', ran: false, words }, { ...when, sha })
    } else if (asked.value) {
      const needing = []
      for (const landing of asked.value) {
        const theirs = landing.sha === sha ? read : await ci.ofCommit({ repo, sha: landing.sha, ownOnly: true })
        reads.push(theirs)
        const green = landing.sha === sha ? own?.ok === true : isGreen(theirs)
        if (!green || landing.tested) needing.push(landing)
      }
      if (needing.length > 0) batch = shipCheck(needing, when)
    }

    // The worse answer first: a red the batch names this ship for, then the commit's own red or unfinished CI, then a
    // wait of the batch. A CI that could not be read is no CI, so no pass stands over it.
    if (batch && !batch.ok && !batch.blocked && !batch.inherited) return batch
    if (own && !own.ok && !own.inherited) return own
    const unread = reads.find((one) => !one.ok)
    if (unread && (!batch || batch.ok || batch.inherited)) return this.judgeCi(ci, repo, input, unread, base)
    // no batch to answer: a ship on another base, or a commit its own CI proves
    return batch ?? own ?? this.judgeCi(ci, repo, input, read, base)
  }

  private async sync(repo: string, signal: AbortSignal, base?: string): Promise<CheckoutSync> {
    try {
      if (this.options.sync) return await this.options.sync(repo, signal, base)
      return await syncCheckout(repo, { run: this.options.run, signal, ...(base ? { base } : {}) })
    } catch (error) {
      // A git that timed out cannot say whether the tree is the shipped one: blocked, looked at again, and the probes still report.
      return { state: 'blocked', detail: `${repo}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  private async version(
    tree: string,
    repo: string,
    version: NonNullable<ProofInput['version']>,
    signal: AbortSignal,
  ): Promise<Check> {
    const name = 'deployed version'
    const red = (detail: string): Check => ({ name, ok: false, detail })
    if ('problem' in version) return red(version.problem)
    const run = this.options.run ?? runProcess
    try {
      // Always run it: a read of the Makefile cannot see a target an include built by variable names, and only make knows it has none.
      const done = await run(['sh', '-c', VERSION_SCRIPT, 'sh', tree], VERSION_TIMEOUT_MS, {
        env: childEnv({
          GIT_TERMINAL_PROMPT: '0',
          LC_ALL: 'C',
          FACTORY_COMMITS: [...new Set([...(version.commits ?? []), version.landedAt])].join(' '),
        }),
        group: true,
        signal,
      })
      if (done.exitCode === EXIT_TIMEOUT) return red(`make version did not finish in ${VERSION_TIMEOUT_MS / 1000} s`)
      if (done.exitCode === EXIT_STOPPED) return red('the server is stopping')
      if (done.exitCode !== 0) {
        const [printed = '', stderr = ''] = done.stdout.split(STDERR_MARK)
        if (NO_VERSION_RULE.test(stderr) && !RECIPE_FAILED.test(stderr)) return red(NO_VERSION_TARGET)
        const said = [
          printed.trim() && `stdout: ${tail(printed.trim())}`,
          stderr.trim() && `stderr: ${tail(stderr.trim())}`,
        ].filter(Boolean)
        return red(`make version exit ${done.exitCode}${said.length > 0 ? `: ${said.join(' / ')}` : ''}`)
      }
      const printed = done.stdout.trim()
      if (!SHA.test(printed))
        return red(`make version printed ${JSON.stringify(tail(printed))}: one line, the deployed commit sha`)
      return {
        name,
        ...(await deployedHolds(repo, printed, version.landedAt, {
          run: this.options.run,
          signal,
          deployPaths: version.deployPaths,
        })),
      }
    } catch (error) {
      // Neither make nor git failing to answer is a retry: the lead is told, with the other checks beside it.
      return red(error instanceof Error ? error.message : String(error))
    }
  }

  private async makeVerify(repo: string, target: string, signal: AbortSignal): Promise<Check> {
    const run = this.options.run ?? runProcess
    const name = `make ${target}`
    try {
      // Its own group: a kill reaches the recipes `make` started, not `make` alone.
      const done = await run(['sh', '-c', 'exec make -C "$1" "$2" 2>&1', 'sh', repo, target], MAKE_TIMEOUT_MS, {
        env: childEnv({ GIT_TERMINAL_PROMPT: '0' }),
        group: true,
        signal,
      })
      if (done.exitCode === EXIT_TIMEOUT)
        return { name, ok: false, detail: `did not finish in ${MAKE_TIMEOUT_MS / 1000} s` }
      return {
        name,
        ok: done.exitCode === 0,
        detail: `exit ${done.exitCode}: ${condense(done.stdout.trim(), MAX_DETAIL_CHARS)}`,
      }
    } catch (error) {
      if (error instanceof CannotExecute) return { name, ok: false, detail: error.message }
      throw error
    }
  }

  private async probe({ name, http, expect }: ProofInput['probes'][number], signal: AbortSignal): Promise<Check> {
    try {
      // A redirect is an answer, and the project says which one it wants.
      const response = await (this.options.fetch ?? fetch)(http, {
        redirect: 'manual',
        signal: AbortSignal.any([AbortSignal.timeout(PROBE_TIMEOUT_MS), signal]),
      })
      await response.body?.cancel()
      return { name, ok: response.status === expect, detail: `HTTP ${response.status}, expected ${expect}` }
    } catch (error) {
      return { name, ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }
}
