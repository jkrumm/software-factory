import * as z from 'zod'

const IssueId = z.string().regex(/^issue_[1-9][0-9]*$/, 'an Issue id is issue_<n>')
const At = z.iso.datetime({ offset: true })

/** Which change one repo's users have, and how many wait behind it. */
export const RepoLive = z
  .strictObject({
    repo: z.string(),
    /** false: `problem` says why, and `behind` and `bumps` are null. Not known never means "all waiting" */
    known: z.boolean(),
    /** the ref of `deploy.public`; null: the repo states none, and the newest ship seen live stands for it */
    ref: z.string().nullable(),
    commit: z.string().nullable(),
    /** the newest finished change the users have; null: the ref holds none of the recorded ships, or not known */
    change: z.strictObject({ issue: IssueId, title: z.string(), short: z.string() }).nullable(),
    /** when that change shipped (with a ref) or was seen live (without one) */
    since: At.nullable(),
    /** shipped changes that deploy something and that the users do not have, library bumps aside */
    behind: z.number().int().min(0).nullable(),
    /** the library bumps among the waiting ones, counted apart */
    bumps: z.number().int().min(0).nullable(),
    checkedAt: At.nullable(),
    problem: z.string().nullable(),
  })
  .meta({ id: 'RepoLive' })
export type RepoLive = z.infer<typeof RepoLive>

export const ProductsLiveModel = z
  // `key` is the product's one id (`config/products.json`), `product` its name; absent from an older server
  .strictObject({
    products: z.array(z.strictObject({ product: z.string(), key: z.string().optional(), repos: z.array(RepoLive) })),
  })
  .meta({ id: 'ProductsLiveModel' })
export type ProductsLiveModel = z.infer<typeof ProductsLiveModel>
