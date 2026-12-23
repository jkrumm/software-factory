import { Link, linkOptions } from '@tanstack/react-router'
import { Bars } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Card, CardBand, CardLink } from 'basalt-ui/ui/card'
import { Swatch } from 'basalt-ui/ui/status'
import type { ReactNode } from 'react'
import { type ProjectPageModel, REASONS } from '@software-factory/contract'
import { useIsPeeked } from '@/components/peek/use-peeked'
import { EmptyState, Lozenge, Skeleton } from '@/components/kit'
import { Age } from '@/components/kit/issue-parts'
import { KindBadge } from '@/components/kit/kind-badge'
import { Meter } from 'basalt-ui/ui/meter'
import { SERIES } from '@/components/kit/series'
import { TONE_TEXT } from '@/components/kit/tone'
import { cardsOf, type FlowCard, LIST_LABEL, numberOf } from '@/lib/flow'
import { useNow } from 'basalt-ui'
import { dayLabels, firstRows, type Lamp, lampsOf, ownsCard, WAITS_ON_YOU, waitWords, weekWords } from '@/lib/project'
import { projectWorkSearch } from '@/lib/work-url'
import { useProjectHygiene, useProjectPage, useProjectPlan } from '@/queries/projects'
import { useRunway } from '@/queries/runway'
import { useFlow } from '@/queries/work'
import { LAMP, LINK } from './parts'
import { ScreenLink } from './tab-link'

/** How many of the newest ships the Shipped card names; the rest are in Work. */
const NEWEST_SHIPPED = 3
/** The seven daily bars, their counts and their weekdays. */
const BARS_HEIGHT = 96

const tabTarget = (name: string, tab: Lamp['tab']) =>
  navTarget(
    tab === 'plan'
      ? linkOptions({ to: '/projects/$name/plan', params: { name } })
      : linkOptions({ to: '/projects/$name/health', params: { name } }),
  )

/** Production, the checks and the plan: a lamp, a verdict and one clause, each card a link to the tab with the detail. */
function Lamps({ name, lamps, desk }: { name: string; lamps: readonly Lamp[]; desk: boolean }) {
  return (
    <ul aria-label="Health" className={cn('grid gap-3', desk ? 'grid-cols-3' : '@regular:grid-cols-2')}>
      {lamps.map((lamp) => (
        <li key={lamp.key} className={cn('grid min-w-0', !desk && lamp.key === 'plan' && '@regular:col-span-2')}>
          <Card>
            <CardLink
              href={tabTarget(name, lamp.tab)}
              label={[`${lamp.title}.`, lamp.warning, lamp.text].filter(Boolean).join(' ')}
            />
            <div className="flex h-full min-w-0 items-start gap-2">
              {/* a box as tall as the title's line, so the lamp sits beside the verdict and not above it */}
              <span className="flex h-6 shrink-0 items-center">
                <Swatch color={LAMP[lamp.tone]} />
              </span>
              <span className="grid min-w-0 flex-1 content-start gap-1">
                <span className="text-md font-semibold tracking-tight">{lamp.title}</span>
                <span className="text-sm text-muted-foreground">
                  {lamp.warning ? <span className={TONE_TEXT.warn}>{lamp.warning} </span> : null}
                  {lamp.text}{' '}
                  {lamp.action ? (
                    <span className={cn('whitespace-nowrap', TONE_TEXT.accent)}>{lamp.action}</span>
                  ) : null}
                </span>
                {lamp.share === null ? null : (
                  <Meter
                    bare
                    aria-hidden="true"
                    sentence="Share of the plan that is done"
                    value={lamp.share}
                    max={1}
                    tone="neutral"
                  />
                )}
              </span>
            </div>
          </Card>
        </li>
      ))}
    </ul>
  )
}

/** The frame of one column: its title, the count behind it, and the rows. */
function ListCard({
  title,
  summary,
  className,
  children,
}: {
  title: string
  summary?: string | undefined
  className?: string | undefined
  children: ReactNode
}) {
  return (
    <section aria-label={title} className={cn('grid min-w-0', className)}>
      <Card flush>
        <CardBand title={title} headingLevel={2} {...(summary ? { subtitle: summary } : {})} />
        {/* the lines' own padding brings their words to the head's inset, which is narrower on a phone */}
        <div className="grid min-w-0 content-start gap-1 px-1 pb-2 @regular:px-2">{children}</div>
      </Card>
    </section>
  )
}

