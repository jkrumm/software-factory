import { readFile } from 'node:fs/promises'
import { parseInfra } from '../../domains/intake/infra.ts'
import type { Infra } from '../../domains/intake/infra.ts'
import type { IntakeTopology } from '../../domains/intake/ports.ts'
import { ok } from '../../kernel/result.ts'

/** `config/infra.json` (or the owner's copy), read and checked; a missing or bad file is a startup error, never a fallback. */
export async function loadInfra(path: string): Promise<Infra> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (cause) {
    throw new Error(`the infra table ${path} cannot be read: ${String(cause)}`, { cause: cause })
  }
  try {
    return parseInfra(text)
  } catch (cause) {
    throw new Error(`the infra table ${path} is unusable: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause: cause,
    })
  }
}

/**
 * Which host each repo's alerts sit on, from `config/infra.json`'s hosts: an alert routed to a host's repo is on that
 * host, and `repos` lists further ones. `groupOf` puts what a project's own `project.yaml` names before that list.
 */
export function infraTopology(infra: Infra): IntakeTopology {
  const hostOfRepo = new Map<string, string>()
  const hostOfListed = new Map<string, string>()
  for (const [name, host] of infra.hosts) {
    hostOfRepo.set(host.repo, name)
    for (const repo of host.repos) hostOfListed.set(repo, name)
  }
  const topology = { hostOfRepo, hostOfListed, hosts: new Set(infra.hosts.keys()) }
  return { load: () => Promise.resolve(ok(topology)) }
}
