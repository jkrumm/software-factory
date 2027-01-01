/**
 * The pass that keeps the reference checkouts of the lead hosts (`docs/plan/lh/lh-siblings.yaml`): every followed repo
 * that lies directly in the mini's source folder, per host, at most every ten minutes and never while its link is down.
 */
import { realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import type { LeadRefs, RepoVisibility } from '../domains/leads/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import type { HostLinks } from '../kernel/host-link.ts'
import type { PortError, Result } from '../kernel/result.ts'

const LEAD_REFS_EVERY_MS = 10 * 60_000

export interface LeadRefsDeps {
  /** the hosts that take leads */
  hosts: readonly string[]
  links: HostLinks
  /** the main checkouts of the followed projects */
  repos: () => Promise<Result<readonly string[], PortError>>
  /** the folder a lead knows as `~/SourceRoot`: a repo anywhere else is in no ref folder, and no host learns its name */
  sourceRoot: string
  visibility: (repo: string) => Promise<RepoVisibility>
  /** told once per pass which repos GitHub did not answer for: it passes by itself, so it is no problem of the pass */
  unread: (names: string[]) => void
  refs: LeadRefs
  clock: Clock
}

const real = (path: string): Promise<string | null> => realpath(path).catch(() => null)

/** One pass; a call while one runs does nothing. It answers what could not be done. */
export function leadRefs(deps: LeadRefsDeps): () => Promise<string[]> {
  const last = new Map<string, number>()
  let running = false

  async function pass(): Promise<string[]> {
    const now = deps.clock.now().getTime()
    const due = deps.hosts.filter(
      (host) => deps.links(host)?.state().up && now - (last.get(host) ?? -Infinity) >= LEAD_REFS_EVERY_MS,
    )
    if (due.length === 0) return []
    const followed = await deps.repos()
    if (!followed.ok) return [`the followed repos could not be read: ${followed.error.detail}`]
    const root = await real(deps.sourceRoot)
    const repos: { repo: string; visibility: RepoVisibility }[] = []
    for (const repo of new Set(followed.value)) {
      const at = await real(repo)
      if (at !== null && dirname(at) === root) repos.push({ repo: at, visibility: await deps.visibility(at) })
    }
    const unread = repos.filter((one) => one.visibility === 'unknown').map((one) => basename(one.repo))
    if (unread.length > 0) deps.unread(unread)
    const done = await Promise.all(
      due.map(async (host) => {
        last.set(host, now)
        const synced = await deps.refs.sync(host, repos)
        const problems = synced.ok ? synced.value.problems : [synced.error.detail]
        return problems.map((problem) => `${host}: ${problem}`)
      }),
    )
    return done.flat()
  }

  return async () => {
    if (running) return []
    running = true
    try {
      return await pass()
    } finally {
      running = false
    }
  }
}
