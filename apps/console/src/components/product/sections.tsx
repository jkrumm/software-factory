import { Link, linkOptions } from '@tanstack/react-router'
import type { AtWork, NowModel, RepoLive } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { MiniBars } from 'basalt-ui/charts'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { type ReactNode, useState } from 'react'
import { Skeleton } from '@/components/kit/skeleton'
import { DocumentRows, PlanName } from '@/components/library/row'
import { BuildNext } from '@/components/overview/build-next'
import { Bar, PartKey } from '@/components/overview/delivery'
import { ShippedRows } from '@/components/shipped/rows'
import { ChatRow } from '@/components/talk/chat-rail'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { PlusIcon } from '@phosphor-icons/react'
import { STATION_NAMES } from '@/lib/at-work'
import { causeWords, minuteWords, piecesOf, shipWords } from '@/lib/delivery'
import { deliveryFilters, libraryFilters, queueFilters } from '@/lib/filters'
import { plansByProduct } from '@/lib/now-products'
import {
  behindWords,
  CAN_START_SHOWN,
  PLANS_SHOWN,
  chatTargetOf,
  productChats,
  productDocuments,
  seenLines,
  SHIPS_SHOWN,
} from '@/lib/product'
import { agoWords } from '@/lib/issue'
import { nextWords } from '@/lib/queue'
import { hhmm } from '@/lib/sealed'
import { listOf } from '@/lib/shipped'
import { format } from '@/lib/format'
import { useLibrary } from '@/queries/library'
import { useProductShipped, useQueueList, useWayWeek } from '@/queries/products'
import { usePlanRoadmap } from '@/queries/roadmap'
import { useAllThreads } from '@/queries/threads'
import { STATE_LABELS } from '@software-factory/contract'

/** The parts of a product's page. A part that holds nothing is not drawn; one whose read failed says so. */

// py: 24 px to hit on a line of text
const LINK = 'rounded-sm py-0.5 underline-offset-4 focus-ring hover:underline'
const QUIET = 'text-sm text-muted-foreground'
type Row = NonNullable<RowListProps['items']>[number]

/** A part whose read is out or failed, in its own frame; null: it has answered. */
export function unread(title: string, query: { data: unknown; isError: boolean }, height = 64): ReactNode {
  if (query.data !== undefined) return null
  return (
    <Section title={title}>
      {query.isError ? <p className={QUIET}>Not read. Reload the page to try again.</p> : <Skeleton height={height} />}
    </Section>
  )
}

/** The live change of each repo, with what waits behind it. */
export function UsersHave({ repos }: { repos: readonly RepoLive[] }) {
  const now = useNow(60_000)
  // several repos nothing is known of, for one reason, are one line
  const [head] = repos
  const unknown =
    head &&
    repos.length > 1 &&
    repos.every((repo) => !repo.change && !repo.known && behindWords(repo) === behindWords(head))
  const lines = unknown ? [{ ...head, repo: repos.map((repo) => repo.repo).join(', ') }] : repos
  return (
    <Section title="What its users have">
      <RowList
        size={48}
        label="What its users have"
        items={lines.map((repo): Row => {
          const since = repo.since
            ? `Live since ${format.date(Date.parse(repo.since), 'day')} (${agoWords(repo.since, now)}). `
            : ''
          const words = `${since}${behindWords(repo) ?? ''}`
          const row = {
            key: repo.repo,
            // a repo nothing is known of has only the words why
            label: repo.change?.title ?? (repo.known ? 'None of the recorded changes is live.' : words),
            ...(repo.change || repo.known ? { detail: words } : {}),
            ...(repos.length > 1 ? { place: repo.repo } : {}),
            data: { 'data-testid': 'live-repo' },
          }
          if (!repo.change) return row
          const id = repo.change.issue.replace('issue_', '')
          return { ...row, href: navTarget(linkOptions({ to: '/issues/$id', params: { id } })) }
        })}
      />
    </Section>
  )
}

const CLOCK_ROWS = [
  { key: 'shipped', label: 'Shipped', figure: 'shipped24h', series: 'shippedPerBucket' },
  { key: 'atWork', label: STATE_LABELS.atWork, figure: 'atWork', series: 'atWorkPerBucket' },
  { key: 'queued', label: STATE_LABELS.queued, figure: 'queued', series: 'queuedPerBucket' },
] as const

