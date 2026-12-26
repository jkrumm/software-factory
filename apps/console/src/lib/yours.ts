import type { Matter, YoursGroup, YoursModel } from '@software-factory/contract'

/** The groups of the page in their order, as the read sorts its matters. */
export const GROUP_TITLE: Record<YoursGroup, string> = {
  here: 'Here',
  macbook: 'At the MacBook, one sitting',
  hands: 'With your hands',
}

const DAY_MS = 24 * 60 * 60_000

/** An end within a day, or one that has passed, is said in the row. */
export const endsSoon = (matter: Pick<Matter, 'endsAt'>, now: number): boolean =>
  matter.endsAt !== null && Date.parse(matter.endsAt) - now <= DAY_MS

/** The one line under a matter's act: the product, then what happens if he leaves it, else where it is done. */
export function matterLine(matter: Pick<Matter, 'product' | 'ifYouLeave' | 'atEnd' | 'place'>): string {
  const what = matter.ifYouLeave ?? matter.atEnd ?? matter.place
  return matter.product === null ? what : `${matter.product}. ${what}`
}

/** The minutes of one sitting: the known sum, and that some have none. */
export function sittingWords(matters: readonly Pick<Matter, 'minutes'>[]): string {
  const known = matters.flatMap((matter) => (matter.minutes === null ? [] : [matter.minutes]))
  if (known.length === 0) return 'no time given'
  const sum = `${known.reduce((total, minutes) => total + minutes, 0)} min`
  return known.length === matters.length ? sum : `${sum} and more`
}

/** The ids of the open matter: the matter's own, also of one put off; an id that names no matter stands alone. */
export function idsOfOpen(yours: Pick<YoursModel, 'matters' | 'later'>, open: string): readonly string[] {
  const matter = [...yours.matters, ...yours.later].find((one) => one.ids.includes(open))
  return matter?.ids ?? [open]
}

export const intakeWords = (intake: number): string =>
  intake === 1 ? '1 finding waits for a look' : `${intake} findings wait for a look`
