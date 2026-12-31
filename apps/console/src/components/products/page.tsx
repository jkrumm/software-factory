import { useQuery } from '@tanstack/react-query'
import { useControl, useNow } from 'basalt-ui'
import { useChartFocus, useFocusScope } from 'basalt-ui/charts'
import { filter, filters } from 'basalt-ui/controls'
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { Loading } from '@/components/loading'
import { Answer, EmptyState, Missing, Page, PageHead } from '@/components/page'
import { ShadeKey } from '@/components/products/hours'
import { ProductsList } from '@/components/products/table'
import { failureNote } from '@/lib/api'
import { productsFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { headFigures, headSentence, type Held, holdOrder, HOURS, shownRows, tableRows } from '@/lib/products-table'
import { hhmm } from '@/lib/sealed'
import { listOf } from '@/lib/shipped'
import { LINK } from '@/components/project/parts'
import { atWorkQuery, nowQuery } from '@/queries/now'
import { useProductHeads, useProductsLive } from '@/queries/products'
import { useProjectIndex } from '@/queries/projects'
import { usePlanRoadmap } from '@/queries/roadmap'

const HOUR_MS = 3_600_000

/**
 * All products in one table (`docs/design/products.md`): what each shipped by the hour and how many agents worked on
 * it, what moves, what waits and what is his. Every figure of a product is its head's, so it equals its own page. The
 * order of a first whole reading holds while the page is open.
 */
export function ProductsPage() {
  const heads = useProductHeads()
  const atWork = useQuery(atWorkQuery)
  const index = useProjectIndex()
  const roadmap = usePlanRoadmap()
  const live = useProductsLive()
  const factory = useQuery(nowQuery('24h'))
  const [q] = useControl(productsFilters.field.q)
  const [only] = useControl(productsFilters.field.only)
  const [order] = useControl(productsFilters.field.order)
  const now = useNow(30_000)
  const broken = factory.data?.faults?.names

  const model = heads.data
  const all = useMemo(
    () =>
      model
        ? tableRows({
            heads: model.products,
            atWork: atWork.data,
            down: new Set(broken),
            projects: index.data?.projects,
            roadmap: roadmap.data,
            live: live.data,
            other: factory.data?.other,
          })
        : [],
    [model, atWork.data, broken, index.data, roadmap.data, live.data, factory.data],
  )
  const hours = useMemo(() => {
    if (!model) return []
    const from = Date.parse(model.from)
    return Array.from({ length: HOURS }, (_, i) => ({
      from: new Date(from + i * HOUR_MS),
      shipped: all.reduce((sum, row) => sum + (row.shipped[i] ?? 0), 0),
    }))
  }, [model, all])
  const scope = useFocusScope(hours, {
    announce: (hour) => `${hhmm(+hour.from)}: ${hour.shipped} shipped by all products`,
  })
  const focus = useChartFocus(scope)

  const [held, setHeld] = useState<Held | null>(null)
  // a first order waits for who is broken, else a broken product would not lead for as long as the page is open
  const settled = model !== undefined && !atWork.isPending && !factory.isPending
  if (settled && held?.order !== order) setHeld(holdOrder(all, order))
  const { rows, split } = shownRows(all, { q, only }, held?.order === order ? held : holdOrder(all, order))
  const figures = headFigures(all, broken !== undefined)
  const unread = [
    index.isError && !index.data ? 'The projects were not read.' : null,
    roadmap.isError && !roadmap.data ? 'The plans were not read.' : null,
    atWork.isError && !atWork.data ? 'Who is stuck was not read.' : null,
    factory.isError && !factory.data ? 'The faults and the work repos were not read.' : null,
    live.isError && !live.data ? 'Live since was not read.' : null,
  ]

  return (
    <Page>
      <PageHead
        title="Products"
        tools={{
          search: { state: productsFilters.field.q, label: 'Search products' },
          controls: filters([filter(productsFilters.field.only, 'Only'), filter(productsFilters.field.order, 'Order')]),
        }}
      >
        {model ? (
          <Answer
            sentence={headSentence(all)}
            facts={[
              figures.yours > 0 ? (
                <Link key="yours" to="/yours" className={LINK}>
                  {figures.yours} {figures.yours === 1 ? 'waits' : 'wait'} for you
                </Link>
              ) : (
                'nothing waits for you'
              ),
              figures.broken,
              <Link key="shipped" {...listOf({ window: '24h' })} className={LINK}>
                {format.number(figures.shipped)} shipped in 24 hours
              </Link>,
              ...unread,
            ]}
            testId="products-answer"
          />
        ) : heads.isError ? null : (
          <Answer loading />
        )}
      </PageHead>
      {model ? (
        <div className="flex min-w-0 flex-col gap-2">
          {rows.length === 0 ? (
            <EmptyState tier="line" cause="No product matches these filters." />
          ) : (
            <ProductsList
              rows={rows}
              split={split}
              hours={hours}
              most={Math.max(1, ...all.flatMap((row) => row.shipped))}
              focus={scope}
              key24={focus.readout(<ShadeKey />, (hour) => (
                <span>
                  {format.time(hour.from.getTime(), { hour: '2-digit', minute: '2-digit' })}:{' '}
                  {format.number(hour.shipped)} shipped
                </span>
              ))}
              now={now}
              unread={{
                lasts: index.isError && !index.data,
                plan: roadmap.isError && !roadmap.data,
                live: live.isError && !live.data,
              }}
            />
          )}
        </div>
      ) : heads.isError ? (
        <Missing
          says="The products did not load"
          why={failureNote(heads.error)}
          action={{ label: 'Try again', onClick: () => void heads.refetch() }}
        />
      ) : (
        <Loading what="the products" rows={12} />
      )}
    </Page>
  )
}
