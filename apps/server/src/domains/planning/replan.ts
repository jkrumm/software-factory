import { cleanText } from '@software-factory/contract'
import type { IssueId } from '../../kernel/ids.ts'

export const REPLAN_TRIGGERS = ['owner', 'stalled', 'held'] as const
export type ReplanTrigger = (typeof REPLAN_TRIGGERS)[number]

const ASK_MAX = 2000
export const replanTitle = (project: string): string => `Replan: ${project}`

const PLAYBOOK = `Playbook:
1. Read the rows under docs/plan/ in your worktree (one file each, docs/plan/<plan>/<key>.yaml, finished ones in its done/; the format: \`factory plan schema\`; \`factory issue schema\` and \`factory plan show <project>\`, which prints every row with its state and why). Run \`factory issue list\` and \`factory issue show\` for the open and recently closed Issues of this repo to see their edges and waits.
2. Decide what should change: new, changed or dropped plan rows, \`after\` edges to add or remove, Issues to cancel, Issues to re-file (a cancel plus a new plan row).
3. Raise every non-obvious choice as a Decision with \`factory issue ask\` BEFORE you submit.
4. Write the proposal as a Spec (\`factory artifact submit <id> --attempt <n> --kind spec --title ... --content @file.md\`): Build lists the changes (at most eight lines), Decided gives each change's row key or Issue id and its reason, a line each, and the exact edits go into \`<details>\` blocks (the Spec's text outside them is at most 4000 characters). If nothing should change, submit no Spec: close (below). End the Spec with one fenced \`replan\` block that states the changes as data: \`\`\`replan {"plan":["<row key added, changed or dropped>"],"free":["<row key whose only change is a removed after>"],"edges":{"add":[...],"remove":[...]},"cancel":[...]} \`\`\` (edges and cancel in the shape of step 5). A row whose only change is an \`after\` entry taken out goes in \`free\`, never in \`plan\`; any other change to it goes in \`plan\`. \`artifact submit\` refuses a Spec whose block does not parse. The factory's rules read it: the proposal is settled by rule and you apply it at once, unless a row named under \`plan\` carries \`checkpoint: gate\`, which goes to the owner.
5. When there is a Looks good verdict, or the factory settled it by rule (each arrives as a note), apply it. Edit the row files docs/plan/<plan>/<key>.yaml (where the repo has no plan yet, \`factory plan new\` writes one), check them with \`factory plan check docs/plan\`, and land them through the project's normal ship path (a PR if the project requires one: the order "Land" of your brief, \`factory land\`, then deploy). Apply edge changes and cancellations with \`factory issue replan <id> --attempt <n> --body '<json>'\`, shape {"edges":{"add":[{"issue":"issue_7","after":["issue_5"]}],"remove":[{"issue":"issue_7","after":["issue_5"]}]},"cancel":[{"issue":"issue_9","reason":"..."}]}. The server files new plan rows itself once the plan merges.
6. Ship: state each acceptance line. A verdict of Changes means revise the Spec.
Do not touch Issues outside this repo, with one exception: a removed edge (\`edges.remove\`) whose dependent is an open Issue of another repo, when every Issue it waits after is of this project (removing the edge only frees it). A proposal with no change is valid: close with \`factory issue close ... --outcome done --reason "no plan change needed"\`.`

/**
 * Of the Issues a Replan's call changes, those it may not: unknown, filed for another repo, or the Replan itself. An
 * edge's dependent must also be open; a cancel target may be closed (the cancel then reports it, so a replayed call
 * is answered rather than refused). One exception frees: a removed edge's dependent may belong to another repo when
 * every Issue it waits after is an Issue of the Replan's own project (a stalled head of this project holds a dependent
 * of another one; removing the edge only frees it), and an unknown or closed head still refuses.
 */
export function outsideProject(input: {
  replan: IssueId
  /** the repo text of the Replan's project */
  repo: string
  /** dependents of added edges */
  dependents: readonly IssueId[]
  /** removed edges: the dependent and the Issues it no longer waits after */
  removals: readonly { issue: IssueId; after: readonly IssueId[] }[]
  cancels: readonly IssueId[]
  known: ReadonlyMap<IssueId, { repo: string; state: 'open' | 'closed' }>
}): IssueId[] {
  const outside = (issue: IssueId, needsOpen: boolean): boolean => {
    const found = input.known.get(issue)
    return issue === input.replan || !found || found.repo !== input.repo || (needsOpen && found.state !== 'open')
  }
  const own = (issue: IssueId): boolean => !outside(issue, false)
  const removed = (edge: { issue: IssueId; after: readonly IssueId[] }): boolean => {
    const found = input.known.get(edge.issue)
    if (edge.issue === input.replan || found?.state !== 'open') return true
    return found.repo !== input.repo && !(edge.after.length > 0 && edge.after.every(own))
  }
  const bad = [
    ...input.dependents.filter((i) => outside(i, true)),
    ...input.removals.filter(removed).map((edge) => edge.issue),
    ...input.cancels.filter((i) => outside(i, false)),
  ]
  return [...new Set(bad)]
}

/** What the Replan's lead reads first: the facts as `name: value` lines, then the playbook. */
export function replanNote(input: { project: string; ask?: string | undefined }): string {
  const ask = input.ask ? cleanText(input.ask).slice(0, ASK_MAX) : ''
  const lines = [`Replan of project ${input.project}.`, 'trigger: owner']
  if (ask) lines.push(`ask: ${ask}`)
  return [lines.join('\n'), PLAYBOOK].join('\n\n')
}
