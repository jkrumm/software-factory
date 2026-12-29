import { OTHER_WORK } from '@software-factory/contract'
import type { SQL } from 'bun'
import { projectOf } from '../kernel/project-of.ts'
import { productsOf } from './products.ts'
import { loadProjects } from './project-page.ts'
import { readProductsFile } from './roadmap.ts'

/** The row of the work repos in one sum; no product is named by an empty string. */
export const OTHER = ''

/** Which row a repo's Issues count to, and the products that have a row. */
export async function readProductRows(sql: SQL, productsPath: string) {
  const [projects, file] = await Promise.all([loadProjects(sql), readProductsFile(productsPath)])
  const products = productsOf(file, { order: [], of: () => 'Other' }, projects)
  const open = projects.filter((p) => !p.work)
  const rowOf = (repo: string): string | null => {
    const project = projectOf(projects, repo)
    if (!project) return null
    return project.work ? OTHER : products.productOf(project.name)
  }
  return {
    names: [...new Set(open.map((p) => products.productOf(p.name)))].sort((a, b) => a.localeCompare(b)),
    productOf: (project: string): string => products.productOf(project),
    keyOf: (product: string): string => products.keyOf(product),
    /** the project a product's row leads to: its first repo that is no work repo */
    firstProject: (product: string): string =>
      products.reposOf(product).find((repo) => !products.isWork(repo)) ?? product,
    /** the project a repo is one of; undefined: none the factory knows */
    projectName: (repo: string): string | undefined => projectOf(projects, repo)?.name,
    /** null: no project the factory knows */
    rowOf,
    /** the product a wait or a queue entry names for a repo; a work repo's and an unknown one's is `OTHER_WORK` */
    shownAs: (repo: string): string => rowOf(repo) || OTHER_WORK,
  }
}
