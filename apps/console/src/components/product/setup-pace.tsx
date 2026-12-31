import { useNow } from 'basalt-ui'
import { Facts, Section } from 'basalt-ui/page'
import { paceFacts } from '@/components/products/pace'
import { tableRows } from '@/lib/products-table'
import { useProduct, useProductsLive } from '@/queries/products'
import { useProjectIndex } from '@/queries/projects'
import { usePlanRoadmap } from '@/queries/roadmap'

/** How long the product's work lasts, where its next plan stands and since when it is live. */
export function SetupPace({ productKey }: { productKey: string }) {
  const product = useProduct(productKey)
  const index = useProjectIndex()
  const roadmap = usePlanRoadmap()
  const live = useProductsLive()
  const now = useNow(30_000)
  if (!product.data) {
    return product.isError ? (
      <Section title="Pace">
        <Facts rows={[{ label: 'Pace', value: 'not read' }]} />
      </Section>
    ) : null
  }
  // a fact shows once its read answered: an hours figure without the pauses would turn into "Paused by you"
  if ([index, roadmap, live].some((read) => read.isPending)) return null
  const [row] = tableRows({
    heads: [product.data],
    atWork: undefined,
    down: new Set(),
    projects: index.data?.projects,
    roadmap: roadmap.data,
    live: live.data,
    other: undefined,
  })
  const facts = row
    ? paceFacts(row, now, {
        lasts: index.isError && !index.data,
        plan: roadmap.isError && !roadmap.data,
        live: live.isError && !live.data,
      })
    : []
  if (facts.length === 0) return null
  return (
    <Section title="Pace">
      <Facts rows={facts} />
    </Section>
  )
}
