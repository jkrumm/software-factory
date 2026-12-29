/** The act that landed a plan: its detail names the plan. */
export const LANDED_ACT = 'plan.landed'

/** The acts of a chat's agent that file an Issue: the act's target is that Issue. */
export const FILING_ACTS: ReadonlySet<string> = new Set(['issue.new', 'issue.refile', 'mark.file'])
