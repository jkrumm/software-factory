/** The plan folder's closed rows still among its open ones: one key a repo. */
export const PLAN_TIDY_KEY = 'project:docs/plan'

/**
 * A finding that comes back by design: closed rows pile up again the day after a tidy. Its Issue closed done is never
 * reopened, no finder mute or hold stops it, its figure is not judged and it is a finder of its own, so its Issues say
 * nothing about its probe's other findings: a new Issue is filed, at most one a day.
 */
export const recurs = (key: string): boolean => key === PLAN_TIDY_KEY
