import type { ProductModel } from '@software-factory/contract'
import { useQuery } from '@tanstack/react-query'
import { usePhone } from 'basalt-ui/page'
import { ThingMore } from '@/components/acts/thing-more'
import { FaultCards } from '@/components/overview/faults'
import { Answer, Page, PageHead } from '@/components/page'
import { PageBox } from '@/components/talk/page-box'
import { PRODUCTS } from '@/lib/path'
import { headFacts, stoppedFacts } from '@/lib/product'
import { atWorkQuery, useProductFaults } from '@/queries/now'
import { useProjectIndex } from '@/queries/projects'
import { ProductHours } from './hours'
import { productTabs } from './product-tabs'
import { AtWorkRows, CameOut, OpenPlans, Parts, ProductChats, ProductDocuments, Yours } from './sections'

/**
 * A product's page: how it stands, what came out, its open plans and its day; at the side what is his, what is at work,
 * its chats, documents and parts. Which repo is stopped comes from `/v1/projects`; the rest of the head
 * is one read (`/v1/products/:key`).
 */
export function ProductPage({ product }: { product: ProductModel }) {
  const phone = usePhone()
  const atWork = useQuery(atWorkQuery)
  const faults = useProductFaults(product.repos)
  // the server's sentence names a stop only when every repo is stopped: each stopped one says who, since when and why
  const index = useProjectIndex()
  const stopped = stoppedFacts(product.repos, { projects: index.data?.projects, isError: index.isError })
  return (
    <Page>
      <PageHead title={product.name} parent={PRODUCTS} tools={{ tabs: productTabs(product.key, 'overview') }}>
        <Answer
          testId="product-sentence"
          sentence={product.sentence}
          facts={[...headFacts(product.counts), ...stopped]}
          more={<ThingMore thing={{ kind: 'product', slug: product.key }} label="Product actions" />}
        />
      </PageHead>
      <FaultCards reading={faults} className="pb-6" />
      <div className="@container min-w-0">
        <div className="flex min-w-0 flex-col gap-8 @wide:grid @wide:grid-cols-3 @wide:items-start">
          <div className="flex min-w-0 flex-col gap-8 @wide:col-span-2">
            <CameOut product={product} />
            <OpenPlans product={product} />
            <ProductHours product={product} />
          </div>
          <div className="flex min-w-0 flex-col gap-8">
            <Yours product={product} />
            <AtWorkRows product={product} atWork={atWork} />
            <ProductChats product={product.name} large={phone} />
            <ProductDocuments product={product.name} slug={product.key} />
            <Parts product={product} />
          </div>
        </div>
      </div>
      <PageBox hint="Say what should happen next" about={product.name} of={product.name} />
    </Page>
  )
}