/** Shipped, at work and queued on the Overview's hours, one column an hour. */
export function ProductClock({ model, product }: { model: NowModel; product: string }) {
  const row = model.products.find((one) => one.product === product)
  const moved = CLOCK_ROWS.some(({ series }) => row?.[series]?.some((value) => value > 0))
  if (!row || !moved) return null
  const [first] = model.buckets
  return (
    <Section title="The last 24 hours">
      {/* the strips stop growing at this width: the hours under them have to stop there too */}
      <div className="flex max-w-2xl min-w-0 flex-col gap-2" data-testid="product-clock">
        {CLOCK_ROWS.map(({ key, label, figure, series }, at) => {
          const values = row[series]
          const now = row[figure]
          return (
            <div key={key} data-clock={key} className="flex min-w-0 items-start gap-3">
              <span className="flex h-8 w-20 shrink-0 items-end text-xs text-muted-foreground">{label}</span>
              <div className="min-w-0 flex-1">
                {values ? (
                  <MiniBars
                    points={values.map((value, i) => ({
                      value,
                      label: model.buckets[i] ? hhmm(Date.parse(model.buckets[i].from)) : '',
                    }))}
                    height={first && at === CLOCK_ROWS.length - 1 ? 48 : 32}
                    // the hours stand under the last strip, as wide as its bars
                    {...(first && at === CLOCK_ROWS.length - 1
                      ? { axisLabels: [hhmm(Date.parse(first.from)), '', 'now'] as const }
                      : {})}
                    highlight={-1}
                    sentence={`${label} by the hour, ${now ?? 'unknown'} now`}
                  />
                ) : (
                  <p className="text-xs text-muted-foreground">Not read</p>
                )}
              </div>
              <span className="flex h-8 w-10 shrink-0 items-end justify-end font-semibold tabular-nums">
                {now ?? '–'}
              </span>
            </div>
          )
        })}
      </div>
    </Section>
  )
}

/** The changes of the week a person can see, those with a picture first. */
export function CameOut({ product }: { product: string }) {
  const query = useProductShipped(product, 7)
  const title = 'Came out this week'
  if (!query.data) return unread(title, query)
  const lines = seenLines(query.data.lines)
  if (lines.length === 0) return null
  return (
    <Section title={title}>
      <div className="@container flex min-w-0 flex-col gap-2">
        <ShippedRows lines={lines.slice(0, SHIPS_SHOWN)} label={title} />
        <Link {...listOf({ window: '7d', product })} className={`${LINK} self-start text-sm`}>
          All {query.data.total} shipped this week
        </Link>
      </div>
    </Section>
  )
}

const GROUP = 'text-xs font-medium text-muted-foreground'

