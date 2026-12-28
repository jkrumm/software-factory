import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Checkout } from '../../domains/hygiene/hygiene-model.ts'
import { AGW_CALL_LEASE_MS } from '../../kernel/agw.ts'
import { stopping } from '../../kernel/pass-stop.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { CannotExecute } from '../process.ts'
import { forgetWorktree, forgetWorktreesUnder } from '../worktree-record.ts'
import { exec, gitOut, gitTry, ProcessFailed, type Tools } from './git.ts'

const FETCH_TIMEOUT_MS = 90_000
const EXPORT_TIMEOUT_MS = 120_000
/** A killed process leaves its worktree behind; the longest sweep is far shorter, so anything older is abandoned. */
const STALE_AFTER_MS = 6 * 3_600_000

/** `Repos` of `domains/leads/ports.ts`, as far as this adapter needs it (an adapter reaches one domain only). */
export interface RepoLocator {
  locate(repo: string): Promise<Result<string>>
}

/** Origin's default branch, as the lead's worktrees find it. */
export async function originDefault(tools: Tools, repo: string): Promise<string | undefined> {
  const head = await gitTry(tools, repo, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'])
  if (head?.trim()) return head.trim()
  for (const candidate of ['origin/master', 'origin/main']) {
    if (await gitTry(tools, repo, ['rev-parse', '-q', '--verify', candidate])) return candidate
  }
  return undefined
}

async function resolve(tools: Tools, repo: string, ref: string | null): Promise<string> {
  const target = ref ?? (await originDefault(tools, repo))
  if (!target) throw new ProcessFailed(`no origin default branch in ${repo}`, 'refused')
  const sha = (await gitOut(tools, repo, ['rev-parse', '--verify', '-q', `${target}^{commit}`])).trim()
  if (!sha) throw new ProcessFailed(`${target} does not resolve in ${repo}`)
  return sha
}

async function discard(tools: Tools, repo: string, path: string): Promise<void> {
  await gitTry(tools, repo, ['worktree', 'remove', '--force', path])
  await rm(path, { recursive: true, force: true }).catch(() => {})
  await forgetWorktree(repo, path, { git: tools.git })
}

/** Best effort: removes what a killed process left under `hygieneDir`, never what a running sweep may use. */
async function removeStale(tools: Tools, repo: string, hygieneDir: string): Promise<void> {
  try {
    for (const entry of await readdir(hygieneDir)) {
      const path = join(hygieneDir, entry)
      const modified = await stat(path).then(
        (info) => info.mtimeMs,
        () => Date.now(),
      )
      if (Date.now() - modified > STALE_AFTER_MS) await rm(path, { recursive: true, force: true })
    }
  } catch {
    // the next pass tries again
  }
  await forgetWorktreesUnder(repo, hygieneDir, { git: tools.git })
}

async function removeLinks(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink()) await rm(path, { force: true })
    else if (entry.isDirectory()) await removeLinks(path)
  }
}

/**
 * Another repo's tracked files at its default branch, after a fetch, as plain files under `<checkout>/<dir>/`. Links are
 * removed: the workflow refuses a tree with one that leaves it. A `dir` the checkout already has is refused.
 */
export async function exportTree(
  tools: Tools,
  repos: RepoLocator,
  checkout: Checkout,
  repo: string,
  dir: string,
): Promise<Result<void, PortError>> {
  const located = await repos.locate(repo)
  if (!located.ok) return located
  const source = located.value
  // beside the checkout, never in it: no tracked name can collide, and a leftover is reaped with the checkouts
  const archive = `${checkout.path}-${dir}.tar`
  try {
    await gitOut(tools, source, ['fetch', '-q', '--prune', 'origin'], FETCH_TIMEOUT_MS)
    const sha = await resolve(tools, source, null)
    const into = join(checkout.path, dir)
    await mkdir(into)
    await gitOut(tools, source, ['archive', '--format=tar', `--output=${archive}`, sha], EXPORT_TIMEOUT_MS)
    const unpacked = await exec(['tar', '-xf', archive, '-C', into], EXPORT_TIMEOUT_MS)
    if (unpacked.exitCode !== 0) return err(portError('gone', `tar failed (exit ${unpacked.exitCode}) on ${repo}`))
    await removeLinks(into)
    return ok(undefined)
  } catch (error) {
    if (error instanceof ProcessFailed) return err(portError(error.kind, error.message))
    return err(portError('gone', `the export of ${repo} failed: ${String(error)}`))
  } finally {
    await rm(archive, { force: true }).catch(() => {})
  }
}

