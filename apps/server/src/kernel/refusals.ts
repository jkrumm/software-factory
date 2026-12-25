/**
 * The admission rules that keep a queued Issue out, and the counting of the Issues each holds: capacity stores it in
 * samples, the Pulse reads it live.
 */

/**
 * Why a queued Issue that the chain lets through still stays queued, in the order the rules are looked at (the first
 * that says no wins). "Hold" is retired: an Issue is not waiting, it stays queued, and this names why.
 */
export const REFUSALS = [
  'drain',
  'doctor',
  'boot',
  'load',
  'memory',
  'disk',
  'tests',
  'lane',
  'claim',
  'window',
  'aim',
] as const
export type RefusalKind = (typeof REFUSALS)[number]

/** One waiting Issue: the kind that is its first reason, and every kind that holds it, the first included. */
export interface Held {
  project: string
  first: string
  all: readonly string[]
}

/** The Issues a kind holds as their first reason, and in all. */
export interface KindCount {
  kind: RefusalKind
  first: number
  any: number
}

/** The Issues an admission rule holds: what the chain, a date or a plan holds is no wait for capacity. */
export const heldByCapacity = <T extends { first: string }>(waiting: readonly T[]): T[] =>
  waiting.filter((w) => (REFUSALS as readonly string[]).includes(w.first))

/** Per kind that holds anyone, in the order of the rules. */
export function countKinds(waiting: readonly Held[]): KindCount[] {
  const held = heldByCapacity(waiting)
  return REFUSALS.flatMap((kind) => {
    const any = held.filter((w) => w.all.includes(kind)).length
    return any === 0 ? [] : [{ kind, first: held.filter((w) => w.first === kind).length, any }]
  })
}
