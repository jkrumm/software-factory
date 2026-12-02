import type { StoredProject } from '../domains/planning/sync.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { err, ok, type Result } from '../kernel/result.ts'
import type { Sheet } from '../kernel/sheet.ts'
import { sheetText } from '../kernel/sheet.ts'
import { fileIn, type IssueWriteError, recordIn } from './issues.ts'
import type { PlanningDeps, PlanningStores } from './planning-deps.ts'

/** What filing needs to know to tell a repo of another organisation from the owner's own. */
export interface SetupPolicy {
  /** the repo is admitted by the allowlist alone (`FACTORY_REPO_ALLOW`), not by a source root */
  allowOnly(real: string): Promise<boolean>
  /** where host-local project files live (`FACTORY_PROJECTS_DIR`); null: the documented default is named */
  projectsDir: string | null
}

const DEFAULT_PROJECTS_DIR = '$HOME/.config/software-factory/projects'

/** The setup Issue's first note: what its lead does, and the limits it keeps. */
export function setupSheet(input: { repo: string; directory: string; projectsDir: string | null }): Sheet {
  const dir = input.projectsDir ?? DEFAULT_PROJECTS_DIR
  const file = `${dir}/${input.directory}.yaml`
  return {
    body: `Write the host-local project file of ${input.repo}, so the Issues filed for it run on its rules and not on the defaults.`,
    facts: [
      {
        name: 'not',
        value:
          "Nothing is written into the work repo's tree or posted to its forge. No commit, no branch, no pull request, no comment. Never write `merge` or `accounts`: they are the owner's entries.",
      },
      {
        name: 'what',
        value: [
          `1. Read the repo: contribution docs, the pull request template, CI, the forge's rules on the default branch, recent branch and commit forms.`,
          `2. Write ${file} with \`work: true\`, ship by pull request, deploy mode \`none\` and the rules you found. \`docs/project.md\` "A host-local file" lists the keys.`,
          `3. Rules found only in practice go into ${dir}/${input.directory}.rules.md; list that file in the project file.`,
          `4. Run \`factory project check <file> --repo <checkout>\`.`,
          '5. Close this Issue `done` with no commit.',
        ].join('\n'),
      },
      {
        name: 'dropped',
        value:
          'If the repo already has a committed project.yaml or a host-local file, write nothing and close this Issue `dropped`. A file you could not write releases the Issues behind this one: they run on the defaults.',
      },
    ],
  }
}

/**
 * The Issue that sets a work repo's host file up, the first time an Issue is filed for a repo that only the allowlist
 * admits and whose project is in force from the defaults. One per repo, for good: the key is the repo's, so a repo whose
 * setup was closed (with or without a file) files none again. Returns the Issue the filed one must wait for, or null:
 * not such a repo, or the setup is already closed. It refuses nothing; a closed setup releases its edge.
 */
export async function setupBlocker(
  stores: PlanningStores,
  deps: PlanningDeps,
  input: {
    project: StoredProject | undefined
    /** the Issue's repo text */
    repo: string
    /** the repo's directory name: the host file is `<projects dir>/<directory>.yaml` */
    directory: string
    policy: SetupPolicy
  },
): Promise<Result<IssueId | null, IssueWriteError>> {
  if (input.project && input.project.source !== 'defaults') return ok(null)
  const setupKey = key('setup', input.repo)
  const filed = await fileIn(stores.work, deps, {
    key: setupKey,
    event: {
      kind: 'filed',
      payload: {
        repo: input.repo,
        title: `Write the host project file of ${input.repo}`,
        kind: 'feature',
        origin: 'factory',
        edges: 'stated',
        filer: { source: 'host-file-setup' },
      },
      actor: 'factory',
    },
  })
  if (!filed.ok) return filed
  if (filed.value.result === 'applied') {
    const sheet = setupSheet({ repo: input.repo, directory: input.directory, projectsDir: input.policy.projectsDir })
    const noted = await recordIn(stores.work, deps, {
      issueId: filed.value.issue.id,
      key: key('setup', input.repo, 'note'),
      event: { kind: 'noted', payload: { text: sheetText(sheet), sheet }, actor: 'factory' },
    })
    if (!noted.ok) return err(noted.error)
  }
  const states = await stores.reads.statesOf([filed.value.issue.id])
  return ok(states.get(filed.value.issue.id) === 'closed' ? null : filed.value.issue.id)
}
