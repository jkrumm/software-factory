import * as z from 'zod'
import type { ProjectGroups } from './project-groups.ts'
import { isWorkRepo } from './work.ts'

/**
 * The products the board's rows are. A product groups the repos of one thing (basalt is three repos with one plan), read from
 * `config/products.json`. A repo no product lists is its own product. A product's group is its first repo's Herdr group. A repo the file
 * names that no project is gets ignored, with one warning the caller shows. A work repo stays marked (`isWork`); the board leaves it off.
 */

const ProductEntry = z.object({ name: z.string(), repos: z.array(z.string()).prefault([]) })
const ProductsFile = z.object({ products: z.array(ProductEntry).prefault([]) })
const StoredAbout = z.array(z.string()).catch([])

/** Whether a value is a product entry of the file; the overlay keeps only these, so one bad entry cannot empty the file. */
export const isProductEntry = (value: unknown): boolean => ProductEntry.safeParse(value).success

/** A project the factory knows: its name, its repo path and whether it is a work project (the `isWorkRepo` rule). */
export interface ProductProject {
  name: string
  repo: string
  work: boolean
}

export interface Products {
  /** The products of the file that have a known repo, in its order. */
  names: readonly string[]
  /** The product a project belongs to; a project in no product is its own product. */
  productOf(project: string): string
  /** The known repos of a product, in the file's order; a lone project is its own only repo. Work repos are included: every caller filters with isWork before a name leaves the server. */
  reposOf(product: string): string[]
  /** The Herdr group label of the product's first repo. */
  groupOf(product: string): string
  /** Whether a repo is a work repo, which the board leaves off. */
  isWork(repo: string): boolean
  /** One line naming the repos the file lists that no project is (they are ignored); null when there are none. */
  warning: string | null
}

/** The product of a plan: that of the first project it builds, of its own project where it names none. */
export const productOfAbout = (
  products: Products,
  { about, project }: { about: readonly string[]; project: string },
): string => products.productOf(about[0] ?? project)

/** The product of a plan row as stored: its plan's `about` (any JSON) narrowed to the open projects, else the hosting project. */
export const productOfStored = (
  products: Products,
  { about, project, open }: { about: unknown; project: string; open: ReadonlySet<string> },
): string => productOfAbout(products, { about: StoredAbout.parse(about).filter((one) => open.has(one)), project })

export function productsOf(file: unknown, groups: ProjectGroups, projects: readonly ProductProject[]): Products {
  const parsed = ProductsFile.safeParse(file)
  const listed = parsed.success ? parsed.data.products : []
  const byName = new Map(projects.map((p) => [p.name, p] as const))
  const open = projects.filter((p) => !p.work)
  const productOfRepo = new Map<string, string>()
  const reposOfProduct = new Map<string, string[]>()
  const unknown = new Set<string>()
  for (const product of listed) {
    const repos: string[] = []
    for (const repo of product.repos) {
      if (!byName.has(repo)) unknown.add(repo)
      else if (!productOfRepo.has(repo)) {
        productOfRepo.set(repo, product.name)
        repos.push(repo)
      }
    }
    if (repos.length > 0) reposOfProduct.set(product.name, [...(reposOfProduct.get(product.name) ?? []), ...repos])
  }
  const reposOf = (product: string): string[] => reposOfProduct.get(product) ?? (byName.has(product) ? [product] : [])
  return {
    names: [...reposOfProduct.keys()],
    productOf: (project) => productOfRepo.get(project) ?? project,
    reposOf,
    groupOf: (product) => {
      const repo = reposOf(product)[0] ?? product
      return groups.of({ name: repo, repo: byName.get(repo)?.repo ?? '' })
    },
    isWork: (repo) => isWorkRepo(repo, open),
    warning: unknown.size === 0 ? null : `config/products.json names no project, ignored: ${[...unknown].join(', ')}`,
  }
}
