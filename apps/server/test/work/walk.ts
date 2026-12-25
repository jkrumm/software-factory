import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import { candidates } from '../../src/domains/work/explore.ts'
import type { Issue } from '../../src/domains/work/issue.ts'
import { apply } from '../../src/domains/work/machine.ts'

/**
 * The events a walk may pick for an Issue as it stands at `now`: every candidate but `ask_refused`, a pure record that moves
 * no state (the machine test holds its cells), and the subset of those that moves the Issue (`moving`), so a walk gets deep.
 * A lost lead and a regression move it thrice as often: their waits take three, which hardly any walk reached by luck.
 */
export function walkOptions(issue: Issue, now: Date): { options: AnyIssueEvent[]; moving: AnyIssueEvent[] } {
  const options = candidates(issue, now).filter((option) => option.kind !== 'ask_refused')
  const moving = options.filter((option) => apply(issue, option, { now }).result === 'applied')
  const rare = moving.filter((option) => option.kind === 'lead_gone' || option.kind === 'regressed')
  return { options, moving: [...moving, ...rare, ...rare] }
}
