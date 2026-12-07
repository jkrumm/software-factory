/**
 * How old a third-party version is before it is taken (docs/hygiene.md), in days; a major waits longer. What counts as a
 * major is the caller's: the hygiene upgrade plan has a pin to compare with, a release gate has none and counts the age of
 * the version's major line.
 */
export const COOLDOWN_DAYS = 7
export const MAJOR_COOLDOWN_DAYS = 14
