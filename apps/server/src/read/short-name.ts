/** The longest name a row of the roadmap shows on one line. */
const NAME_MAX = 48

/**
 * A plan with no `name:` is shown by its title when that is short, else by the title's first clause, else by its folder (a
 * project's plan.yaml passes its product): a sentence-long title wraps a table row over six lines. The whole title stays the
 * plan's `title`.
 */
export function shortNameOf(title: string, folder: string): string {
  if (title.length <= NAME_MAX) return title
  const head = (title.split(/[:;,(]| - | – /)[0] ?? '').trim()
  if (head.length >= 3 && head.length <= NAME_MAX) return head
  const words = folder.replaceAll(/[-_]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** What a stored plan is called where the roadmap has no entry of it: its `name:`, else a short one. */
export const storedPlanName = (id: string, row?: { name: string | null; title: string | null }): string =>
  row?.name ?? shortNameOf(row?.title ?? id, id.slice(id.indexOf('/') + 1))
