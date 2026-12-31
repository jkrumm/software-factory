import { doneCount } from '@software-factory/contract'
import type { PlanRoadmapDone, PlanRoadmapEntry, PlanRoadmapLater, ProductModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { MiniBars } from 'basalt-ui/charts'
import { DividedItem, DividedList, EmptyState, Section } from 'basalt-ui/page'
import { type ReactNode } from 'react'
import { ThingMore } from '@/components/acts/thing-more'
import { Loading } from '@/components/loading'
import { MarkLegend, Marks } from '@/components/mark'
import { Answer, Page, PageHead } from '@/components/page'
import { LINK } from '@/components/project/parts'
import { PageBox } from '@/components/talk/page-box'
import { format } from '@/lib/format'
import { openMarks } from '@/lib/mark'
import { planPage } from '@/lib/plan-page'
import { shippedPoints } from '@/lib/plan-roadmap'
import { broughtWords, plansHead, plansOfProduct, targetsWords } from '@/lib/product-plans'
import { planEnd } from '@/lib/talk'
import { usePlanRoadmap } from '@/queries/roadmap'
import { productTabs } from './product-tabs'
import { BuiltLength } from './sections'
import { useViewHead } from './view-head'

/** The days a plan's row draws of what it shipped, today last. */
const SPARK_DAYS = 8
const SPARK_PX = 28

const SMALL = 'text-xs text-muted-foreground'

/** From the wide width one line: name, steps, count, days, next, end. Below it the name, the steps and what comes next. */
const ROW = 'grid w-full min-w-0 grid-cols-12 items-center gap-x-4 gap-y-1 @wide:gap-y-0'

const day = (at: string): string => format.date(new Date(at), 'long', { year: undefined })

type Columns = readonly [name: string, steps: ReactNode, count: string, days: string, next: string, end: string]

/** The column names; only where a row is one line. */
function Head({ columns: [name, steps, count, days, next, end] }: { columns: Columns }) {
  return (
    <div aria-hidden className={`${ROW} ${SMALL} hidden @wide:grid`}>
      <span className="col-span-3">{name}</span>
      <span className="col-span-3 min-w-0">{steps}</span>
      <span className="col-span-1 text-right">{count}</span>
      <span className="col-span-1">{days}</span>
      <span className="col-span-2">{next}</span>
      <span className="col-span-2 pr-12 text-right">{end}</span>
    </div>
  )
}

function Row({
  plan,
  name,
  outcome,
  steps,
  count,
  days,
  next,
  end,
}: {
  plan: string
  name: string
  outcome: string | null
  steps?: ReactNode
  count: ReactNode
  days?: ReactNode
  next: ReactNode
  end: ReactNode
}) {
  return (
    <DividedItem className="min-w-0">
      <div className={ROW} data-testid="product-plan">
        <div className="order-1 col-span-9 min-w-0 @wide:col-span-3">
          <Link {...planPage(plan)} className={`${LINK} block truncate text-sm`}>
            {name}
          </Link>
          {outcome ? <p className={`truncate ${SMALL}`}>{outcome}</p> : null}
        </div>
        <span className="order-2 col-span-3 text-right text-sm tabular-nums @wide:order-3 @wide:col-span-1">
          {count}
        </span>
        <div className="order-3 col-span-12 min-w-0 @wide:order-2 @wide:col-span-3">{steps}</div>
        <div className="order-4 hidden min-w-0 @wide:col-span-1 @wide:block">{days}</div>
        <span className={`order-5 col-span-7 min-w-0 @wide:col-span-2 @wide:truncate ${SMALL}`}>{next}</span>
        <span className="order-6 col-span-5 flex min-w-0 items-center justify-end gap-1 text-xs whitespace-nowrap tabular-nums @wide:col-span-2">
          <span className="text-muted-foreground">{end}</span>
          <ThingMore thing={{ kind: 'plan', plan }} label={`Actions for ${name}`} />
        </span>
      </div>
    </DividedItem>
  )
}

function OpenRow({
  entry,
  mostBuilt,
  now,
  paused,
}: {
  entry: PlanRoadmapEntry
  /** the most shipped steps of a plan shown: the grey lengths share one scale */
  mostBuilt: number
  now: number
  paused?: boolean
}) {
  const marks = openMarks(entry.plan, {
    steps: entry.steps,
    built: entry.built,
    total: entry.buildTotal,
    now: entry.now,
    end: entry.end,
  })
  // every step shipped: a finished plan has its count and no bar
  const built = entry.built >= entry.buildTotal
  const end = paused ? null : planEnd({ now: entry.now, end: entry.end }, now)
  return (
    <Row
      plan={entry.plan}
      name={entry.name}
      outcome={entry.outcome}
      steps={
        built ? null : (
          <div className="flex min-w-0 items-center gap-2">
            {entry.built > 0 ? <BuiltLength share={entry.built / mostBuilt} /> : null}
            {marks.length > 0 ? (
              <div className="min-w-0 flex-1">
                <Marks name={entry.name} marks={marks} />
              </div>
            ) : null}
          </div>
        )
      }
      count={`${entry.built} of ${entry.buildTotal}`}
      days={
        <MiniBars
          points={shippedPoints(entry).slice(-SPARK_DAYS)}
          height={SPARK_PX}
          sentence={`Steps of ${entry.name} shipped on each of the last ${SPARK_DAYS} days`}
        />
      }
      next={entry.next}
      end={paused ? 'paused' : (end ?? 'not known')}
    />
  )
}

function DoneRow({ plan }: { plan: PlanRoadmapDone }) {
  const targets = targetsWords(plan)
  return (
    <Row
      plan={plan.plan}
      name={plan.name}
      outcome={plan.outcome}
      steps={targets ? <span className="text-sm tabular-nums">{targets} targets met</span> : null}
      count={doneCount(plan).built}
      next={broughtWords(plan)}
      end={day(plan.at)}
    />
  )
}

function LaterRow({ plan }: { plan: PlanRoadmapLater }) {
  return (
    <Row
      plan={plan.plan}
      name={plan.name}
      outcome={plan.outcome}
      count={plan.rows}
      next={plan.when ?? 'Not being built yet'}
      end="later"
    />
  )
}

function Group({
  title,
  count,
  columns,
  children,
}: {
  title: string
  count: number
  columns: Columns
  children: ReactNode
}) {
  return (
    <Section title={title} count={count}>
      <div className="flex min-w-0 flex-col gap-1">
        <Head columns={columns} />
        <DividedList label={`${title} plans`} padding="compact">
          {children}
        </DividedList>
      </div>
    </Section>
  )
}

/** The Plans tab of a product: one row a plan, open, paused, finished lately and for later. */
export function PlansPage({ product }: { product: ProductModel }) {
  const roadmap = usePlanRoadmap()
  const bar = useViewHead(product, 'Plans')
  const now = useNow(60_000)
  const plans = roadmap.data ? plansOfProduct(roadmap.data, product.name) : null
  const head = plans ? plansHead(plans) : null
  const mostBuilt = Math.max(1, ...[...(plans?.open ?? []), ...(plans?.paused ?? [])].map((one) => one.built))
  const open: Columns = [
    'Plan',
    <MarkLegend key="key" steps={(plans?.open ?? []).flatMap((one) => one.steps)} />,
    'shipped',
    `last ${SPARK_DAYS} days`,
    'what comes next',
    'ends',
  ]
  return (
    <Page>
      <PageHead {...bar} tools={{ tabs: productTabs(product.key, 'plans') }}>
        <Answer
          testId="plans-sentence"
          loading={!head && !roadmap.isError}
          sentence={head?.sentence ?? 'The plans were not read'}
          facts={head?.facts ?? []}
        />
      </PageHead>
      <div className="@container flex min-w-0 flex-col gap-8">
        {plans ? (
          <>
            {plans.open.length > 0 ? (
              <Group title="Open" count={plans.open.length} columns={open}>
                {plans.open.map((entry) => (
                  <OpenRow key={entry.plan} entry={entry} mostBuilt={mostBuilt} now={now} />
                ))}
              </Group>
            ) : (
              <EmptyState tier="line" cause="No plan is open. Say in a chat what you want built." />
            )}
            {plans.paused.length > 0 ? (
              <Group title="Paused by you" count={plans.paused.length} columns={open}>
                {plans.paused.map((entry) => (
                  <OpenRow key={entry.plan} entry={entry} mostBuilt={mostBuilt} now={now} paused />
                ))}
              </Group>
            ) : null}
            {plans.done.length > 0 ? (
              <Group
                title="Finished lately"
                count={plans.done.length}
                columns={['Plan', 'targets', 'steps', '', 'what it brought', 'ended']}
              >
                {plans.done.map((plan) => (
                  <DoneRow key={plan.plan} plan={plan} />
                ))}
              </Group>
            ) : null}
            {plans.later.length > 0 ? (
              <Group
                title="Later"
                count={plans.later.length}
                columns={['Plan', '', 'steps', '', 'what it waits for', '']}
              >
                {plans.later.map((plan) => (
                  <LaterRow key={plan.plan} plan={plan} />
                ))}
              </Group>
            ) : null}
          </>
        ) : roadmap.isError ? (
          <EmptyState tier="line" cause="Not read. Reload the page to try again." />
        ) : (
          <Loading what="the plans" height={240} />
        )}
      </div>
      <PageBox hint="Say what should happen next" about={product.name} of={product.name} />
    </Page>
  )
}
