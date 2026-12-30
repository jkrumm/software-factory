import { useQuery } from '@tanstack/react-query'
import { useControl, useNow } from 'basalt-ui'
import { useChartFocus, useFocusScope } from 'basalt-ui/charts'
import { filter, filters } from 'basalt-ui/controls'
import { useMemo } from 'react'
import { Loading } from '@/components/loading'
import { Answer, EmptyState, Missing, Page, PageHead } from '@/components/page'
import { ShadeKey } from '@/components/products/hours'
import { ProductsList } from '@/components/products/table'
import { failureNote } from '@/lib/api'
import { productsFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { headSentence, HOURS, shownRows, stuckWords, tableRows } from '@/lib/products-table'
import { hhmm } from '@/lib/sealed'
import { atWorkQuery, nowQuery } from '@/queries/now'
import { useProductHeads, useProductsLive } from '@/queries/products'
import { useProjectIndex } from '@/queries/projects'
import { usePlanRoadmap } from '@/queries/roadmap'

const HOUR_MS = 3_600_000

/**
 * All products in one table (`docs/design/products.md`): what each shipped by the hour and how many agents worked on
 * it, what moves, what waits and what is his. Every figure of a product is its head's, so it equals its own page.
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

  const { rows, split } = shownRows(all, { q, only, order })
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
            sentence={headSentence(all, broken !== undefined)}
            facts={[atWork.data ? stuckWords(all) : null, ...unread]}
            testId="products-answer"
          />
        ) : heads.isError ? null : (
          <Answer loading />
        )}
      </PageHead>
      {model ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="flex min-h-5 flex-wrap justify-end gap-x-4 text-xs text-muted-foreground tabular-nums">
            {focus.readout(<ShadeKey />, (hour) => (
              <span>
                {format.time(hour.from.getTime(), { hour: '2-digit', minute: '2-digit' })}:{' '}
                {format.number(hour.shipped)} shipped by all products
              </span>
            ))}
          </p>
          {rows.length === 0 ? (
            <EmptyState tier="line" cause="No product matches these filters." />
          ) : (
            <ProductsList
              rows={rows}
              split={split}
              hours={hours}
              most={Math.max(1, ...all.flatMap((row) => row.shipped))}
              focus={scope}
              roadmap={roadmap.data}
              now={now}
              liveUnread={live.isError && !live.data}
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