/** One Issue as a line: its title, what stands beside it, and why it waits when it does. The whole line opens it. */
function Row({
  number,
  title,
  aside,
  why,
  detail,
}: {
  number: number
  title: string
  aside: ReactNode
  /** why it waits, in a few words */
  why?: string | null
  /** the whole reason, on the line's tooltip */
  detail?: string | null
}) {
  const selected = useIsPeeked(number)
  return (
    <li
      aria-current={selected ? 'true' : undefined}
      className={cn('min-w-0 rounded-md transition-colors hover:bg-accent', selected && 'bg-accent')}
    >
      <Link
        to="/issues/$id"
        params={{ id: String(number) }}
        className="grid min-w-0 rounded-md px-2 py-1.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="flex min-w-0 items-baseline gap-2 text-sm">
          {/* the whole title on a phone, two lines of it from there on */}
          <span className="min-w-0 flex-1 font-medium wrap-anywhere @regular:line-clamp-2" title={title}>
            {title}
          </span>
          {aside}
        </span>
        {why ? (
          <span
            className={cn('text-xs', why === WAITS_ON_YOU ? TONE_TEXT.warn : 'text-muted-foreground')}
            title={detail ?? undefined}
          >
            {why}
          </span>
        ) : null}
      </Link>
    </li>
  )
}

/** The hairlines between a card's lines. */
function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="grid min-w-0 divide-y divide-border">
      {children}
    </ul>
  )
}

/** The count of what a list holds beyond its lines, as the link that opens them in Work. */
function More({ name, count, tab }: { name: string; count: number; tab?: 'done' }) {
  if (count <= 0) return null
  return (
    <Link
      to="/work"
      search={projectWorkSearch(name, tab) as never}
      className={cn(LINK, 'min-h-6 content-center justify-self-start px-2 text-sm', TONE_TEXT.accent)}
    >
      {count} more in Work →
    </Link>
  )
}

/** The first five Issues of one count; with `kinds` each line says what kind of Issue it is. */
function OpenList({
  name,
  label,
  cards,
  kinds = false,
  now,
}: {
  name: string
  label: string
  cards: readonly FlowCard[]
  kinds?: boolean
  now: number
}) {
  const { shown, more } = firstRows(cards)
  // the card's own line says there are none
  if (shown.length === 0) return null
  return (
    <>
      <Rows label={label}>
        {shown.map((card) => (
          <Row
            key={card.key}
            number={card.number}
            title={card.title}
            why={card.reason && card.word ? waitWords(card.word) : null}
            detail={card.reason}
            aside={
              <>
                {/* a phone gives the width to the title */}
                {kinds ? (
                  <span className="hidden @regular:inline-flex">
                    <KindBadge kind={card.kind} />
                  </span>
                ) : null}
                <Age since={card.since} now={now} short />
              </>
            }
          />
        ))}
      </Rows>
      <More name={name} count={more} />
    </>
  )
}

/**
 * Seven daily bars, the change against the week before and the newest three. The count under them opens Work's Done tab,
 * so it is of what that tab lists (the last day), not of the week.
 */
function Shipped({
  name,
  page,
  closed,
  now,
  className,
}: {
  name: string
  page: ProjectPageModel
  /** the project's Issues on Work's Done tab; null until that read has arrived */
  closed: readonly FlowCard[] | null
  now: number
  className?: string | undefined
}) {
  const { days, before, items } = page.shipped
  const total = days.reduce((sum, n) => sum + n, 0)
  const labels = dayLabels(page.at)
  const newest = items.slice(0, NEWEST_SHIPPED)
  const named = new Set(newest.map((item) => numberOf(item.id)))
  const more = (closed ?? []).filter((card) => !named.has(card.number)).length
  return (
    <ListCard
      title="Shipped"
      summary={total + before > 0 ? weekWords(total, before) : '0 in 7 days'}
      className={className}
    >
      {total > 0 ? (
        <div className="min-w-0 px-2">
          {/* every bar carries its count, so there is nothing a tooltip would add and a phone loses nothing */}
          <Bars
            label="Issues shipped per day, the last 7 days of 24 hours"
            height={BARS_HEIGHT}
            axes="x"
            tooltip={false}
            // headroom for the count above the tallest bar, and no tick row for a count to keep off: there is no y axis
            y={{ domain: ([, most]) => [0, most * 1.3], ticks: [] }}
            data={days.map((count, i) => ({ day: i === days.length - 1 ? 'Now' : (labels[i] ?? ''), count }))}
            x={{ value: (row) => row.day }}
            series={[
              {
                mark: 'bar',
                key: 'shipped',
                label: 'Shipped',
                color: SERIES.first,
                values: true,
                y: (row) => row.count,
              },
            ]}
          />
        </div>
      ) : null}
      {newest.length === 0 ? null : (
        <Rows label="Newest shipped">
          {newest.map((item) => (
            <Row
              key={item.id}
              number={numberOf(item.id)}
              title={item.title}
              aside={
                <>
                  {/* every line here shipped, so only the other way of ending is said */}
                  {item.outcome === 'healed' ? <Lozenge tone="good">Healed</Lozenge> : null}
                  <Age since={item.closedAt} now={now} short />
                </>
              }
            />
          ))}
        </Rows>
      )}
      <More name={name} count={more} tab="done" />
    </ListCard>
  )
}

