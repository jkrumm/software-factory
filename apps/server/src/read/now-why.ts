/**
 * The one line of why so little runs (`NowModel.why`): the Overview, Limits and Work show it as it is, so it is made here
 * alone, from the figures of `GET /v1/now`.
 */
export interface WhyFacts {
  atWork: number
  /** the mean of the agents at work over the last seven days; null: no time was read */
  usual: number | null
  queued: number
  cannotYet: number
  /** the changes whose product has all its agents at work, by product; a work repo's under an empty name */
  places: ReadonlyMap<string, number>
}

export function whyWords({ atWork, usual, queued, cannotYet, places }: WhyFacts): string {
  const head = `${atWork} at work${usual === null ? '' : `, usually ${usual}`}`
  if (queued === 0) return `${head}: nothing is queued`
  if (cannotYet === 0) return `${head}: ${queued} can start`
  const full = [...places].filter(([, n]) => n > 0)
  const waiting = full.reduce((sum, [, n]) => sum + n, 0)
  const only = full.length === 1 ? full[0]?.[0] : ''
  const place =
    waiting === 0 ? '' : `, ${waiting} ${waiting === 1 ? 'waits' : 'wait'} for a place${only ? ` in ${only}` : ''}`
  // the rest of the queue can start; a queue that is all held says only that
  const ready = queued > cannotYet ? `${queued - cannotYet} can start, ` : ''
  return `${head}: ${ready}${cannotYet} of ${queued} cannot start yet${place}`
}
