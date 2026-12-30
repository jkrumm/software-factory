/**
 * The checkouts of leads on a lead host (`docs/plan/lh/plan.md` "Layout"). The host holds no GitHub credential, so the mini
 * fills a bare hub per repo by push; a lead's clone fetches from the hub and pushes to an out repo of its own, and the
 * mini fetches the attempt's branch from there into the twin. The mini never pushes into an out repo: receive-pack runs
 * the hooks and config of the repo it writes to, on the host and outside the container, and the lead writes both. What
 * goes back to a lead goes through the hub, which it reads only. Repos in the folder borrow each other's objects and name
 * each other by relative paths, which hold on the host and in the container alike.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { LeadCheckout, LeadCheckoutRemoval, LeadCheckouts, Worktree } from '../../domains/leads/ports.ts'
import type { HostLinks } from '../../kernel/host-link.ts'
import { LEAD_HOST_PATHS, LEAD_HOST_ROOT, leadKey } from '../../kernel/lead-layout.ts'
import { repoNameOf } from '../../kernel/repo-name.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import { gitWorktrees, INSTALL_MARKERS, installCommandOf, originDefaultOf } from '../git/worktrees.ts'
import { CannotExecute, EXIT_TIMEOUT, GitTimeout, gitIn, runProcess } from '../process.ts'
import { shq } from './trim.ts'

const HOST_TIMEOUT_MS = 120_000
/** A first push or fetch of a large repo moves its whole history. */
const TRANSFER_TIMEOUT_MS = 600_000
const GIT_TIMEOUT_MS = 30_000
/** A checkout or reset writes a whole tree. */
const TREE_TIMEOUT_MS = 300_000
const INSTALL_TIMEOUT_MS = 600_000
const SSH = 'ssh'
const SSH_OPTIONS = '-o BatchMode=yes -o ConnectTimeout=10'
/** In the twin's git directory: the lockfiles it was last installed from. */
const INSTALLED = 'factory-installed'
const SHA = /^[0-9a-f]{40,64}$/

class Failed extends Error {
  constructor(
    message: string,
    readonly kind: PortError['kind'] = 'gone',
  ) {
    super(message)
  }
}

export interface LeadCheckoutsOptions {
  links: HostLinks
  /** the ssh target of a host by its name; null: no such host takes leads */
  target: (host: string) => string | null
  /** whether a land or deploy request of the attempt runs: its twin then stays where it is */
  requestRuns?: (issue: number, attempt: number) => Promise<boolean>
  ssh?: string
}

/** One call at a time per key: two pushes of one hub, or a fetch beside a remove, would take each other's refs. */
function serialized() {
  const tails = new Map<string, Promise<unknown>>()
  return <T>(key: string, step: () => Promise<T>): Promise<T> => {
    const next = (tails.get(key) ?? Promise.resolve()).then(step, step)
    const tail = next.then(
      () => undefined,
      () => undefined,
    )
    tails.set(key, tail)
    void tail.then(() => tails.get(key) === tail && tails.delete(key))
    return next
  }
}

