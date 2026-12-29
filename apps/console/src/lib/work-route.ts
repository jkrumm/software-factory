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
  if (typeof project === 'string') {
    const productOf = await productsNamed()
    const product = productFilterOfRepos(project, productOf, to === '/work/chain')
    throw redirect({ to, search: { ...rest, product } as never, replace: true })
  }
  if (old || to !== here) throw redirect({ to, search: (old ?? raw) as never, replace: true })
}