/** The open plans, the changes at work with their station, and what can start. */
export function Moves({
  product,
  atWork,
}: {
  product: string
  atWork: { data: AtWork | undefined; isError: boolean }
}) {
  const now = useNow(30_000)
  const plans = usePlanRoadmap()
  const queue = useQueueList()
  const [every, setEvery] = useState(false)
  if (!plans.data || !atWork.data || !queue.data) {
    const failed = plans.isError || atWork.isError || queue.isError
    // about the height of a part with plans and work, so what follows stays where it is
    return unread('Moves', { data: undefined, isError: failed }, 320)
  }
  const open = plansByProduct(plans.data)[product] ?? []
  const agents = atWork.data.agents.filter((agent) => agent.product === product)
  const canStart = (queue.data.entries ?? []).filter((entry) => entry.canStart)
  const mine = canStart.filter((entry) => entry.product === product)
  const unreadQueue = queue.data.entries === null
  if (open.length === 0 && agents.length === 0 && mine.length === 0 && !unreadQueue) return null
  return (
    <Section title="Moves">
      <div className="flex min-w-0 flex-col gap-4">
        {open.length > 0 ? (
          <div className="min-w-0">
            <RowList
              size={32}
              title="Open plans"
              items={(every ? open : open.slice(0, PLANS_SHOWN)).map((plan) => ({
                key: plan.plan,
                label: plan.name,
                detail: plan.words,
                href: navTarget(linkOptions({ to: '/projects/$name/plan', params: { name: plan.project } })),
              }))}
            />
            {open.length > PLANS_SHOWN ? (
              <Button variant="ghost" size="sm" aria-expanded={every} onClick={() => setEvery(!every)}>
                {every ? `The first ${PLANS_SHOWN}` : `All ${open.length} open plans`}
              </Button>
            ) : null}
          </div>
        ) : null}
        {agents.length > 0 ? (
          <div className="min-w-0">
            <RowList
              size={48}
              title={STATE_LABELS.atWork}
              items={agents.map((agent) => ({
                key: agent.issue,
                label: agent.title,
                detail: agent.station === 'unknown' ? 'Station not known' : STATION_NAMES[agent.station],
                ...(agent.since ? { value: agoWords(agent.since, now) } : {}),
                href: navTarget(linkOptions({ to: '/issues/$id', params: { id: agent.issue.replace('issue_', '') } })),
                ...(agent.agent
                  ? {
                      secondAct: {
                        label: 'Agent',
                        href: navTarget(linkOptions({ to: '/agents/$id', params: { id: agent.agent } })),
                      },
                    }
                  : {}),
              }))}
            />
          </div>
        ) : null}
        {unreadQueue ? <p className={QUIET}>What can start was not read.</p> : null}
        {mine.length > 0 ? (
          <div className="min-w-0">
            <p className={GROUP}>{STATE_LABELS.canStart}</p>
            <DividedList label={STATE_LABELS.canStart} padding="compact">
              {mine.slice(0, CAN_START_SHOWN).map((entry) => (
                <DividedItem key={entry.issue} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <Link
                    to="/issues/$id"
                    params={{ id: entry.issue.replace('issue_', '') }}
                    className={`${LINK} min-w-0 flex-1 basis-48 wrap-anywhere`}
                  >
                    {entry.title}
                  </Link>
                  <BuildNext
                    issue={entry.issue}
                    title={entry.title}
                    next={entry.next !== null}
                    words={entry.next ? nextWords(entry, canStart) : ''}
                    old={queue.isError || queue.data.look.state !== 'ok'}
                  />
                </DividedItem>
              ))}
            </DividedList>
            {mine.length > CAN_START_SHOWN ? (
              <Link to="/work/queued" {...queueFilters.field.product.link(product)} className={`${LINK} text-sm`}>
                All {mine.length} that can start
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </Section>
  )
}

/** Its bar of Delivery over the last 7 days, the median to live and its largest lost time. */
export function ItsWay({ product }: { product: string }) {
  const query = useWayWeek()
  const title = 'Its way, last 7 days'
  if (!query.data) return unread(title, query)
  const row = query.data.products.find((one) => one.product === product)
  if (!row || row.ships === 0) return null
  const lost = row.topLost
  const pieces = row.parts && row.sum ? piecesOf(row.parts, row.sum) : []
  return (
    <Section title={title}>
      <div className="flex min-w-0 flex-col gap-2" data-testid="product-way">
        {row.parts && pieces.length > 0 ? (
          <>
            <Bar pieces={pieces} />
            <PartKey parts={row.parts} />
            <p className="text-xs text-muted-foreground">Average recorded time of one ship</p>
          </>
        ) : null}
        <p className="text-sm tabular-nums">
          {row.median === null ? shipWords(row.ships) : `Filed to live, median ${minuteWords(row.median)}`}
        </p>
        {lost ? (
          <p className={`${QUIET} tabular-nums`}>
            Largest lost time: {causeWords(lost)}, {minuteWords(lost.minutes)} in all
          </p>
        ) : null}
        <Link
          to="/results/delivery"
          {...deliveryFilters.field.product.link(product)}
          className={`${LINK} self-start text-sm`}
        >
          Delivery
        </Link>
      </div>
    </Section>
  )
}

/** The product's chats: the open ones, the ended ones behind their number, and a new one for it. */
export function ProductChats({ product, large }: { product: string; large: boolean }) {
  const query = useAllThreads()
  const now = new Date(useNow(60_000))
  const [all, setAll] = useState(false)
  if (!query.data) return unread('Chats', query)
  const target = chatTargetOf(query.data.on, product)
  const { open, ended } = productChats(query.data.threads, target.slug)
  if (!target.on && open.length === 0 && ended.length === 0) return null
  return (
    <Section title="Chats">
      <div className="flex min-w-0 flex-col gap-1" data-testid="product-chats">
        {[...open, ...(all ? ended : [])].map((chat) => (
          <ChatRow key={chat.thread} chat={chat} current={false} oneLine={false} large={large} now={now} />
        ))}
        {ended.length > 0 ? (
          <Button variant="ghost" size="sm" className="self-start" aria-expanded={all} onClick={() => setAll(!all)}>
            {ended.length} ended
          </Button>
        ) : null}
        {target.on ? (
          <Link
            to="/chats"
            // oxlint-disable-next-line basalt/router-search -- `for` and `new` are that route's own validated params, no store field holds them; no basalt-ui gap
            search={{ for: target.slug, new: true }}
            className={`${buttonVariants({ variant: 'secondary', size: 'sm' })} self-start`}
          >
            <PlusIcon aria-hidden />
            New chat
          </Link>
        ) : null}
      </div>
    </Section>
  )
}

/** The current documents by plan, at most eight, in the rows of the Library. */
export function ProductDocuments({ product }: { product: string }) {
  const query = useLibrary(product)
  const now = useNow(60_000)
  if (!query.data) return unread('Documents', query)
  const { groups, total } = productDocuments(query.data)
  if (groups.length === 0) return null
  return (
    <Section title="Documents">
      <div className="@container flex min-w-0 flex-col gap-3" data-testid="product-documents">
        {groups.map(({ group, documents }) => (
          <div key={group.plan ?? ''} className="min-w-0">
            <p className="text-sm font-semibold wrap-anywhere">
              <PlanName group={group} />
            </p>
            <DocumentRows
              documents={documents}
              sent={new Map()}
              planSteps={group.total}
              planName={group.name}
              now={now}
            />
          </div>
        ))}
        <Link to="/documents" {...libraryFilters.field.product.link(product)} className={`${LINK} self-start text-sm`}>
          All {total}
        </Link>
      </div>
    </Section>
  )
}
