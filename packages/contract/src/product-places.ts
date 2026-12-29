import * as z from 'zod'

const count = z.number().int().min(0)

/** One repo of a product: its places, what takes them and what it was held back. */
export const RepoPlaces = z.object({
  repo: z.string(),
  places: z.number().int(),
  /** its agents at work, the lent ones included */
  inUse: count,
  /** of `inUse`, on a place lent beyond its places */
  lent: count,
  /** places kept by a change whose agent is stopped: not at work, and nobody else takes them */
  stopped: count,
  /** who set `places` */
  by: z.enum(['your project file', 'you', 'the orchestrator', 'its merge window']),
  /** when the figure set by `queue places` ends; null: it has no end */
  until: z.string().nullable(),
  /** of the last 24 hours, how long a change waited for one of its places */
  heldHours: z.number().min(0),
})
export type RepoPlaces = z.infer<typeof RepoPlaces>

export const ProductPlaces = z.object({
  /** null: the work repos and the repos of no known project, together and without names */
  product: z.string().nullable(),
  /** the sum of its repos'; null where no repo is listed */
  places: z.number().int().nullable(),
  inUse: count,
  lent: count,
  stopped: count,
  /** the time in which at least one of its repos held a change back: never more than 24 */
  heldHours: z.number().min(0),
  repos: z.array(RepoPlaces),
})
export type ProductPlaces = z.infer<typeof ProductPlaces>

/** `GET /v1/places/repos`: the places of every product that has work, is set by hand or held work back. */
export const ProductPlacesModel = z
  .object({
    at: z.string(),
    /** every agent at work: the sum of the products' `inUse` */
    inUse: count,
    products: z.array(ProductPlaces),
  })
  .meta({ id: 'ProductPlacesModel' })
export type ProductPlacesModel = z.infer<typeof ProductPlacesModel>
