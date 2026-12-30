import type { PlacesModel, Place } from '@software-factory/contract'
import { METER_END, whole } from './places.ts'
import type { SubscriptionRow } from './subscriptions.ts'

// The signs at the top right as pure functions over `GET /v1/accounts` and `GET /v1/places`.

/** `faint`: old or never read; `warning`: needs the owner. */
export type SignState = 'faint' | 'warning' | undefined

export interface Sign {
  key: string
  name: string
  /** percent; null: nothing to draw, the sign says "–" */
  value: number | null
  max: number
  /** the tick: even use by now on an account, the limit on a machine */
  target: number | undefined
  state: SignState
  /** the sign in words, state included: its accessible name */
  sentence: string
}

const percentWords = (value: number): string => `${whole(value)} percent`

/** One sign per account in service, in the order of the names, never by what it reads. */
export function accountSigns(rows: readonly SubscriptionRow[], old: boolean): Sign[] {
  return rows
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .map(({ id, used, even, account }) => {
      const needsLogin = !account.auth_ok
      const value = needsLogin || used === null ? null : Math.round(used)
      const late = old || !account.fresh
      const state = needsLogin ? 'warning' : late || value === null ? 'faint' : undefined
      const figure = value === null ? 'no reading' : `${percentWords(value)} of its week used`
      const tick = needsLogin || even === null ? null : even
      const words = needsLogin
        ? 'needs a login'
        : [
            figure,
            tick === null ? null : `even use is at ${percentWords(tick)}`,
            late && value !== null ? 'an old reading' : null,
          ]
            .filter((part) => part !== null)
            .join(', ')
      return {
        key: id,
        name: id,
        value,
        max: 100,
        target: tick ?? undefined,
        state,
        sentence: `${id}: ${words}`,
      }
    })
}

/** A machine's name in the width of a sign. */
/** The panel's one quiet word on an account: the Subscriptions page's sentence without its clock and its comfort. */
export function quietWord(words: string): string {
  return words.replace(/,? (and )?others have room$/, '').replace(/ \d\d:\d\d$/, '')
}

export const signName = (place: Pick<Place, 'name' | 'key'>): string =>
  place.name === 'MacBook' ? 'Mac' : place.key === 'mini' ? 'mini' : place.name

/** The mini, the MacBook, then the others by name. */
export const machinesInOrder = (model: PlacesModel): Place[] => {
  const rank = (p: Place) => (p.key === 'mini' ? 0 : p.name === 'MacBook' ? 1 : 2)
  return model.places
    .filter((p) => p.kind === 'machine')
    .toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

/** The load against its limit, percent; a machine that does not answer keeps the last hour it was read. */
export function loadPercent(place: Place): number | null {
  if (place.silent) {
    const last = place.hours.findLast((hour) => hour.share !== null)?.share
    return last === null || last === undefined ? null : Math.round(last * 100)
  }
  const { used, limit, state } = place
  return state === 'off' || used === null || limit === null || limit <= 0 ? null : Math.round((used / limit) * 100)
}

export function machineSigns(model: PlacesModel, old: boolean): Sign[] {
  return machinesInOrder(model).map((place) => {
    const value = loadPercent(place)
    const faint = old || place.silent || value === null
    const name = signName(place)
    const figure =
      value === null
        ? place.state === 'off' && !place.silent
          ? 'takes no work'
          : 'no reading'
        : `${percentWords(value)} of its limit`
    return {
      key: place.key,
      name,
      value,
      max: METER_END * 100,
      target: 100,
      state: faint ? 'faint' : undefined,
      sentence: `${name}: ${place.silent ? `does not answer, last ${figure}` : `${figure}${old ? ', an old reading' : ''}`}`,
    }
  })
}

/** What stands before anything was read: the same signs in the same places, each a dash. */
export const unread = (names: readonly string[]): Sign[] =>
  names.map((name, i) => ({
    key: `unread-${i}`,
    name,
    value: null,
    max: 100,
    target: undefined,
    state: 'faint',
    sentence: name === '' ? 'not read yet' : `${name}: not read yet`,
  }))

/** The highest figure of a group, for the narrow form; null: none is read. */
export const highest = (signs: readonly Sign[]): number | null => {
  const read = signs.flatMap((sign) => sign.value ?? [])
  return read.length === 0 ? null : Math.max(...read)
}