/**
 * The first screen, read top-down at 1800 by 1200 with no scrolling: three lamps (production, the checks, the plan), then
 * what moves now, what is next and what shipped. Each list ends in the count that opens the rest in Work, and nothing a
 * tab holds is told again here.
 */
export function Overview({ name }: { name: string }) {
  const page = useProjectPage(name)
  const plan = useProjectPlan(name)
  const hygiene = useProjectHygiene(name)
  const runway = useRunway()
  const flow = useFlow()
  const now = useNow(30_000)
  const desk = useSizeClass() === 'expanded'
  if (!page.data) return null
  const model = page.data
  const lamps = lampsOf({
    page: model,
    hygiene: hygiene.data,
    hygieneFailed: hygiene.isError,
    plan: plan.data,
    planFailed: plan.isError,
    runway: runway.data?.projects.find((project) => project.project === model.name),
    now,
  })
  const open = flow.data ? cardsOf(flow.data) : null
  const mine = (cards: FlowCard[]) => cards.filter((card) => ownsCard(model, card.repo))
  const running = (card: FlowCard) => card.state === 'running'
  // what waits on him leads the list, then what a lead works on now
  const yours = (card: FlowCard) => card.reason !== null && card.word !== null && waitWords(card.word) === WAITS_ON_YOU
  const rank = (card: FlowCard) => (yours(card) ? 0 : running(card) ? 1 : 2)
  const inWork = open ? mine(open.inWork).sort((a, b) => rank(a) - rank(b)) : []
  // what can start comes first: an Issue that cannot run here is last in line, whatever its queue message says
  const stuck = (card: FlowCard) => Number(card.word === REASONS.finalizing.word)
  const notStarted = open ? mine(open.notStarted).sort((a, b) => stuck(a) - stuck(b)) : []
  return (
    <div className="@container grid gap-3">
      {model.projectError ? (
        <ScreenLink name={name} screen="setup" className={cn(LINK, 'justify-self-start text-sm', TONE_TEXT.warn)}>
          The project.yaml does not parse; the setup is the last valid one.
        </ScreenLink>
      ) : null}
      <Lamps name={name} lamps={lamps} desk={desk} />
      <div className={cn('grid items-start gap-3', desk ? 'grid-cols-3' : '@regular:grid-cols-2')}>
        {open ? (
          <>
            <ListCard
              title="Moving now"
              summary={
                inWork.length > 0 ? `${inWork.length} in work · ${inWork.filter(running).length} running` : '0 in work'
              }
            >
              <OpenList name={name} label={LIST_LABEL.inWork} cards={inWork} kinds now={now} />
            </ListCard>
            <ListCard title="Next" summary={`${notStarted.length} not started`}>
              <OpenList name={name} label={LIST_LABEL.notStarted} cards={notStarted} now={now} />
            </ListCard>
          </>
        ) : (
          <div className={cn('min-w-0', desk ? 'col-span-2' : '@regular:col-span-2')}>
            {flow.isError ? (
              <EmptyState title="The Issues did not load" cause="Reload the page to try again." />
            ) : (
              <Skeleton height={320} />
            )}
          </div>
        )}
        <Shipped
          name={name}
          page={model}
          closed={open ? mine(open.closed) : null}
          now={now}
          className={desk ? undefined : '@regular:col-span-2'}
        />
      </div>
    </div>
  )
}
