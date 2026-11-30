/** What a project's page says when `ciAfterPush` holds. */
export const CI_AFTER_PUSH = 'CI after the push, no gate'

/** CI runs the full gate (`checks.ci`) and no change lands by pull request: the run starts after the push, so nothing waits for it. */
export const ciAfterPush = (project: {
  checks: { ci: boolean } | null
  ship: readonly { via: 'push' | 'pr' }[]
}): boolean => project.checks?.ci === true && !project.ship.some((rule) => rule.via === 'pr')
