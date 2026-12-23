/** The plan folder's closed rows still among its open ones: one key a repo. */
export const PLAN_TIDY_KEY = 'project:docs/plan'

/** The weekly round over a repo's kept and long-left-out findings: one key, one Issue at a time. */
export const PARKED_KEY = 'parked:findings'

/**
 * A finding that comes back by design: closed rows pile up again the day after a tidy, and the weekly round collects
 * whatever is left over. Its Issue closed done is never
 * reopened, no finder mute or hold stops it, its figure is not judged and it is a finder of its own, so its Issues say
 * nothing about its probe's other findings: a new Issue is filed, at most one a day.
 */
export const recurs = (key: string): boolean => key === PLAN_TIDY_KEY || key === PARKED_KEY
