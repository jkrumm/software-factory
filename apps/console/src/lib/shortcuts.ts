/**
 * The rows `j` and `k` step through: a page marks each row's link or button with `data-keynav`; a table's and a flat
 * list's rows carry their own mark.
 */
export const KEYNAV_SELECTOR = 'main [data-keynav], main [data-activatable][tabindex], main [data-row-focus]'

/**
 * The index `j` (+1) or `k` (-1) moves to among `count` rows from `current` (-1: none focused). The first press with
 * nothing focused takes the first row (or the last for `k`); the ends hold, they do not wrap.
 */
export function stepIndex(current: number, count: number, step: 1 | -1): number {
  if (count === 0) return -1
  if (current < 0) return step === 1 ? 0 : count - 1
  return Math.min(Math.max(current + step, 0), count - 1)
}

/** The window `[` (-1) or `]` (+1) picks from ordered choices; the ends hold. */
export function stepChoice<T>(choices: readonly T[], value: T, step: 1 | -1): T {
  const at = choices.indexOf(value)
  const next = choices[Math.min(Math.max(Math.max(0, at) + step, 0), choices.length - 1)]
  return next === undefined ? value : next
}

/** Another popup (a popover, a menu, a dialog, a comment's card from below) is open: Escape is its. */
const OTHER_POPUP = '[role="dialog"][data-open], [role="menu"], [role="listbox"], dialog[data-mark-sheet][open]'

/** Whether one of them is on screen: basalt-ui keeps a closed list or menu in the page, as a hidden popover. */
export const popupOpen = (): boolean => [...document.querySelectorAll(OTHER_POPUP)].some((el) => el.checkVisibility())

/** A field he types in: its first Escape leaves it, and no key acts. */
export const isField = (target: EventTarget | null): target is HTMLElement =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

/** Yours over the page (`components/yours/drawer.tsx`): while it is open, `j` and `k` step through its rows. */
export const YOURS_DRAWER =
  '[data-slot="dock"]:has([data-yours-drawer]), [data-present="sheet"]:has([data-yours-drawer])'

/** A page that is one thing (an Issue, an artifact, a project's tab, a checkpoint): Escape goes back from it. */
const PAGE_OF_A_THING = /^\/(issues|artifacts|projects|checkpoints)\/[^/]+/

/** Where Escape leaves a page of one thing to when there is no history to go back to: the list it belongs to. */
export function parentOf(pathname: string): string | null {
  if (!PAGE_OF_A_THING.test(pathname)) return null
  if (pathname.startsWith('/issues/') || pathname.startsWith('/checkpoints/')) return '/'
  if (pathname.startsWith('/artifacts/')) return '/documents'
  return '/factory'
}
