import type { QueryClient } from '@tanstack/react-query'
import type { SetByYou } from '@software-factory/contract'

/** The reads made of what waits on the owner: a write that changes it refreshes both. */
export const OWNER_ROOTS = ['needs', 'yours', 'settled']

/** Refreshes them, with the other roots the same write changed. */
export const refreshOwnerReads = (client: QueryClient, ...roots: string[]) =>
  Promise.all([...roots, ...OWNER_ROOTS].map((root) => client.invalidateQueries({ queryKey: [root] })))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`

/** A span in plain words, rounded down: "5 minutes", "2 hours", "3 days"; under a minute, "under a minute". */
export function spanWords(ms: number): string {
  if (ms < MINUTE) return 'under a minute'
  if (ms < HOUR) return plural(Math.floor(ms / MINUTE), 'minute')
  if (ms < DAY) return plural(Math.floor(ms / HOUR), 'hour')
  return plural(Math.floor(ms / DAY), 'day')
}

/** An age as one phrase everywhere: "3 hours ago", or "just now" under a minute. */
function agoWords(ms: number): string {
  const span = spanWords(Math.max(0, ms))
  return span === 'under a minute' ? 'just now' : `${span} ago`
}

/** The Issue page's route parameter of an item's `issue_<n>`: the number. */
export const issueNumber = (ref: string): string => ref.replace(/^issue_/, '')

/** What he set and since when, as one line: "Paused 2 days ago", "Drain set 5 hours ago"; a setting says when it ends: "Ends in 9 days". */
export function setWords(setting: Pick<SetByYou, 'kind' | 'since' | 'until'>, now: number): string {
  if (setting.kind === 'setting' && setting.until) return `Ends in ${spanWords(Date.parse(setting.until) - now)}`
  if (setting.since === null) return 'Set'
  const when = agoWords(now - Date.parse(setting.since))
  if (setting.kind === 'pause') return `Paused ${when}`
  return `Drain set ${when}`
}

export const ARTIFACT_KIND_LABEL: Record<string, string> = {
  concept: 'Concept',
  spec: 'Spec',
  decision: 'Decision',
  report: 'Report',
}

/** The words an error shows inline: a settled thing says so, anything else says what the API said. */
export function errorWords(status: number | null, detail: string | null): string {
  if (status === 409) return 'Already answered elsewhere'
  if (status === null) return 'Could not reach the factory. Send it again in a moment.'
  return detail ?? 'The factory refused this. Change your answer and send it again.'
}

/** What the button's answer says. */
export const pushWords = (reply: { started: boolean }): string =>
  reply.started
    ? 'Pushing to your MacBook: one dialog at a time, oldest first'
    : 'Already pushing: the dialogs of the pass running are the ones you get'
