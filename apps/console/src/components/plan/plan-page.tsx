import { Loading } from '@/components/loading'
import type { PlanGraphModel, PlanRoadmapDone, ProductsLiveModel } from '@software-factory/contract'
import { linkOptions, Navigate, useNavigate } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { RowList } from 'basalt-ui/cards'
import { Section, useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { actIcon } from '@/components/acts/as-actions'
import { useActs } from '@/components/acts/context'
import { ThingMore } from '@/components/acts/thing-more'
import { useThingActs } from '@/components/acts/use-thing-acts'
import { Fold } from '@/components/kit/fold'
import { LeftCard } from '@/components/library/left-card'
import { MarkLegend, PlanMarks } from '@/components/mark'
import { Answer, headActs, Page, PageHead, Missing } from '@/components/page'
import { PageBox } from '@/components/talk/page-box'
import { STATION_NAMES } from '@/lib/at-work'
import { ApiError, failureNote } from '@/lib/api'
import { format } from '@/lib/format'
import {
  CAN_START_SHOWN,
  causeWords,
  CHAPTERS_FROM,
  decidingSteps,
  hangsWords,
  leftWords,
  type PlanFound as Found,
  plansAt,
  type PlanPageStep,
  planSteps,
  shippedByDay,
  finishedWords,
} from '@/lib/plan-page'
import { endDay } from '@/lib/plan-roadmap'
import { keyOfProduct, productAt } from '@/lib/product'
import type { ThingRef } from '@/lib/thing'
import { atWorkQuery } from '@/queries/now'
import { usePlanAt } from '@/queries/plan-page'
import { usePlanGraph } from '@/queries/plans'
import { useProductsLive } from '@/queries/products'
import { useQuery } from '@tanstack/react-query'
import { NOW_WORDS, STATE_LABELS } from '@software-factory/contract'
import { PlanOrder, stepRow } from './order'
import { PlanSide } from './side'

type Product = ProductsLiveModel['products'][number]

/** Written and not yet being built: neither on the roadmap's board nor finished. */
const isLater = ({ entry, done, later }: Found): boolean => !entry && !done && later !== null

/** A product as the address resolver takes it: its name and its repos' names. */
const named = (product: Product | undefined) =>
  product && { product: product.product, repos: product.repos.map((one) => one.repo) }

const date = (at: string): string => format.date(new Date(at), 'long', { year: undefined })

/** Up to this many characters the outcome is the head's sentence, which holds two lines; a longer one stands under it. */
const SENTENCE_FITS = 110

/** The sentence of a plan: what it is for, or for a finished one that measured, how many targets it met. */
function sentenceOf({ name, outcome, done }: Found): string {
  const figures = done?.card.figures ?? []
  if (figures.length === 0) return outcome && outcome.length <= SENTENCE_FITS ? outcome : name
  const met = figures.filter((figure) => figure.verdict === 'met').length
  return `${name} meets ${met} of ${figures.length} targets`
}

/** The facts under the sentence: how far it is, and when it ends or ended. */
function factsOf({ entry, done, later }: Found, steps: readonly PlanPageStep[], now: number): string[] {
  if (entry)
    return [
      `${entry.built} of ${entry.buildTotal} shipped`,
      // with every step shipped, what is left is the read the plan waits for and not work
      entry.built < entry.buildTotal ? leftWords(entry.end, (at) => endDay(at, now)) : entry.next,
    ]
  if (done) {
    // the same days the chart beside it draws, the quiet ones between included
    const days = shippedByDay(steps, (at) => at.slice(0, 10)).length
    return [finishedWords(done, steps.length, date(done.at), days)]
  }
  if (later) return ['Not being built yet', ...(later.when ? [later.when] : [])]
  return []
}

const groupLabel = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

/** The open steps by where they stand, and the shipped ones folded. A long plan leaves the waiting to its chapters. */
function Groups({
  steps,
  names,
  long,
}: {
  steps: readonly PlanPageStep[]
  names: ReadonlyMap<string, string>
  long: boolean
}) {
  const atWork = useQuery(atWorkQuery).data?.agents ?? []
  const agentOf = new Map(atWork.map((agent) => [agent.issue.replace('issue_', ''), agent]))
  const of = (kind: PlanPageStep['kind']) => steps.filter((step) => step.kind === kind)
  const working = [...of('stuck'), ...of('at_work')].map((step) => {
    const agent = agentOf.get(String(step.issue))
    const stuck = step.kind === 'stuck' ? groupLabel(NOW_WORDS.stuck.word) : null
    return {
      ...stepRow(
        step,
        [stuck, agent?.say?.words].filter(Boolean).join(': ') || undefined,
        agent?.hereMinutes == null ? undefined : `${Math.round(agent.hereMinutes)} min`,
      ),
      ...(agent && agent.station !== 'unknown' ? { meta: STATION_NAMES[agent.station] } : {}),
    }
  })
  const canStart = of('can_start').map((step) => stepRow(step))
  const cannot = of('cannot_yet').map((step) => stepRow(step, causeWords(step, names)))
  const shipped = of('shipped').map((step) => stepRow(step, undefined, step.closedAt ? date(step.closedAt) : undefined))
  const groups = [
    { label: STATE_LABELS.atWork, items: working },
    { label: STATE_LABELS.canStart, items: long ? canStart.slice(0, CAN_START_SHOWN) : canStart },
    ...(long
      ? [
          {
            label: `${canStart.length - CAN_START_SHOWN} more can start`,
            items: canStart.slice(CAN_START_SHOWN),
            fold: 'closed' as const,
          },
        ]
      : [
          { label: STATE_LABELS.cannotYet, items: cannot },
          { label: groupLabel(NOW_WORDS.shipped.word), items: shipped, fold: 'closed' as const },
        ]),
  ].filter((group) => group.items.length > 0)
  if (groups.length === 0) return null
  return <RowList size={48} label="Steps" groups={groups} />
}

/** The targets of a finished plan: each figure with its verdict, what it is now, its target and what it was. */
function Targets({ figures }: { figures: PlanRoadmapDone['card']['figures'] }) {
  if (figures.length === 0) return null
  return (
    <Section title="Targets">
      <RowList
        size={72}
        label="Targets"
        items={figures.map((one) => ({
          key: one.figure,
          label: one.figure,
          labelLines: 2 as const,
          detail: `${one.now}. Target ${one.target ?? 'not set'}, before ${one.before ?? 'not measured'}`,
          value: one.verdict,
        }))}
      />
    </Section>
  )
}

/** What a finished plan did not reach and left open; nothing is drawn where it left nothing. */
function NotReached({ card }: { card: PlanRoadmapDone['card'] }) {
  const items = [
    ...card.notReached.map((one) => ({
      key: one.title,
      label: one.title,
      detail: one.reason ? `${one.why.replace('_', ' ')}: ${one.reason}` : one.why.replace('_', ' '),
    })),
    ...card.elsewhere.map((one) => ({
      key: one.issue,
      label: one.title,
      detail: 'Goes on elsewhere',
      href: navTarget(linkOptions({ to: '/issues/$id', params: { id: one.issue.replace('issue_', '') } })),
    })),
  ]
  if (items.length === 0) return null
  return (
    <Section title="Not reached">
      <RowList size={48} label="Not reached" items={items} />
    </Section>
  )
}

function Head({ found, steps }: { found: Found; steps: readonly PlanPageStep[] }) {
  const now = useNow(60_000)
  const ref: ThingRef = { kind: 'plan', plan: found.plan }
  const { acts } = useThingActs(ref)
  const { run } = useActs()
  const shown = (acts ?? []).filter((act) => act.id === 'ask' || act.id === 'stop-work' || act.id === 'work-again')
  return (
    <Answer
      testId="plan-sentence"
      sentence={sentenceOf(found)}
      facts={factsOf(found, steps, now)}
      aside={<ThingMore thing={ref} label="Plan actions" />}
      actions={headActs(
        shown.map((act) => ({
          id: act.id,
          label: act.label,
          icon: actIcon(act.id),
          run: () => run(act, ref),
        })),
      )}
    />
  )
}

function Body({ found, graph }: { found: Found; graph: PlanGraphModel }) {
  const compact = useSizeClass() === 'compact'
  const wide = useSizeClass() === 'expanded'
  const { entry, done } = found
  const steps = planSteps(graph, entry, isLater(found))
  const names = new Map(steps.map((step) => [step.id, step.name]))
  const open = steps.filter((step) => step.kind !== 'shipped')
  const long = open.length >= CHAPTERS_FROM
  const chain = decidingSteps(graph, entry, steps)
  const hangs = hangsWords(chain, long)
  const order =
    open.length > 0 ? (
      <PlanOrder name={found.name} steps={steps} chain={chain.map((step) => step.id)} names={names} />
    ) : null
  const drawn = !long && open.length > 0
  const side = <PlanSide plan={found.plan} documents={(entry ?? done)?.documents ?? []} steps={steps} entry={entry} />
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {found.outcome && sentenceOf(found) !== found.outcome ? (
        <p className="max-w-prose text-sm">{found.outcome}</p>
      ) : null}
      {steps.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2" data-testid="plan-cells">
          <PlanMarks name={found.name} steps={steps} />
          {entry ? <MarkLegend steps={entry.steps} /> : null}
          {compact && hangs ? <p className="text-sm">{hangs.words}</p> : null}
          {compact && hangs && hangs.rest.length > 0 ? (
            <Fold title={`${hangs.rest.length} more it waits for`} quiet>
              <RowList size={32} label="Also waited for" items={hangs.rest.map((label) => ({ key: label, label }))} />
            </Fold>
          ) : null}
        </div>
      ) : null}
      <div className={wide ? 'grid min-w-0 grid-cols-3 items-start gap-10' : 'flex min-w-0 flex-col gap-8'}>
        <div className={wide ? 'col-span-2 flex min-w-0 flex-col gap-8' : 'flex min-w-0 flex-col gap-8'}>
          {done ? <Targets figures={done.card.figures} /> : null}
          {done ? <NotReached card={done.card} /> : null}
          {order && drawn && !compact ? (
            <Section
              title="Order"
              {...(chain.length > 1
                ? { end: <span className="text-sm text-muted-foreground">The bold line decides the end</span> }
                : {})}
            >
              {order}
            </Section>
          ) : null}
          {entry ? <Groups steps={steps} names={names} long={long} /> : null}
          {order && long ? <Section title="Order">{order}</Section> : null}
          {order && drawn && compact ? <Fold title="Order">{order}</Fold> : null}
          {!entry && steps.length > 0 ? (
            <Fold title={`All ${steps.length} ${done ? 'changes' : 'steps'}`}>
              <RowList
                size={32}
                label="Every step"
                items={steps.map((step) => stepRow(step, undefined, step.closedAt ? date(step.closedAt) : undefined))}
              />
            </Fold>
          ) : null}
          <LeftCard
            of={{ plan: found.plan }}
            told={new Set((entry ?? done)?.documents.map((one) => one.id))}
            // a finished plan's answer is what it left; an open one keeps it a line, so the steps stay on one screen
            folded={!done}
          />
        </div>
        {side}
      </div>
    </div>
  )
}

