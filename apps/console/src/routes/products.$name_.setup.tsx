import { Loading } from '@/components/loading'
import { createFileRoute, Navigate } from '@tanstack/react-router'
import * as z from 'zod'
import { Answer, Page, PageHead, Missing } from '@/components/page'
import { productTabs } from '@/components/product/product-tabs'
import { PRODUCTS } from '@/lib/path'
import { SetupAnswer, SetupBody } from '@/components/product/setup-view'
import { SetupPace } from '@/components/product/setup-pace'
import { failureNote } from '@/lib/api'
import { chatTargetOf, keyOfProduct, productAt } from '@/lib/product'
import { warm } from '@/queries/client'
import { productsLiveQuery, useProductsLive } from '@/queries/products'
import { useThreads } from '@/queries/threads'

const Search = z.object({ repo: z.string().optional().catch(undefined) })

/** A product's setup: one repo's settings as a form, with its health beside them (`?repo=` picks the part). */
export const Route = createFileRoute('/products/$name_/setup')({
  validateSearch: Search,
  loader: () => warm(productsLiveQuery),
  component: ProductSetup,
})

function ProductSetup() {
  const { name } = Route.useParams()
  const { repo } = Route.useSearch()
  const navigate = Route.useNavigate()
  const live = useProductsLive()
  const threads = useThreads()
  const found = live.data ? productAt(live.data.products, name) : undefined
  // no such product: its own page says so and offers the nearest
  if (live.data && !found) return <Navigate to="/products/$name" params={{ name }} replace />
  if (!found) {
    return (
      <Page>
        <PageHead title={name} parent={PRODUCTS}>
          {live.isError ? null : <Answer loading />}
        </PageHead>
        {live.isError ? (
          <Missing
            says="The products did not load"
            why={failureNote(live.error)}
            action={{ label: 'Try again', onClick: () => void live.refetch() }}
          />
        ) : (
          <Loading what="the project" rows={12} />
        )}
      </Page>
    )
  }
  const key = keyOfProduct(found)
  if (key !== name) return <Navigate to="/products/$name/setup" params={{ name: key }} search={true} replace />
  const repos = found.repos.map((one) => one.repo)
  const part = repos.find((one) => one === repo) ?? repos[0]
  const target = threads.data ? chatTargetOf(threads.data.on, key) : null
  return (
    <Page>
      <PageHead title={found.product} parent={PRODUCTS} tools={{ tabs: productTabs(key, 'setup') }}>
        {part ? (
          <SetupAnswer repo={part} name={repos.length > 1 ? part : found.product} />
        ) : (
          <Answer sentence={`${found.product} has no repo`} />
        )}
      </PageHead>
      {part ? (
        <SetupBody
          repo={part}
          repos={repos}
          chat={target?.on ? target.slug : null}
          top={<SetupPace productKey={key} />}
          // oxlint-disable-next-line basalt/router-search -- the one key of this route, no basalt-ui gap
          onPart={(next) => void navigate({ search: { repo: next }, replace: true, resetScroll: false })}
        />
      ) : null}
    </Page>
  )
}
