import type { CiProductRow, CiProductsModel, CiProductStep } from '@software-factory/contract'
import { MACBOOK } from '@software-factory/contract'
import { theMachine } from '@/lib/machine-names'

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

/** "The VPS 3.4 min · The mini 1.2 min", slowest machine first. `word` names a host as the machines' reading does. */
export const stepWords = ({ machines }: CiProductStep, word: (host: string) => string): string =>
  machines
    .toSorted((a, b) => b.medianMinutes - a.medianMinutes)
    .map(
      (machine) =>
        `${theMachine(word(machine.host) === MACBOOK ? 'macbook' : machine.host)} ${whole(machine.medianMinutes)} min`,
    )
    .join(' · ')
