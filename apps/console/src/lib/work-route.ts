import { redirect } from '@tanstack/react-router'
import { productsNamed } from '@/queries/products'
import { CAUSES } from './work-list.ts'
import { oldWorkSearch, productFilterOfRepos } from './work-url.ts'

/**
 * Leads an address of the lists that are gone on to today's words: their filters stay, the chain has its own view and
 * a repo's name becomes its product's.
 */
export async function leadOnToWork(raw: Record<string, unknown>, here: '/work' | '/work/chain'): Promise<void> {
  const to = raw.as === 'chain' ? '/work/chain' : here
  const old = oldWorkSearch(raw, CAUSES)
  const { project, ...rest } = old ?? raw
  const productOf = typeof project === 'string' ? await productsNamed() : null
  // unread, the address keeps its repos: a repo's name in the product filter would match nothing
  if (typeof project === 'string' && productOf) {
    const product = productFilterOfRepos(project, productOf, to === '/work/chain')
    throw redirect({ to, search: { ...rest, product } as never, replace: true })
  }
  if (old || to !== here) throw redirect({ to, search: (old ?? raw) as never, replace: true })
  // nothing to lead on, or the products were not read and `project` stays for a later visit
}
