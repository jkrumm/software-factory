import type { AcceptanceEvidence } from './evidence.ts'

/** A workflow file of a repo: the one place GitHub Actions reads a workflow from. */
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/

/** One Actions run as GitHub lists it for a commit: the workflow's file, how the run ended, the commit it ran for. */
export interface WorkflowRun {
  /** the workflow's file, as `.github/workflows/<name>.yml` */
  path: string
  status: string
  conclusion: string | null
  sha: string
}

/** The workflow files among `paths`. */
export const workflowFiles = (paths: readonly string[]): string[] => paths.filter((path) => WORKFLOW_FILE.test(path))

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Whether an acceptance line names the workflow: its file name (`demo-apps.yml`) or its stem (`demo-apps`) as a word, so
 * `demo-apps-2` and `my-demo-apps` are other names. A line that names no workflow is not about one.
 */
export function namesWorkflow(text: string, path: string): boolean {
  const file = path.slice(path.lastIndexOf('/') + 1)
  const stem = file.replace(/\.ya?ml$/, '')
  return new RegExp(`(?<![\\w.-])(?:${escaped(file)}|${escaped(stem)})(?![\\w-])`, 'i').test(text)
}

const MAX_STATEMENT_CHARS = 500

/** What the runs of one workflow on the head said, for the line that stored a lack: `none`, or `cancelled 2, failure 1`. */
function summary(runs: readonly WorkflowRun[]): string {
  if (runs.length === 0) return 'none ran'
  const counts = new Map<string, number>()
  for (const run of runs) {
    const word = run.status === 'completed' ? (run.conclusion ?? 'no conclusion') : run.status
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  return [...counts].map(([word, count]) => `${word} ${count}`).join(', ')
}

/**
 * A met line on a workflow cites a successful run of it on the shipped head: where it names a workflow file the ship
 * touched and `runs` (the Actions runs of the head) holds no completed success of that file, the line is stored as not
 * met, with what the runs did say, and its 1-based number is named in `unproven`. Lines that are not met, or name no
 * workflow of the ship, stand. Pure; `runs` null (GitHub could not be read) leaves every line as stated (NL23).
 */
export function proveWorkflows(input: {
  acceptance: AcceptanceEvidence
  /** the workflow files the ship touched */
  workflows: readonly string[]
  runs: readonly WorkflowRun[] | null
  /** the commits the shipped head is: what a run must have run for */
  heads: readonly string[]
}): AcceptanceEvidence {
  const { acceptance, runs } = input
  if (!runs || input.workflows.length === 0) return acceptance
  const heads = new Set(input.heads)
  const unproven: number[] = []
  const statements = acceptance.statements.map((line, index) => {
    if (line.status !== 'met') return line
    for (const path of input.workflows) {
      if (!namesWorkflow(line.text, path)) continue
      const own = runs.filter((run) => run.path === path && heads.has(run.sha))
      if (own.some((run) => run.status === 'completed' && run.conclusion === 'success')) continue
      unproven.push(index + 1)
      const why = `no successful run of ${path} on the shipped head ${[...heads][0]?.slice(0, 7) ?? ''} (${summary(own)}); stated met: `
      return { status: 'not_met' as const, text: (why + line.text).slice(0, MAX_STATEMENT_CHARS) }
    }
    return line
  })
  return unproven.length > 0 ? { ...acceptance, statements, unproven } : acceptance
}