/** The page of the plan an address names, under its product. */
export function PlanPage({ name, folder }: { name: string; folder: string }) {
  const navigate = useNavigate()
  const products = useProductsLive()
  const at: Product | undefined = products.data ? productAt(products.data.products, name) : undefined
  const { roadmap, ids, reads, found, settled } = usePlanAt(name, folder, named(at), products.data !== undefined)
  const graph = usePlanGraph(found?.plan ?? null)
  const product = found ? (products.data ? productAt(products.data.products, found.product) : undefined) : at
  const key = product ? keyOfProduct(product) : null

  // the address is the product's key; a link by the project, or by the name in another case, leads there. Not where
  // two of its repos have a plan in a folder of this name: the key would then open the other one
  const keyed = key === null ? [] : plansAt(roadmap, key, folder, named(product))
  if (found && key !== null && key !== name && keyed[0] === found.plan)
    return <Navigate to="/products/$name/plans/$plan" params={{ name: key, plan: folder }} replace />

  // a later plan with no row and no Issue has no graph: the page shows it with no steps
  const bare = found !== undefined && graph.error instanceof ApiError && graph.error.status === 404
  const drawn: PlanGraphModel | undefined =
    graph.data ??
    (bare ? { at: found.model.at, plan: found.plan, chunks: {}, critical: [], nodes: [], edges: [] } : undefined)
  const failed = [products, ...reads, ...(bare ? [] : [graph])].find((read) => read.isError && !read.data)
  const missing = ids.length > 0 && settled && !found
  const parent = product
    ? {
        label: product.product,
        href: navTarget(linkOptions({ to: '/products/$name', params: { name: keyOfProduct(product) } })),
      }
    : undefined
  return (
    <Page>
      <PageHead title={found?.name ?? folder} {...(parent ? { parent } : {})}>
        {found && drawn ? (
          <Head found={found} steps={planSteps(drawn, found.entry, isLater(found))} />
        ) : missing || failed ? null : (
          <Answer loading />
        )}
      </PageHead>
      {found && drawn ? (
        <Body found={found} graph={drawn} />
      ) : failed ? (
        <Missing
          says="The plan did not load"
          why={failureNote(failed.error)}
          action={{ label: 'Try again', onClick: () => void failed.refetch() }}
        />
      ) : missing && !at ? (
        // a repo on no product (a work repo) has no plan page: its plan's rows are in its table
        <Navigate to="/projects/$name/plan" params={{ name }} replace />
      ) : missing ? (
        // a closed plan with nothing shipped has no card: the address leads to the product's plans
        <Missing
          says="No page for this plan"
          why={`No card of a plan ${folder} under ${name}.`}
          action={{
            label: 'Open its plans',
            onClick: () => void navigate({ to: '/products/$name/plans', params: { name } }),
          }}
        />
      ) : (
        <Loading what="the project" rows={12} />
      )}
      {found ? <PageBox hint="Change the plan, or ask about a step" about={found.name} of={found.product} /> : null}
    </Page>
  )
}