export function sshLeadCheckouts(options: LeadCheckoutsOptions): LeadCheckouts {
  const requestRuns = options.requestRuns ?? (async () => false)
  const worktrees = gitWorktrees({ wtp: null })
  const attempts = serialized()
  const hubs = serialized()
  const sshCommand = `${shq(options.ssh ?? SSH)} ${SSH_OPTIONS}`

  async function git(repo: string, args: string[], timeoutMs = GIT_TIMEOUT_MS) {
    const done = await gitIn(repo, args, {
      timeoutMs,
      group: true,
      env: { GIT_SSH_COMMAND: sshCommand, GIT_SSH_VARIANT: 'ssh' },
    })
    return { exit: done.exitCode, out: done.stdout.trim(), stderr: done.stderr ?? '' }
  }

  async function must(repo: string, args: string[], timeoutMs?: number): Promise<string> {
    const done = await git(repo, args, timeoutMs)
    if (done.exit !== 0) {
      const cause = scrub(done.stderr).trim().split('\n').at(-1)
      throw new Failed(`git ${args[0]} in ${repo} failed (exit ${done.exit})${cause ? `: ${cause.slice(0, 300)}` : ''}`)
    }
    return done.out
  }

  const rev = async (repo: string, name: string): Promise<string | null> => {
    const done = await git(repo, ['rev-parse', '-q', '--verify', `${name}^{commit}`])
    return done.exit === 0 ? done.out : null
  }

  function targetOf(host: string): string {
    const target = options.target(host)
    if (!target) throw new Failed(`no lead host is named ${host}`, 'refused')
    return target
  }

  /** A script run in the host's lead folder; its exit code other than 0 is a failure with its last line. */
  async function onHost(host: string, lines: readonly string[]): Promise<string> {
    const link = options.links(host)
    if (!link) throw new Failed(`there is no link to lead host ${host}`)
    const root = `"$HOME"/${LEAD_HOST_ROOT}`
    const script = ['set -e', `mkdir -p ${root}`, `cd ${root}`, ...lines].join('\n')
    const ran = await link.run(['sh', '-c', script], HOST_TIMEOUT_MS)
    if (!ran.ok) throw new Failed(ran.error.detail, ran.error.kind)
    if (ran.value.exit !== 0) {
      const cause = scrub(ran.value.stderr).trim().split('\n').at(-1)
      throw new Failed(`lead host ${host} failed (exit ${ran.value.exit})${cause ? `: ${cause.slice(0, 300)}` : ''}`)
    }
    return ran.value.stdout.trim()
  }

  const names = (checkout: LeadCheckout) => {
    const key = leadKey(checkout.issue, checkout.attempt)
    const project = repoNameOf(checkout.repo)
    return {
      key,
      hub: LEAD_HOST_PATHS.hub(project),
      out: LEAD_HOST_PATHS.out(key),
      work: LEAD_HOST_PATHS.work(key),
      start: `refs/factory/starts/${key}`,
      /** in the mini repo: the commit the branch was cut from, kept past a removal for a later open */
      cut: `refs/factory/cuts/${key}`,
      /** what the mini last fetched of the attempt's branch */
      fetched: `refs/factory/leads/${key}`,
      /** what the branch was last moved to from the out repo */
      taken: `refs/factory/taken/${key}`,
      /** in the hub: the branch as the mini gives it back to the lead */
      back: `refs/factory/back/${key}`,
      twin: `${checkout.repo}/.claude/worktrees/${checkout.branch.replaceAll('/', '-')}`,
    }
  }

  const remote = (host: string, path: string) => `${targetOf(host)}:${LEAD_HOST_ROOT}/${path}`

  /** The origin default branch as last fetched; the fetch is the first step of both callers. */
  async function fetchedDefault(repo: string): Promise<{ base: string; main: string; tip: string }> {
    await must(repo, ['fetch', '-q', 'origin'], TRANSFER_TIMEOUT_MS)
    const base = await originDefaultOf(async (dir, ...args) => {
      const done = await git(dir, args)
      return done.exit === 0 ? done.out : undefined
    }, repo)
    if (!base) throw new Failed(`no origin default branch in ${repo}`, 'refused')
    return { base, main: base.slice('origin/'.length), tip: await must(repo, ['rev-parse', base]) }
  }

  /** Puts the default branch and one more ref into the repo's hub on the host, made where it is missing. */
  async function fillHub(checkout: LeadCheckout, main: string, tip: string, ref: string): Promise<void> {
    const { host, repo } = checkout
    const at = names(checkout)
    await hubs(`${host}:${at.hub}`, async () => {
      // Never gc: the clones and out repos borrow these objects, those of a default branch that was rewritten too.
      await onHost(host, [
        `[ -d ${shq(at.hub)} ] || git init -q --bare ${shq(at.hub)}`,
        `git -C ${shq(at.hub)} config gc.auto 0`,
      ])
      const refs = [`+${tip}:refs/heads/${main}`, ref]
      await must(repo, ['push', '-q', '--no-verify', remote(host, at.hub), ...refs], TRANSFER_TIMEOUT_MS)
      await onHost(host, [`git -C ${shq(at.hub)} symbolic-ref HEAD ${shq(`refs/heads/${main}`)}`])
    })
  }

  async function open(checkout: LeadCheckout & { start?: string }): Promise<Worktree> {
    const { host, repo, branch } = checkout
    const at = names(checkout)
    const { base, main, tip } = await fetchedDefault(repo)
    const head = await rev(repo, `refs/heads/${branch}`)
    // the first open says where the branch was cut; a later one finds it moved
    const recorded = await rev(repo, at.cut)
    const cut = recorded ?? checkout.start ?? head ?? tip
    if (!recorded) await must(repo, ['update-ref', at.cut, cut])
    const start = head ?? cut

    await fillHub(checkout, main, tip, `+${start}:${at.start}`)

    // Each is built beside its place and moved there whole. One that is there is never written to again: a lead has had it,
    // and a link it left in place of a file would lead the write anywhere on the host.
    const outNew = `out/${at.key}.new.git`
    const workNew = `work/${at.key}.new`
    const clone = `git -C ${shq(workNew)}`
    // An objects folder is two levels under a bare repo and three under a clone's root.
    await onHost(host, [
      `if [ ! -d ${shq(at.out)} ]; then`,
      `  rm -rf ${shq(outNew)}`,
      `  mkdir -p out`,
      `  git init -q --bare ${shq(outNew)}`,
      `  echo ${shq(`../../../${at.hub}/objects`)} > ${shq(`${outNew}/objects/info/alternates`)}`,
      `  mv ${shq(outNew)} ${shq(at.out)}`,
      `fi`,
      `if [ ! -d ${shq(at.work)} ]; then`,
      `  rm -rf ${shq(workNew)}`,
      `  mkdir -p work`,
      `  git init -q ${shq(workNew)}`,
      `  echo ${shq(`../../../../${at.hub}/objects`)} > ${shq(`${workNew}/.git/objects/info/alternates`)}`,
      // relative to the clone's top, where git resolves a remote's path
      `  ${clone} remote add origin ${shq(`../../${at.hub}`)}`,
      `  ${clone} remote set-url --push origin ${shq(`../../${at.out}`)}`,
      // forced: a rebased branch is no fast-forward
      `  ${clone} config remote.origin.push ${shq(`+refs/heads/${branch}:refs/heads/${branch}`)}`,
      `  ${clone} config push.default current`,
      `  ${clone} fetch -q origin`,
      `  ${clone} remote set-head origin ${shq(main)}`,
      `  ${clone} checkout -q -b ${shq(branch)} ${shq(start)}`,
      `  mv ${shq(workNew)} ${shq(at.work)}`,
      `fi`,
    ])
    if (!head) await must(repo, ['branch', '--no-track', branch, start])
    return { path: at.twin, base, sha: cut }
  }

  /** The branch's commit in the out repo; null: nothing was pushed. A repo that cannot be read throws. */
  async function pushed(checkout: LeadCheckout): Promise<string | null> {
    const at = names(checkout)
    const url = remote(checkout.host, at.out)
    const ref = `refs/heads/${checkout.branch}`
    const listed = await must(checkout.repo, ['ls-remote', url, ref], TRANSFER_TIMEOUT_MS)
    if (!listed) return null
    await must(checkout.repo, ['fetch', '-q', '--no-tags', url, `+${ref}:${at.fetched}`], TRANSFER_TIMEOUT_MS)
    const sha = await rev(checkout.repo, at.fetched)
    if (!sha || !SHA.test(sha)) throw new Failed(`${at.fetched} holds no commit after the fetch`)
    return sha
  }

  /** Moves the branch, and the twin where there is one, to the fetched commit. The twin is not installed here. */
  async function move(checkout: LeadCheckout, sha: string): Promise<void> {
    const { repo, branch } = checkout
    const { twin, taken } = names(checkout)
    if (await requestRuns(checkout.issue, checkout.attempt)) return
    // nothing pushed since the last move: what the mini did with the branch since, a land's rebase, stands
    if ((await rev(repo, taken)) === sha) return
    if (existsSync(join(twin, '.git'))) {
      // a rebase that stopped on a conflict would keep the tree on no branch
      await git(twin, ['rebase', '--abort'])
      await must(twin, ['checkout', '-q', '-f', '-B', branch, sha], TREE_TIMEOUT_MS)
    } else {
      await must(repo, ['update-ref', `refs/heads/${branch}`, sha])
    }
    await must(repo, ['update-ref', taken, sha])
  }

  async function install(twin: string): Promise<void> {
    const present = INSTALL_MARKERS.filter((name) => existsSync(join(twin, name)))
    const command = installCommandOf(present)
    if (!command) return
    const wanted = await must(twin, ['rev-parse', ...present.map((name) => `HEAD:${name}`)])
    const marker = join(await must(twin, ['rev-parse', '--absolute-git-dir']), INSTALLED)
    if (existsSync(marker) && (await Bun.file(marker).text()) === wanted) return
    const done = await runProcess(command, INSTALL_TIMEOUT_MS, { cwd: twin, group: true, stderr: 'capture' })
    if (done.exitCode === EXIT_TIMEOUT) throw new Failed(`${command.join(' ')} in ${twin} did not finish`, 'timeout')
    if (done.exitCode !== 0) {
      const cause = scrub(done.stderr).trim().split('\n').at(-1)
      throw new Failed(`${command.join(' ')} in ${twin} failed (exit ${done.exitCode}): ${cause?.slice(0, 300) ?? ''}`)
    }
    await Bun.write(marker, wanted)
  }

  async function fetchBranch(checkout: LeadCheckout): Promise<{ sha: string | null }> {
    const sha = await take(checkout)
    const { twin } = names(checkout)
    if (sha && existsSync(join(twin, '.git')) && !(await requestRuns(checkout.issue, checkout.attempt))) {
      await install(twin)
    }
    return { sha }
  }

  /** What the lead pushed, brought into the mini's repo; it installs nothing, so a removal does not hang on an install. */
  async function take(checkout: LeadCheckout): Promise<string | null> {
    const sha = await pushed(checkout)
    if (sha) await move(checkout, sha)
    return sha
  }

  async function twin(checkout: LeadCheckout): Promise<{ path: string }> {
    const path = names(checkout).twin
    await fetchBranch(checkout)
    const made = await worktrees.restore({ repo: checkout.repo, branch: checkout.branch, path })
    if (!made.ok) throw new Failed(made.error.detail, made.error.kind)
    if (!(await requestRuns(checkout.issue, checkout.attempt))) await install(path)
    return { path }
  }

  /**
   * The mini's branch and default branch into the hub, for the lead's clone to fetch. Nothing is written to the out repo:
   * the clone pushes there itself, inside the container.
   */
  async function giveBack(checkout: LeadCheckout): Promise<{ ref: string; sha: string }> {
    const { repo, branch } = checkout
    const { back } = names(checkout)
    const { main, tip } = await fetchedDefault(repo)
    const sha = await rev(repo, `refs/heads/${branch}`)
    if (!sha) throw new Failed(`no branch ${branch} in ${repo}`, 'refused')
    await fillHub(checkout, main, tip, `+${sha}:${back}`)
    return { ref: back, sha }
  }

  async function remove(checkout: LeadCheckout): Promise<LeadCheckoutRemoval> {
    const { repo, host, branch } = checkout
    const at = names(checkout)
    if (await requestRuns(checkout.issue, checkout.attempt)) return { kept: 'a land or deploy request of it runs' }
    const there = await onHost(host, [`[ ! -d ${shq(at.work)} ] && [ ! -d ${shq(at.out)} ] || echo there`])
    if (!there) return { removed: true }
    const sha = await take(checkout)
    // The lead can write the config of its clone and its out repo, and git runs commands a config names: their refs, index
    // and files are read through git directories made here, on the host, outside the container. Every ref of both counts, a
    // stash too, against what only the mini wrote (the hub) or holds (the fetched commit): the clone's own remote refs are
    // the lead's to write.
    const left = await onHost(host, [
      `scratch=$(mktemp -d "$PWD/look.XXXXXX")`,
      `trap 'rm -rf "$scratch"' EXIT`,
      `held="$(git -C ${shq(at.hub)} for-each-ref --format='%(objectname)')"${sha ? ` ; held="$held ${sha}"` : ''}`,
      // look <git dir> <name>: a git directory of ours over that one's objects and refs
      `look() {`,
      `  git init -q --bare "$scratch/$2"`,
      `  echo "$1/objects" > "$scratch/$2/objects/info/alternates"`,
      `  cp "$1/HEAD" "$scratch/$2/"`,
      `  cp -R "$1/refs/." "$scratch/$2/refs/"`,
      `  [ ! -f "$1/packed-refs" ] || cp "$1/packed-refs" "$scratch/$2/"`,
      `  git --git-dir="$scratch/$2" rev-list --ignore-missing --all --not $held >> "$scratch/left"`,
      `}`,
      `: > "$scratch/left"`,
      `[ ! -d ${shq(at.out)} ] || look "$PWD"/${shq(at.out)} out`,
      `changes=`,
      `if [ -d ${shq(at.work)} ]; then`,
      `  clone="$PWD"/${shq(at.work)}`,
      `  look "$clone/.git" work`,
      `  cp "$clone/.git/index" "$scratch/work/"`,
      // its own assignment: a status that fails must not read as a clean tree
      `  changes=$(git --git-dir="$scratch/work" --work-tree="$clone" status --porcelain --untracked-files=no --ignore-submodules=all)`,
      `fi`,
      `sort -u "$scratch/left" > "$scratch/commits"`,
      `wc -l < "$scratch/commits"`,
      `[ -z "$changes" ] && echo clean || echo changed`,
    ])
    const [commits, tree] = left.split('\n').map((line) => line.trim())
    if (commits !== '0') return { kept: `it holds ${commits} commits the mini has not fetched` }
    if (tree !== 'clean') return { kept: 'its clone has uncommitted changes to tracked files' }
    await onHost(host, [
      `rm -rf ${shq(at.work)} ${shq(at.out)}`,
      `if [ -d ${shq(at.hub)} ]; then`,
      `  git -C ${shq(at.hub)} update-ref -d ${shq(at.start)}`,
      `  git -C ${shq(at.hub)} update-ref -d ${shq(at.back)}`,
      `fi`,
    ])
    await git(repo, ['update-ref', '-d', at.taken])
    // the tracking ref goes once the branch holds what it held
    if (sha && (await rev(repo, `refs/heads/${branch}`)) === sha) await git(repo, ['update-ref', '-d', at.fetched])
    return { removed: true }
  }

  const guarded = async <T>(checkout: LeadCheckout, step: () => Promise<T>): Promise<Result<T>> => {
    try {
      return ok(await attempts(leadKey(checkout.issue, checkout.attempt), step))
    } catch (error) {
      if (error instanceof Failed) return err(portError(error.kind, error.message))
      if (error instanceof GitTimeout) return err(portError('timeout', error.message))
      if (error instanceof CannotExecute) return err(portError('gone', error.message))
      throw error
    }
  }

  return {
    open: (checkout) => guarded(checkout, () => open(checkout)),
    fetchBranch: (checkout) => guarded(checkout, () => fetchBranch(checkout)),
    twin: (checkout) => guarded(checkout, () => twin(checkout)),
    giveBack: (checkout) => guarded(checkout, () => giveBack(checkout)),
    remove: (checkout) => guarded(checkout, () => remove(checkout)),
  }
}
