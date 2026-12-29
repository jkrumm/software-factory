import { basename } from 'node:path'
import { memberDirectory } from '@software-factory/project-lint'
import type { StoredProject } from '../domains/planning/sync.ts'
import { projectOf } from '../domains/planning/sync.ts'

/**
 * The member of the Issue's home project that `--repo <directory name>` names, as the name that locates it again from the
 * repo roots: the project's directory and the member's path under it. Null: no such member, or its checkout is not inside
 * the project's.
 */
export async function shipMember(
  projects: readonly StoredProject[],
  issueRepo: string,
  repo: string,
): Promise<string | null> {
  const project = projectOf(projects, issueRepo)
  if (project?.source !== 'local') return null
  const member = project.project.members?.find((one) => basename(one.path) === repo)
  if (!member) return null
  const directory = await memberDirectory(project.repo, member.path)
  return directory.ok ? `${basename(project.repo)}/${member.path}` : null
}
