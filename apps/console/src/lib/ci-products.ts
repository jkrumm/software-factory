import type { CiProductJob, CiProductRow, CiProductsModel, CiProductStep, Place } from '@software-factory/contract'
import { theMachine } from '@/lib/machine-names'
import { placeAddress } from '@/lib/place-page'

/** The words and rows of CI by product on Limits, as pure functions over `/v1/ci-products`. */

/** The work repos' one row. */
const WORK = 'private'

export const productName = (repo: string): string => (repo === WORK ? 'Work repos' : repo)

/** The work repos' row has nothing to open: its job and step names are not shown. */
export const opens = (repo: string): boolean => repo !== WORK

const whole = (minutes: number): string =>
  minutes < 10 ? String(Math.round(minutes * 10) / 10) : String(Math.round(minutes))

/** "CI: software-factory 8 min, usually 8", the line under the machines. */
export function ciLine({ named, rows }: CiProductsModel): string {
  const row = rows.find((one) => one.repo === named)
  if (!row || row.medianMinutes === null) return 'CI: no green run in the last day'
  const usual = row.usualMinutes === null ? '' : `, usually ${whole(row.usualMinutes)}`
  return `CI: ${productName(row.repo)} ${whole(row.medianMinutes)} min${usual}`
}

export interface CiRow {
  repo: string
  name: string
  median: number | null
  change: number | null
  redPct: number | null
  perShip: number | null
  job: string
}

export const ciRows = (rows: readonly CiProductRow[]): CiRow[] =>
  rows.map((row) => ({
    repo: row.repo,
    name: productName(row.repo),
    median: row.medianMinutes,
    change: row.changeMinutes,
    redPct: row.runs === 0 ? null : Math.min(100, Math.round((row.red / row.runs) * 100)),
    perShip: row.minutesPerShipped,
    job: row.slowestJob ? `${row.slowestJob.name} ${whole(row.slowestJob.minutes)} min` : '–',
  }))

/** A job's bars by day. One day of figures is no course to draw: a lone bar says nothing the median does not. */
export const dayPoints = (days: CiProductJob['days']): { value: number | null; label: string }[] =>
  days.filter((value) => value !== null).length < 2
    ? []
    : days.map((value, day) => ({ value, label: `day ${day + 1} of ${days.length}` }))

type NamedPlace = Pick<Place, 'key' | 'name'>

/** "The VPS 3.4 min · The mini 1.2 min", slowest machine first. A step's host is a place's key. */
export const stepWords = ({ machines }: CiProductStep, places: readonly NamedPlace[]): string =>
  machines
    .toSorted((a, b) => b.medianMinutes - a.medianMinutes)
    .map(({ host, medianMinutes }) => {
      const place = places.find((one) => one.key === host) ?? { key: host, name: host }
      return `${theMachine(placeAddress(place))} ${whole(medianMinutes)} min`
    })
    .join(' · ')
