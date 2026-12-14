// The plan row of a ship that no `factory.planning_filed_rows` row names, from its `filed` event: the one rule
// `read decided` and `read follow-ups` share.

import { projectOf } from '../kernel/project-of.ts'

/**
 * The row key of a `filed` event's `filer.plan` (`<project>:<key>`), read for the repo `repo`; another project's plan keeps
 * its `<project>:` so its key is not read as this repo's. The read token gets no key of a work or unknown project's plan.
 */
export function filerRow(
  plan: string | null,
  projects: readonly { name: string; repo: string; work: boolean }[],
  repo: string,
  redact: boolean,
): string | null {
  const at = plan?.indexOf(':') ?? -1
  if (!plan || at < 0) return null
  if (redact && projectOf(projects, plan.slice(0, at))?.work !== false) return null
  return (plan.slice(0, at) === repo ? plan.slice(at + 1) : plan) || null
}
