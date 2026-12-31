import { Loading } from '@/components/loading'
import { type AtWork, type ProductModel, type ProductShip, STATE_LABELS } from '@software-factory/contract'
import { planPage } from '@/lib/plan-page'
import { PlusIcon } from '@phosphor-icons/react'
import { Link, linkOptions } from '@tanstack/react-router'
import { useNow, vars } from 'basalt-ui'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { cn } from 'basalt-ui/core/cn'
import { changeMarkVariants } from 'basalt-ui/ui/change-mark'
import { EmptyState, DividedItem, DividedList, Section } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { type ReactNode, useState } from 'react'
import { ChangeRow, Mark, MarkLegend, Marks } from '@/components/mark'
import { LINK } from '@/components/project/parts'
import { ChatRow } from '@/components/talk/chat-rail'
import { STATION_NAMES } from '@/lib/at-work'
import { yoursControls } from '@/lib/filters'
import { agoWords } from '@/lib/issue'
import { isStrip, STRIP_FIT } from '@/lib/picture'
import { changeId, openMarks, SQUARE_STATE } from '@/lib/mark'
import {
  AT_WORK_SHOWN,
  behindWords,
  cameOutShown,
  chatTargetOf,
  PLANS_SHOWN,
  productChats,
  productDocuments,
} from '@/lib/product'
import { movingFirst } from '@/lib/product-plans'
import { listOf } from '@/lib/shipped'
import { planEnd, planFigures } from '@/lib/talk'
import { useLibrary } from '@/queries/library'
import { usePlanRoadmap } from '@/queries/roadmap'
import { useAllThreads } from '@/queries/threads'

/** The parts of a product's page. A part of its own read says so where that read failed. */

const QUIET = 'text-sm text-muted-foreground'
type Row = NonNullable<RowListProps['items']>[number]

const numberOf = (issue: string): number => Number(issue.replace('issue_', ''))

/** A part whose read is out or failed, in its own frame; null: it has answered. */
function unread(title: string, query: { data: unknown; isError: boolean }, height = 64): ReactNode {
  if (query.data !== undefined) return null
  return (
    <Section title={title}>
      {query.isError ? (
        <EmptyState tier="line" cause="Not read. Reload the page to try again." />
      ) : (
        <Loading height={height} />
      )}
    </Section>
  )
}

function Picture({ line, now }: { line: ProductShip; now: number }) {
  const [failed, setFailed] = useState(false)
  const [strip, setStrip] = useState(false)
  const number = numberOf(line.issue)
  return (
    <li className="min-w-0">
      <Link
        to="/issues/$id"
        params={{ id: String(number) }}
        className="flex min-w-0 flex-col gap-1 rounded-md focus-ring"
      >
        {failed ? (
          <span className="flex aspect-video items-center justify-center rounded-md border border-border text-sm text-muted-foreground">
            No picture
          </span>
        ) : (
          <img
            src={`/v1/issues/${number}/picture`}
            alt=""
            loading="lazy"
            onError={() => setFailed(true)}
            onLoad={({ currentTarget }) => setStrip(isStrip(currentTarget))}
            className={cn(
              'aspect-video w-full rounded-md border border-border',
              strip ? STRIP_FIT : 'object-cover object-top',
            )}
          />
        )}
        <span className="line-clamp-2 text-sm wrap-anywhere">{line.title}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{agoWords(line.at, now)}</span>
      </Link>
    </li>
  )
}

/** What a person can see of what shipped: pictures first, else the newest as rows. */
export function CameOut({ product }: { product: ProductModel }) {
  const now = useNow(60_000)
  const { pictures, rows } = cameOutShown(product.cameOut)
  const total = product.counts.shippedWeek
  const seen = product.counts.seenWeek ?? 0
  return (
    <Section
      title="Came out"
      end={
        total > 0 ? (
          <span className="flex flex-wrap justify-end gap-x-3 text-sm">
            {seen > 0 ? (
              <Link {...listOf({ window: '7d', product: product.name, seenBy: 'person' })} className={LINK}>
                {seen} you or others can see
              </Link>
            ) : null}
            <Link {...listOf({ window: '7d', product: product.name })} className={LINK}>
              {total} shipped this week
            </Link>
          </span>
        ) : undefined
      }
    >
      {pictures.length > 0 ? (
        <div className="@container min-w-0">
          <ul aria-label="Came out" className="grid min-w-0 grid-cols-2 gap-4 @wide:grid-cols-4">
            {pictures.map((line) => (
              <Picture key={line.issue} line={line} now={now} />
            ))}
          </ul>
        </div>
      ) : rows.length > 0 ? (
        <RowList
          size={48}
          label="Came out"
          items={rows.map((line): Row => ({
            key: line.issue,
            label: line.title,
            value: agoWords(line.at, now),
            href: navTarget(linkOptions({ to: '/issues/$id', params: { id: String(numberOf(line.issue)) } })),
          }))}
        />
      ) : (
        <EmptyState tier="line" cause="Nothing you can see came out this month." />
      )}
    </Section>
  )
}

