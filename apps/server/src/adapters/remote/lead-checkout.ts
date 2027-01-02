/**
 * The checkouts of leads on a lead host (`docs/plan/lh/plan.md` "Layout"). The host holds no GitHub credential, so the mini
 * fills a bare hub per repo by push; a lead's clone fetches from the hub and pushes to an out repo of its own, and the
 * mini fetches the attempt's branch from there into the twin. The mini never pushes into an out repo: receive-pack runs
 * the hooks and config of the repo it writes to, on the host and outside the container, and the lead writes both. What
 * goes back to a lead goes through the hub, which it reads only. Repos in the folder borrow each other's objects and name
 * each other by relative paths, which hold on the host and in the container alike.
 */
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { parseSpool, spoolFileName } from '@software-factory/contract/spool'
import type {
  LeadCheckout,
  LeadCheckoutRemoval,
  LeadCheckouts,
  LeadRefs,
  LeadSaves,
  LeadStepTwins,
  RepoVisibility,
  Worktree,
} from '../../domains/leads/ports.ts'
import type { HostLinks } from '../../kernel/host-link.ts'
import {
  LEAD_HOST_PATHS,
  LEAD_HOST_ROOT,
  LEAD_REF_NOTE,
  leadKey,
  leadLateRef,
  leadSaveRef,
  leadStepRef,
} from '../../kernel/lead-layout.ts'
import { repoNameOf } from '../../kernel/repo-name.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { serialized } from '../../kernel/serialized.ts'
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
/** What one step may give back, as `factory slot run` bounds it on a step host. */
const MAX_RETURN_BYTES = 500 * 1024 * 1024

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
  /**
   * Whether a request of the attempt runs. `branch`: a land or a deploy, whose twin then stays where it is; `any`: a
   * step too, which keeps the checkout from being removed.
   */
  requestRuns?: (issue: number, attempt: number, what: 'branch' | 'any') => Promise<boolean>
  ssh?: string
}

/** What a repo without a reference checkout says to the lead that looks for it. */
const refNote = (name: string, visibility: Exclude<RepoVisibility, 'public'>): string =>
  [
    visibility === 'private' ? `${name} is private` : `Whether ${name} is public could not be read`,
    ': no checkout of it is here, it stays on the mini. A lead of this repo works in its own checkout; other work that',
    ' needs it moves there: factory lead to-mini <issue> --attempt <n> --reason <why>',
  ].join('')

/** A project folder of Claude Code: one path part, never a dot name. */
const PROJECT_FOLDER = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/

/** Removes whatever is no regular file or folder: the host's files are a lead's to write, a link among them too. */
async function onlyFiles(dir: string): Promise<void> {
  for (const name of await readdir(dir)) {
    const path = join(dir, name)
    const info = await lstat(path)
    if (info.isDirectory()) await onlyFiles(path)
    else if (!info.isFile()) await rm(path, { force: true })
  }
}

