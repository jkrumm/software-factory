import type { OwnerActor } from '../../kernel/events.ts'

/** The most an override may run. */
export const PLACES_UNTIL_MAX_MS = 14 * 86_400_000

/** The most lent places one project holds at once. */
export const LENT_MAX = 2

/** The key of every project's lending switch; no project is named so. */
export const EVERY_PROJECT = ''

/** A project's places until a time, in place of its `leads:` and of its places count (`places.ts`). */
export interface PlacesOverride {
  places: number
  until: Date
  by: OwnerActor
  why: string | null
  at: Date
}

/** The lending switch of one scope: who set it, when and why. */
export interface LendSwitch {
  on: boolean
  by: OwnerActor
  why: string | null
  at: Date
}

/** The open stretch of lending of a project: since its first lent place. */
export interface LendStretch {
  project: string
  since: Date
}

/** The project's own switch, else every project's; none: off. */
export const lendingOn = (switches: ReadonlyMap<string, LendSwitch>, project: string): boolean =>
  (switches.get(project) ?? switches.get(EVERY_PROJECT))?.on ?? false

/** The change (`factory.machine_changes`, kind order) of one override, and of one stretch of lending. */
export const placesChangeKey = (project: string, override: Pick<PlacesOverride, 'at'>): string =>
  `queue places:${project}:${override.at.toISOString()}`
export const lendChangeKey = (stretch: LendStretch): string =>
  `queue lend:${stretch.project}:${stretch.since.toISOString()}`

const SETTER: Readonly<Record<OwnerActor, string>> = {
  owner: 'you',
  'owner:hermes': 'you',
  orchestrator: 'the orchestrator',
}

const two = (n: number): string => String(n).padStart(2, '0')

/** "until 08:00 by you", with the day in front when the end is a day or more away. The host's time. */
export function overrideWords(override: PlacesOverride, now: Date): string {
  const at = override.until
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`
  const far = at.getTime() - now.getTime() >= 86_400_000
  const day = far ? `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ` : ''
  return `until ${day}${time} by ${SETTER[override.by]}`
}