/** The built steps of a plan as one length in the grey of a shipped mark, its share of the longest one. */
export function BuiltLength({ share }: { share: number }) {
  return (
    <span
      aria-hidden
      data-testid="plan-built"
      className={cn(changeMarkVariants({ state: 'shipped' }), 'w-(--built) min-w-2')}
      style={vars({ '--built': `${share * 6}rem` })}
    />
  )
}

/**
 * The open plans: the name, the built steps as one length, the open ones as marks, what comes next and when it ends. A
 * plan with every step built is its count and its next date.
 */
export function OpenPlans({ product }: { product: ProductModel }) {
  const roadmap = usePlanRoadmap()
  const now = useNow(60_000)
  const [every, setEvery] = useState(false)
  const { plans } = product
  if (plans.length === 0)
    return (
      <Section title="Open plans">
        <EmptyState tier="line" cause="No plan is open." />
      </Section>
    )
  const ordered = movingFirst(plans, roadmap.data?.entries)
  const shown = every ? ordered : ordered.slice(0, PLANS_SHOWN)
  // the key counts every open plan's steps, not only the rows shown
  const steps = plans.flatMap((plan) => planFigures(roadmap.data, plan.plan).steps ?? [])
  // the built lengths of every open plan share one scale
  const mostBuilt = Math.max(1, ...plans.map((plan) => plan.built))
  return (
    <Section title="Open plans" count={plans.length} end={<MarkLegend steps={steps} />}>
      {roadmap.isError && !roadmap.data ? <p className={QUIET}>Steps not read. Reload the page to try again.</p> : null}
      <DividedList label="Open plans" padding="compact">
        {shown.map((plan) => {
          const figures = planFigures(roadmap.data, plan.plan)
          const end = planEnd({ now: figures.now, end: plan.end }, now)
          const open = openMarks(plan.plan, figures)
          const done = plan.total > 0 && plan.built >= plan.total
          const address = planPage(plan.plan)
          return (
            <DividedItem key={plan.plan} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <Link {...address} className={`${LINK} w-full min-w-0 truncate text-sm @regular:w-72`}>
                {plan.name}
              </Link>
              {/* every built step stands on the plan's page, one press away */}
              <Link {...address} className={`${LINK} flex shrink-0 items-center gap-2 text-sm tabular-nums`}>
                {!done && plan.built > 0 ? <BuiltLength share={plan.built / mostBuilt} /> : null}
                {plan.built} of {plan.total} shipped
              </Link>
              {!done && open.length > 0 ? (
                <div className="min-w-0 flex-1 basis-32">
                  <Marks name={plan.name} marks={open} />
                </div>
              ) : null}
              <span className="min-w-0 flex-1 basis-32 truncate text-xs text-muted-foreground">{plan.next}</span>
              {done ? null : (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{end ?? 'end not known'}</span>
              )}
            </DividedItem>
          )
        })}
      </DividedList>
      {plans.length > PLANS_SHOWN ? (
        <Button variant="ghost" size="sm" aria-expanded={every} onClick={() => setEvery(!every)}>
          {every ? `The first ${PLANS_SHOWN}` : `All ${plans.length} open plans`}
        </Button>
      ) : null}
    </Section>
  )
}

/** What waits for him for this product. */
export function Yours({ product }: { product: ProductModel }) {
  if (product.matters.length === 0) return null
  return (
    <Section
      title="Yours"
      count={product.his}
      end={
        product.his > product.matters.length ? (
          <Link to="/yours" className={`${LINK} text-sm`}>
            All of Yours
          </Link>
        ) : undefined
      }
    >
      <RowList
        size={48}
        label="Yours"
        items={product.matters.map((matter): Row => ({
          key: matter.id,
          label: matter.act,
          ...(matter.minutes === null ? {} : { value: `takes ${matter.minutes} min` }),
          href: navTarget(linkOptions({ to: '/yours', ...yoursControls.field.item.link(matter.id) })),
        }))}
      />
    </Section>
  )
}