export function sshLeadCheckouts(options: LeadCheckoutsOptions): LeadCheckouts & LeadRefs & LeadStepTwins & LeadSaves {
  const requestRuns = options.requestRuns ?? (async () => false)
  const worktrees = gitWorktrees({ wtp: null })
  // two pushes of one hub, or a fetch beside a remove, would take each other's refs
  const attempts = serialized()
  const hubs = serialized()
  const sshCommand = `${shq(options.ssh ?? SSH)} ${SSH_OPTIONS}`

  async function git(repo: string, args: string[], timeoutMs = GIT_TIMEOUT_MS, env: Record<string, string> = {}) {
    const done = await gitIn(repo, args, {
      timeoutMs,
      group: true,
      env: { GIT_SSH_COMMAND: sshCommand, GIT_SSH_VARIANT: 'ssh', ...env },
    })
    return { exit: done.exitCode, out: done.stdout.trim(), stderr: done.stderr ?? '' }
  }

  async function must(repo: string, args: string[], timeoutMs?: number, env?: Record<string, string>): Promise<string> {
    const done = await git(repo, args, timeoutMs, env)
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
      /** in the hub: the earlier attempt's save a new clone applies */
      startSave: `refs/factory/start-saves/${key}`,
      save: leadSaveRef(key),
      /** in the mini repo: the commit the branch was cut from, kept past a removal for a later open */
      cut: `refs/factory/cuts/${key}`,
      /** what the mini last fetched of the attempt's branch */
      fetched: `refs/factory/leads/${key}`,
      /** what the branch was last moved to from the out repo */
      taken: `refs/factory/taken/${key}`,
      /** in the hub: the branch as the mini gives it back to the lead */
      back: `refs/factory/back/${key}`,
      /** in the out repo: the lead's snapshot for a step; in the mini repo: what was last fetched of it */
      step: leadStepRef(key),
      stepFetched: `refs/factory/lead-steps/${key}`,
      /** in the hub: the files of the attempt's last step, as a commit of them alone */
      returned: `refs/factory/step-returns/${key}`,
      twin: `${checkout.repo}/.claude/worktrees/${checkout.branch.replaceAll('/', '-')}`,
      stepTwin: `${checkout.repo}/.claude/worktrees/${checkout.branch.replaceAll('/', '-')}-steps`,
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
  async function fillHub(
    { host, repo }: { host: string; repo: string },
    main: string,
    tip: string,
    ...also: string[]
  ): Promise<void> {
    const at = { hub: LEAD_HOST_PATHS.hub(repoNameOf(repo)) }
    await hubs(`${host}:${at.hub}`, async () => {
      // Never gc: the clones and out repos borrow these objects, those of a default branch that was rewritten too.
      await onHost(host, [
        `[ -d ${shq(at.hub)} ] || git init -q --bare ${shq(at.hub)}`,
        `git -C ${shq(at.hub)} config gc.auto 0`,
      ])
      const refs = [`+${tip}:refs/heads/${main}`, ...also]
      await must(repo, ['push', '-q', '--no-verify', remote(host, at.hub), ...refs], TRANSFER_TIMEOUT_MS)
      await onHost(host, [`git -C ${shq(at.hub)} symbolic-ref HEAD ${shq(`refs/heads/${main}`)}`])
    })
  }

  async function open(checkout: LeadCheckout & { start?: string; save?: string }): Promise<Worktree> {
    const { host, repo, branch, save } = checkout
    const at = names(checkout)
    const { base, main, tip } = await fetchedDefault(repo)
    const head = await rev(repo, `refs/heads/${branch}`)
    // the first open says where the branch was cut; a later one finds it moved
    const recorded = await rev(repo, at.cut)
    const cut = recorded ?? checkout.start ?? head ?? tip
    if (!recorded) await must(repo, ['update-ref', at.cut, cut])
    const start = head ?? cut

    await fillHub(checkout, main, tip, `+${start}:${at.start}`, ...(save ? [`+${save}:${at.startSave}`] : []))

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
      // a local default branch a lead's commands can name; a symref, so it follows each fetch
      `  ${clone} symbolic-ref ${shq(`refs/heads/${main}`)} ${shq(`refs/remotes/origin/${main}`)}`,
      `  ${clone} checkout -q -b ${shq(branch)} ${shq(start)}`,
      // as `applySave` on the mini: the save's own change, uncommitted, with conflict markers where it met later commits
      ...(save
        ? [
            `  ${clone} fetch -q origin ${shq(at.startSave)}`,
            `  if ! ${clone} diff --quiet 'FETCH_HEAD^' FETCH_HEAD; then`,
            `    ${clone} cherry-pick -n FETCH_HEAD || [ -n "$(${clone} ls-files --unmerged)" ]`,
            `    ${clone} reset -q`,
            `  fi`,
          ]
        : []),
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
    if (await requestRuns(checkout.issue, checkout.attempt, 'branch')) return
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
    if (sha && existsSync(join(twin, '.git')) && !(await requestRuns(checkout.issue, checkout.attempt, 'branch'))) {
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

  /** The save ref of the out repo, fetched into the mini's repo; null: the lead saved nothing. */
  async function takeSave(checkout: LeadCheckout): Promise<string | null> {
    const at = names(checkout)
    // a removed checkout has no out repo, and what it saved was fetched first
    if (!(await onHost(checkout.host, [`[ ! -d ${shq(at.out)} ] || echo there`]))) return null
    const url = remote(checkout.host, at.out)
    if (!(await must(checkout.repo, ['ls-remote', url, at.save], TRANSFER_TIMEOUT_MS))) return null
    await must(checkout.repo, ['fetch', '-q', '--no-tags', url, `+${at.save}:${at.save}`], TRANSFER_TIMEOUT_MS)
    return rev(checkout.repo, at.save)
  }

  /** The out repo's save as the late ref, unless the mini holds that very save already; null: nothing newer. */
  async function takeLateSave(checkout: LeadCheckout): Promise<string | null> {
    const at = names(checkout)
    if (!(await onHost(checkout.host, [`[ ! -d ${shq(at.out)} ] || echo there`]))) return null
    const url = remote(checkout.host, at.out)
    const listed = await must(checkout.repo, ['ls-remote', url, at.save], TRANSFER_TIMEOUT_MS)
    const sha = listed.split(/\s/)[0]
    if (!sha || sha === (await rev(checkout.repo, at.save))) return null
    const late = leadLateRef(at.key)
    await must(checkout.repo, ['fetch', '-q', '--no-tags', url, `+${at.save}:${late}`], TRANSFER_TIMEOUT_MS)
    return rev(checkout.repo, late)
  }

  async function copyTranscripts(checkout: LeadCheckout, projects: readonly string[], into: string): Promise<void> {
    const link = options.links(checkout.host)
    if (!link) throw new Failed(`there is no link to lead host ${checkout.host}`)
    for (const project of projects) {
      if (!PROJECT_FOLDER.test(project)) continue
      const from = `${LEAD_HOST_PATHS.projects}/${project}`
      if (!(await onHost(checkout.host, [`[ ! -d ${shq(from)} ] || echo there`]))) continue
      // Beside its place and swapped in whole: nothing is unpacked over what an earlier copy left.
      const incoming = join(into, `.incoming-${project}`)
      await rm(incoming, { recursive: true, force: true })
      await mkdir(incoming, { recursive: true, mode: 0o700 })
      const copied = await link.copy(`${LEAD_HOST_ROOT}/${from}`, incoming, 'from_host', TRANSFER_TIMEOUT_MS)
      // never `refused`, as the link words a failed copy: a finalize reads that as "nothing to fetch" and goes on
      if (!copied.ok) throw new Failed(copied.error.detail, 'gone')
      await onlyFiles(incoming)
      await rm(join(into, project), { recursive: true, force: true })
      await rename(incoming, join(into, project))
    }
  }

  async function forget({ repo, issue, attempts: count }: { repo: string; issue: number; attempts: number }) {
    for (let attempt = 1; attempt <= count; attempt++) {
      const key = leadKey(issue, attempt)
      // deleting a ref that is not there is no failure
      await must(repo, ['update-ref', '-d', leadSaveRef(key)])
      await must(repo, ['update-ref', '-d', leadLateRef(key)])
      await must(repo, ['update-ref', '-d', `refs/factory/lead-steps/${key}`])
    }
  }

  async function twin(checkout: LeadCheckout): Promise<{ path: string; head: string }> {
    const { twin: path, out } = names(checkout)
    // `remove` took the out repo once the mini held all of it: the branch here is then the whole of it
    if (await onHost(checkout.host, [`[ ! -d ${shq(out)} ] || echo there`])) await fetchBranch(checkout)
    const made = await worktrees.restore({ repo: checkout.repo, branch: checkout.branch, path })
    if (!made.ok) throw new Failed(made.error.detail, made.error.kind)
    if (!(await requestRuns(checkout.issue, checkout.attempt, 'branch'))) await install(path)
    return { path, head: await must(checkout.repo, ['rev-parse', `refs/heads/${checkout.branch}`]) }
  }

  /** the tree of the mini's branch alone: nothing is fetched, moved or installed */
  async function twinThere(checkout: LeadCheckout): Promise<string> {
    const { twin: path } = names(checkout)
    if (existsSync(join(path, '.git'))) return path
    // `worktrees.restore` would fetch, cut a branch that is gone and install the repo
    if (!(await rev(checkout.repo, `refs/heads/${checkout.branch}`))) {
      throw new Failed(`no branch ${checkout.branch} in ${checkout.repo}`, 'gone')
    }
    // forced: a tree removed by hand is still registered
    await must(checkout.repo, ['worktree', 'add', '-q', '-f', path, checkout.branch], TREE_TIMEOUT_MS)
    return path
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

  async function stepTwin(checkout: LeadCheckout, sha: string): Promise<{ path: string }> {
    const { repo, host } = checkout
    const at = names(checkout)
    // By commit, not by the ref: every step of the attempt pushes over that one ref, and steps are asked for at once.
    // A host whose sshd drops GIT_PROTOCOL speaks protocol 0, which hands out an unadvertised commit only when told to.
    const uploadPack = '--upload-pack=git -c uploadpack.allowAnySHA1InWant=true upload-pack'
    const fetch = ['fetch', '-q', '--no-tags', uploadPack, remote(host, at.out), `+${sha}:${at.stepFetched}`]
    await must(repo, fetch, TRANSFER_TIMEOUT_MS)
    const path = at.stepTwin
    if (existsSync(join(path, '.git'))) {
      await must(path, ['checkout', '-q', '-f', '--detach', sha], TREE_TIMEOUT_MS)
      // what an earlier step left, ignored files too: only the installed dependencies stay
      await must(path, ['clean', '-q', '-f', '-d', '-x', '-e', 'node_modules'], TREE_TIMEOUT_MS)
    } else {
      // twice forced: a registration whose folder is gone is taken over
      await must(repo, ['worktree', 'add', '-q', '-f', '-f', '--detach', path, sha], TREE_TIMEOUT_MS)
    }
    await install(path)
    return { path }
  }

  async function stepReturns(
    checkout: LeadCheckout,
    returns: readonly string[],
  ): Promise<{ ref: string; sha: string }> {
    const { host, repo } = checkout
    const { returned, stepTwin: path, hub } = names(checkout)
    const index = join(await must(path, ['rev-parse', '--absolute-git-dir']), 'factory-returns-index')
    await rm(index, { force: true })
    const env = {
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: 'factory',
      GIT_AUTHOR_EMAIL: 'factory@localhost',
      GIT_COMMITTER_NAME: 'factory',
      GIT_COMMITTER_EMAIL: 'factory@localhost',
    }
    const there = returns.filter((name) => existsSync(join(path, name)))
    if (there.length) {
      const args = ['add', '-f', '--', ...there, ':(exclude,glob)**/node_modules/**']
      await must(path, args, TREE_TIMEOUT_MS, env)
    }
    const tree = await must(path, ['write-tree'], TREE_TIMEOUT_MS, env)
    const listed = await must(path, ['ls-tree', '-r', '--format=%(objectsize)', tree])
    const bytes = listed.split('\n').reduce((sum, size) => sum + (Number(size) || 0), 0)
    if (bytes > MAX_RETURN_BYTES) {
      throw new Failed(`the step's returns are ${Math.round(bytes / 1024 / 1024)} MiB, over 500`, 'refused')
    }
    const sha = await must(path, ['commit-tree', tree, '-m', 'factory step returns'], GIT_TIMEOUT_MS, env)
    await hubs(`${host}:${hub}`, async () => {
      await must(repo, ['push', '-q', '--no-verify', remote(host, hub), `+${sha}:${returned}`], TRANSFER_TIMEOUT_MS)
    })
    return { ref: returned, sha }
  }

  /** The step twin holds nothing that is not in a snapshot or already given back, so it goes with its attempt. */
  async function dropStepTwin(checkout: LeadCheckout): Promise<void> {
    const at = names(checkout)
    if (existsSync(at.stepTwin)) {
      await git(checkout.repo, ['worktree', 'remove', '--force', '--force', at.stepTwin], TREE_TIMEOUT_MS)
    }
    await git(checkout.repo, ['update-ref', '-d', at.stepFetched])
  }

  /**
   * Everything of the attempt on both sides goes, work or not: for a checkout made to check a host, never a lead's.
   */
  async function discard(checkout: LeadCheckout): Promise<void> {
    const { repo, host, branch } = checkout
    const at = names(checkout)
    const folders = [at.work, at.out, LEAD_HOST_PATHS.spool(at.key), LEAD_HOST_PATHS.sock(at.key)]
    await onHost(host, [`rm -rf ${folders.map(shq).join(' ')}`])
    await dropStepTwin(checkout)
    if (existsSync(at.twin)) await must(repo, ['worktree', 'remove', '--force', at.twin], TREE_TIMEOUT_MS)
    await must(repo, ['worktree', 'prune'])
    if (await rev(repo, `refs/heads/${branch}`)) await must(repo, ['branch', '-q', '-D', branch])
    for (const ref of [at.cut, at.fetched, at.taken, at.save]) await must(repo, ['update-ref', '-d', ref])
  }

  async function remove(checkout: LeadCheckout): Promise<LeadCheckoutRemoval> {
    const { repo, host, branch } = checkout
    const at = names(checkout)
    if (await requestRuns(checkout.issue, checkout.attempt, 'any')) return { kept: 'a request of it runs' }
    // before any reason to keep the clone: that is about work on the host, and the step copy on the mini holds none
    await dropStepTwin(checkout)
    const there = await onHost(host, [`[ ! -d ${shq(at.work)} ] && [ ! -d ${shq(at.out)} ] || echo there`])
    if (!there) {
      return { removed: true }
    }
    const sha = await take(checkout)
    // the save is fetched before the out repo goes; it holds nothing for the branch commits under it
    await takeSave(checkout)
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
      // a step's snapshot is a copy of the worktree for one run, not work
      `  git --git-dir="$scratch/$2" rev-list --ignore-missing --exclude='refs/factory/steps/*' --exclude='refs/factory/saves/*' --all --not $held >> "$scratch/left"`,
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
      `  git -C ${shq(at.hub)} update-ref -d ${shq(at.startSave)}`,
      `  git -C ${shq(at.hub)} update-ref -d ${shq(at.back)}`,
      `  git -C ${shq(at.hub)} update-ref -d ${shq(at.returned)}`,
      `fi`,
    ])
    await git(repo, ['update-ref', '-d', at.taken])
    // the tracking ref goes once the branch holds what it held
    if (sha && (await rev(repo, `refs/heads/${branch}`)) === sha) await git(repo, ['update-ref', '-d', at.fetched])
    return { removed: true }
  }

  /** By name, what `ref/` holds on the host: a checkout's commit, else null. */
  async function refsThere(host: string): Promise<Map<string, string | null>> {
    const listed = await onHost(host, [
      `mkdir -p ${LEAD_HOST_PATHS.ref}`,
      `for dir in ${LEAD_HOST_PATHS.ref}/*/; do`,
      '  [ -d "$dir" ] || continue',
      '  at=-',
      // a checkout whose head cannot be read is made again
      '  [ ! -d "$dir.git" ] || at=$(git -C "$dir" rev-parse -q --verify HEAD) || at=broken',
      '  echo "$(basename "$dir") $at"',
      'done',
    ])
    return new Map(
      listed
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [name = '', at = '-'] = line.split(' ')
          return [name, at === '-' ? null : at]
        }),
    )
  }

  async function refCheckout(host: string, repo: string, there: string | null | undefined): Promise<void> {
    const name = repoNameOf(repo)
    const { main, tip } = await fetchedDefault(repo)
    if (there === tip) return
    await fillHub({ host, repo }, main, tip)
    const hub = LEAD_HOST_PATHS.hub(name)
    const dir = LEAD_HOST_PATHS.refRepo(name)
    const fresh = `${LEAD_HOST_PATHS.ref}/.new-${name}`
    const checkout = (at: string) => `git -C ${shq(at)} checkout -q -f -B ${shq(main)} ${shq(tip)}`
    // Its own objects, not the hub's by alternates: a container mounts no hub but its lead's. Built beside and moved in,
    // so a lead reads a whole tree or the note.
    await onHost(host, [
      `if git -C ${shq(dir)} rev-parse -q --verify HEAD >/dev/null 2>&1 && [ -d ${shq(`${dir}/.git`)} ]; then`,
      `  git -C ${shq(dir)} fetch -q origin`,
      `  ${checkout(dir)}`,
      `else`,
      `  rm -rf ${shq(fresh)}`,
      `  git clone -q --no-checkout ${shq(hub)} ${shq(fresh)}`,
      `  ${checkout(fresh)}`,
      `  rm -rf ${shq(dir)}`,
      `  mv ${shq(fresh)} ${shq(dir)}`,
      `fi`,
    ])
  }

  async function refWithout(
    host: string,
    name: string,
    visibility: Exclude<RepoVisibility, 'public'>,
    there: string | null | undefined,
  ): Promise<void> {
    // what was public when it was read last stays until GitHub says it is not
    if (visibility === 'unknown' && there) return
    const dir = LEAD_HOST_PATHS.refRepo(name)
    // the folder itself stays where it can: a lead may look at it now
    await onHost(host, [
      ...(there ? [`rm -rf ${shq(dir)}`] : []),
      `mkdir -p ${shq(dir)}`,
      `echo ${shq(refNote(name, visibility))} > ${shq(`${dir}/${LEAD_REF_NOTE}`)}`,
    ])
  }

  async function sync(host: string, repos: readonly { repo: string; visibility: RepoVisibility }[]) {
    const there = await refsThere(host)
    const problems: string[] = []
    const listed = new Set<string>()
    for (const { repo, visibility } of repos) {
      const name = repoNameOf(repo)
      listed.add(name)
      try {
        if (visibility === 'public') await refCheckout(host, repo, there.get(name))
        else await refWithout(host, name, visibility, there.get(name))
      } catch (error) {
        if (!(error instanceof Failed || error instanceof GitTimeout || error instanceof CannotExecute)) throw error
        problems.push(`${name}: ${error.message}`)
      }
    }
    // a repo nobody follows any more is a repo whose visibility nobody reads
    const gone = [...there.keys()].filter((name) => !listed.has(name))
    if (repos.length > 0 && gone.length > 0) {
      await onHost(host, [`rm -rf ${gone.map((name) => shq(LEAD_HOST_PATHS.refRepo(name))).join(' ')}`])
    }
    return { problems }
  }

  const failure = (error: unknown) => {
    if (error instanceof Failed) return err(portError(error.kind, error.message))
    if (error instanceof GitTimeout) return err(portError('timeout', error.message))
    if (error instanceof CannotExecute) return err(portError('gone', error.message))
    throw error
  }

  /** The step twin's own turn, so a step and a land of one attempt do not wait for each other. */
  const stepGuarded = <T>(checkout: LeadCheckout, run: () => Promise<T>): Promise<T> =>
    attempts(`${leadKey(checkout.issue, checkout.attempt)}-step`, run)

  const guarded = async <T>(checkout: LeadCheckout, step: () => Promise<T>, turn = ''): Promise<Result<T>> => {
    try {
      return ok(await attempts(`${leadKey(checkout.issue, checkout.attempt)}${turn}`, step))
    } catch (error) {
      return failure(error)
    }
  }

  return {
    sync: async (host, repos) => {
      try {
        return ok(await sync(host, repos))
      } catch (error) {
        return failure(error)
      }
    },
    open: (checkout) => guarded(checkout, () => open(checkout)),
    discard: (checkout) => guarded(checkout, () => discard(checkout)),
    fetchBranch: (checkout) => guarded(checkout, () => fetchBranch(checkout)),
    twinThere: (checkout) => guarded(checkout, () => twinThere(checkout)),
    twin: (checkout) => guarded(checkout, () => twin(checkout)),
    lateSave: (checkout) => guarded(checkout, async () => ({ sha: await takeLateSave(checkout) })),
    giveBack: (checkout) => guarded(checkout, () => giveBack(checkout)),
    // a removal waits for a step twin being made or read, and they wait for it
    remove: (checkout) => guarded(checkout, () => stepGuarded(checkout, () => remove(checkout))),
    // a step that runs works in the copy: refused, so the finalize asks again once it ended
    dropStepTwin: (checkout) =>
      guarded(checkout, () =>
        stepGuarded(checkout, async () => {
          if (await requestRuns(checkout.issue, checkout.attempt, 'any')) {
            throw new Failed('a request of it runs', 'refused')
          }
          await dropStepTwin(checkout)
        }),
      ),
    stepTwin: (checkout, sha) => guarded(checkout, () => stepTwin(checkout, sha), '-step'),
    stepReturns: (checkout, returns) => guarded(checkout, () => stepReturns(checkout, returns), '-step'),
    upSince: (host) => {
      const state = options.links(host)?.state()
      return state?.up ? state.since : null
    },
    spooled: (checkout, session) =>
      guarded(checkout, async () => {
        const file = `${LEAD_HOST_PATHS.spool(leadKey(checkout.issue, checkout.attempt))}/${spoolFileName(session)}`
        return parseSpool(await onHost(checkout.host, [`[ ! -f ${shq(file)} ] || cat ${shq(file)}`]))
      }),
    fetchSave: (checkout) => guarded(checkout, async () => ({ sha: await takeSave(checkout) })),
    copyTranscripts: (checkout, projects, into) => guarded(checkout, () => copyTranscripts(checkout, projects, into)),
    forget: async (input) => {
      try {
        return ok(await forget(input))
      } catch (error) {
        return failure(error)
      }
    },
  }
}
