/** What `oneRaisePerRequest` reads of an Errand. */
interface Revisable {
  id: string
  raisedAt: Date
  /** `errands.request_key`; null or absent for an Errand no keyed request made */
  requestKey?: string | null
  /** closed as superseded by a newer request under its own key: a revision, not a raise */
  replaced?: boolean
  /** set on a replacement: the first Errand it revised */
  raiseId?: string
}

/**
 * The raises among `errands`: a request and the revisions that replaced it under its key are one, the standing Errand,
 * dated at the first of them and naming it in `raiseId`. A replaced Errand whose replacement is not listed is dropped.
 */
export function oneRaisePerRequest<T extends Revisable>(errands: readonly T[]): T[] {
  /** per request key, the first Errand of the revisions not yet ended by a standing one */
  const revised = new Map<string, T>()
  return errands
    .toSorted((a, b) => a.raisedAt.getTime() - b.raisedAt.getTime())
    .flatMap((errand) => {
      const requestKey = errand.requestKey ?? null
      if (requestKey === null) return [errand]
      const first = revised.get(requestKey)
      if (errand.replaced) {
        revised.set(requestKey, first ?? errand)
        return []
      }
      revised.delete(requestKey)
      return [first ? { ...errand, raisedAt: first.raisedAt, raiseId: first.id } : errand]
    })
}