/**
 * At boot, before any pass of this process: the throwaway checkouts under `<workDir>/hygiene/` belong to a pass that a restart or a
 * drain past its grace killed (its `finally` never ran), and no pass is alive yet. The snapshot of the names is taken now, so a
 * checkout made later is never among them; the removal runs in the background. A killed checkout's registration in its source
 * repo goes at that repo's next checkout (`removeStale` removes it). With `openCalls` an agw run of the stopped process may still
 * read its checkout, and the retake joins that run: what is younger than a call's lease stays, for `removeStale` to take
 * later. Returns the number of entries it removes.
 */
export async function reapHygieneDir(workDir: string, { openCalls }: { openCalls: boolean }): Promise<number> {
  const hygieneDir = join(workDir, 'hygiene')
  const paths = (existsSync(hygieneDir) ? readdirSync(hygieneDir) : []).map((entry) => join(hygieneDir, entry))
  const keptSince = Date.now() - AGW_CALL_LEASE_MS
  const young = (path: string) => (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= keptSince
  const reaped = openCalls ? paths.filter((path) => !young(path)) : paths
  await Promise.all(reaped.map((path) => rm(path, { recursive: true, force: true }).catch(() => {})))
  return reaped.length
}

/**
 * A detached throwaway worktree (under `<workDir>/hygiene/`) of `repo` at `ref` (origin's default branch when null), after a fetch, handed to `use`
 * and removed on every path, including when `use` throws (that is a `gone`).
 */
export async function withCheckout<T>(
  tools: Tools,
  repos: RepoLocator,
  workDir: string,
  repo: string,
  ref: string | null,
  use: (checkout: Checkout) => Promise<T>,
): Promise<Result<T, PortError>> {
  const located = await repos.locate(repo)
  if (!located.ok) return located
  const dir = located.value
  let path: string | undefined
  try {
    await gitOut(tools, dir, ['fetch', '-q', '--prune', 'origin'], FETCH_TIMEOUT_MS)
    const sha = await resolve(tools, dir, ref)
    // Under the data directory, not the temp directory: the Docker VM mounts the former and not `/private/var/folders`.
    // The real path: agw allows reads below a directory by its canonical name.
    const hygieneDir = join(workDir, 'hygiene')
    await mkdir(hygieneDir, { recursive: true })
    await removeStale(tools, dir, hygieneDir)
    const parent = await realpath(hygieneDir)
    path = await mkdtemp(join(parent, `${repo.replace(/[^A-Za-z0-9._-]+/g, '-')}-${sha.slice(0, 7)}-`))
    await gitOut(tools, dir, ['worktree', 'add', '-q', '--detach', path, sha])
    return ok(await use({ path, ref: sha, source: dir }))
  } catch (error) {
    if (error instanceof ProcessFailed) return err(portError(error.kind, error.message))
    if (error instanceof CannotExecute) return err(portError('gone', error.message))
    return err(portError('gone', `the hygiene pass failed in ${repo}: ${String(error)}`))
  } finally {
    // At a stop the checkout stays: removing an installed tree can take longer than the grace, and the next boot reaps it.
    // The cleanup never replaces what the pass came to: a stop during it leaves the rest to the same reap.
    if (path && !stopping()) await discard(tools, dir, path).catch(() => {})
  }
}