/** The changes an agent works on, a stuck one first, then the longest at its station. */
export function AtWorkRows({
  product,
  atWork,
}: {
  product: ProductModel
  atWork: { data: AtWork | undefined; isError: boolean }
}) {
  const [every, setEvery] = useState(false)
  if (!atWork.data) return unread(STATE_LABELS.atWork, atWork, 96)
  const agents = atWork.data.agents
    .filter((agent) => agent.product === product.name)
    .toSorted((a, b) => Number(b.stuck) - Number(a.stuck) || (b.hereMinutes ?? 0) - (a.hereMinutes ?? 0))
  const queued = product.counts.queued ?? 0
  return (
    <Section
      title={STATE_LABELS.atWork}
      count={agents.length}
      end={
        queued > 0 ? (
          <Link
            to="/products/$name/work"
            params={{ name: product.key }}
            search={{ station: 'can_start,cannot' } as never}
            className={`${LINK} text-sm`}
          >
            The queue
          </Link>
        ) : undefined
      }
    >
      {agents.length === 0 ? (
        <EmptyState tier="line" cause="Nothing is at work." />
      ) : (
        <DividedList label={STATE_LABELS.atWork} padding="compact">
          {(every ? agents : agents.slice(0, AT_WORK_SHOWN)).map((agent) => {
            const number = numberOf(agent.issue)
            const station = agent.station === 'unknown' ? 'station not known' : STATION_NAMES[agent.station]
            return (
              <DividedItem key={agent.issue}>
                <ChangeRow change={changeId(number)} className="flex min-w-0 items-center gap-2">
                  <Mark
                    change={changeId(number)}
                    issue={number}
                    label={`${agent.title}, ${station}`}
                    state={SQUARE_STATE[agent.stuck ? 'stuck' : 'plain']}
                  />
                  <Link
                    to="/issues/$id"
                    params={{ id: String(number) }}
                    className={`${LINK} min-w-0 flex-1 truncate text-sm`}
                  >
                    {agent.title}
                  </Link>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {agent.stuck ? `${station} ` : ''}
                    {agent.hereMinutes === null ? '' : `${Math.round(agent.hereMinutes)} min`}
                  </span>
                </ChangeRow>
              </DividedItem>
            )
          })}
        </DividedList>
      )}
      {agents.length > AT_WORK_SHOWN ? (
        <Button variant="ghost" size="sm" aria-expanded={every} onClick={() => setEvery(!every)}>
          {every ? `The first ${AT_WORK_SHOWN}` : `All ${agents.length} ${STATE_LABELS.atWork.toLowerCase()}`}
        </Button>
      ) : null}
    </Section>
  )
}

/** Each repo of the product: what came out there last and how old it is. */
export function Parts({ product }: { product: ProductModel }) {
  const now = useNow(60_000)
  if (product.parts.length === 0) return null
  return (
    <Section title="Its parts">
      <RowList
        size={48}
        label="Its parts"
        items={product.parts.map(({ repo, live, health }): Row => {
          const findings = health.findings > 0 ? ` ${health.findings} to tidy up.` : ''
          const words = `${behindWords(live)}${findings}`
          const setup = navTarget(
            linkOptions({ to: '/products/$name/setup', params: { name: product.key }, search: { repo } }),
          )
          return {
            key: repo,
            label: repo,
            detail: live.change ? `${live.change.short}. ${words}` : words,
            ...(live.since ? { value: `live ${agoWords(live.since, now)}` } : {}),
            // a live change opens the change; the repo's setup stays one press away
            ...(live.change
              ? {
                  href: navTarget(
                    linkOptions({ to: '/issues/$id', params: { id: String(numberOf(live.change.issue)) } }),
                  ),
                  secondAct: { label: 'Setup', href: setup },
                }
              : { href: setup }),
            data: { 'data-testid': 'live-repo' },
          }
        })}
      />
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
    <Section
      title="Chats"
      end={
        target.on ? (
          <Link
            to="/chats"
            // oxlint-disable-next-line basalt/router-search -- `for` and `new` are that route's own validated params, no store field holds them; no basalt-ui gap
            search={{ for: target.slug, new: true }}
            className={buttonVariants({ variant: 'ghost', size: 'sm' })}
          >
            <PlusIcon aria-hidden />
            New chat
          </Link>
        ) : undefined
      }
    >
      <div className="flex min-w-0 flex-col gap-1" data-testid="product-chats">
        {[...open, ...(all ? ended : [])].map((chat) => (
          <ChatRow key={chat.thread} chat={chat} current={false} large={large} now={now} />
        ))}
        {open.length === 0 && !all ? <EmptyState tier="line" cause="No chat is open." /> : null}
        {ended.length > 0 ? (
          <Button variant="ghost" size="sm" className="self-start" aria-expanded={all} onClick={() => setAll(!all)}>
            {ended.length} ended
          </Button>
        ) : null}
      </div>
    </Section>
  )
}

/** The newest current documents, a title and an age each: their sentences are the Library's. */
export function ProductDocuments({ product, slug }: { product: string; slug: string }) {
  const query = useLibrary(product)
  const now = useNow(60_000)
  if (!query.data) return unread('Documents', query)
  const { documents, total } = productDocuments(query.data)
  if (documents.length === 0) return null
  return (
    <Section
      title="Documents"
      end={
        <Link to="/products/$name/documents" params={{ name: slug }} className={`${LINK} text-sm`}>
          All {total}
        </Link>
      }
    >
      <div className="min-w-0" data-testid="product-documents">
        <RowList
          size={32}
          label="Documents"
          items={documents.map((document): Row => ({
            key: document.id,
            label: document.title,
            value: document.mark === 'new' ? 'new' : agoWords(document.at, now),
            href: navTarget(
              linkOptions({ to: '/artifacts/$id', params: { id: document.id }, state: { fromLibrary: true } }),
            ),
            data: { 'data-peek': 'off', 'data-document': document.id },
          }))}
        />
      </div>
    </Section>
  )
}
