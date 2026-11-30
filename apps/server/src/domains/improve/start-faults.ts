import { START_STEPS } from '../../kernel/start-steps.ts'
import type { Finding, StartAttempt } from './selfwatch-model.ts'

/** An attempt tried for this long without starting is a start fault. */
const START_FAULT_MS = 60 * 60_000

const OTHER_STEP = 'another step'
const MAX_DETAIL = 400
const MAX_REPOS = 6

const COMMAND = /^(git fetch origin|git rev-parse|git worktree list|git worktree add|wtp add) (?:failed|did not finish)/

/** The step a failed start's detail names: never an Issue, so Issues that fail on one cause are one finding. */
export function startStepOf(detail: string): string {
  return (
    COMMAND.exec(detail)?.[1] ?? Object.values(START_STEPS).find((step) => detail.startsWith(`${step}: `)) ?? OTHER_STEP
  )
}

/** The command that shows the step again, in the checkout of `repo`. */
function reproduceOf(step: string, repo: string, issue: string): string {
  const checkout = `<the checkout of ${repo}>`
  switch (step) {
    case 'git fetch origin':
      return `git -C ${checkout} fetch -q origin`
    case 'git rev-parse':
      return `git -C ${checkout} rev-parse origin/HEAD`
    case 'git worktree list':
    case 'git worktree add':
      return `git -C ${checkout} worktree list --porcelain`
    case 'wtp add':
      return `cd ${checkout} && wtp list`
    case START_STEPS.terminal:
      return 'hc ls'
    default:
      return `factory issue show ${issue} (its summary names the last failure)`
  }
}

const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** The waiting repos with their counts; the repos not named are one entry. */
function waitingIn(attempts: readonly StartAttempt[]): string {
  const named = new Map<string, number>()
  let unnamed = 0
  for (const attempt of attempts) {
    if (attempt.open) named.set(attempt.repo, (named.get(attempt.repo) ?? 0) + 1)
    else unnamed++
  }
  const listed = [...named].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
  const parts = listed.slice(0, MAX_REPOS).map(([repo, n]) => `${repo} (${n})`)
  if (listed.length > MAX_REPOS) parts.push(`${listed.length - MAX_REPOS} more repos`)
  if (unnamed > 0) parts.push(`work repos (${unnamed})`)
  return parts.join(', ')
}

/**
 * One finding per failing step once one attempt has been tried for `START_FAULT_MS` without starting. It is filed on the
 * host's project, or on the one repo whose attempts alone fail (its remote or its checkout is the cause). A repo that is
 * not `open` (a work repo) hears the owner only: when it alone fails nothing is filed, and beside others neither its name
 * nor its error text is written. The step is the whole evidence, so a fault is filed once and cleared when no attempt that
 * old fails on the step any more.
 */
export function startFaultFindings(attempts: readonly StartAttempt[], now: Date, hostProject: string): Finding[] {
  const found: Finding[] = []
  const steps = Map.groupBy(attempts, (attempt) => startStepOf(attempt.detail))
  for (const [step, group] of [...steps].sort(([a], [b]) => a.localeCompare(b))) {
    const since = new Date(Math.min(...group.map((attempt) => attempt.since.getTime())))
    if (now.getTime() - since.getTime() < START_FAULT_MS) continue
    const repos = [...new Set(group.map((attempt) => attempt.repo))]
    const only = repos.length === 1 ? group[0] : undefined
    if (only && !only.open) continue
    const sample = group.filter((attempt) => attempt.open).toSorted((a, b) => b.at.getTime() - a.at.getTime())[0]
    const exit = /\(exit (\d+)\)/.exec(group[0]?.detail ?? '')?.[0]
    found.push({
      kind: 'start_fault',
      subject: step,
      repo: only?.repo ?? hostProject,
      title: `Self-watch: leads cannot start, ${step} keeps failing`,
      facts: [`starts of leads have failed at ${step} for over ${START_FAULT_MS / 60_000} minutes`],
      context: [
        sample
          ? `Last failure: ${sample.detail.replace(/\s+/g, ' ').trim().slice(0, MAX_DETAIL)}`
          : `Last failure: ${step}${exit ? ` ${exit}` : ''}; its error text is a work repo's and is left out`,
        `Failing since ${since.toISOString()}: ${counted(group.length, 'Issue')} waiting to start, in ${waitingIn(group)}`,
        "This Issue starts only once the fault has passed: find why it happened in the host's logs from that time on, make the host heal it by itself where it can, and say so where it cannot.",
      ],
      reproduce: reproduceOf(step, sample?.repo ?? 'a waiting repo', sample?.issue ?? '<a waiting Issue>'),
    })
  }
  return found
}
