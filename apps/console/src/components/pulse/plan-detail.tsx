import { Link } from '@tanstack/react-router'
import { StatCell } from 'basalt-ui/cards'
import { MiniBars } from 'basalt-ui/charts'
import { shotState } from 'basalt-ui/data'
import { Facts, Heading, QueryState } from 'basalt-ui/page'
import { Meter } from 'basalt-ui/ui/meter'
import { format } from '@/lib/format'
import { LINK } from '@/components/project/parts'
import { ShipPicture } from '@/components/ship-picture'
import {
  endAt,
  figureLine,
  groupStandsWords,
  notReachedLine,
  markLine,
  PLAN_WORDS,
  planDetailOf,
  projectOfPlan,
  shippedPoints,
  standsWords,
} from '@/lib/plan-roadmap'
import { usePlanRoadmap } from '@/queries/roadmap'
import {
  PLAN_VERDICT_WORDS,
  type PlanClosingCard,
  type PlanRoadmapDone,
  type PlanRoadmapEntry,
  type PlanRoadmapInitiative,
} from '@software-factory/contract'

const day = (at: number): string => format.date(at, 'day', { timeZone: 'UTC' })

type PlanDocument = PlanRoadmapEntry['documents'][number]
const DOCUMENT_KINDS: Record<PlanDocument['kind'], string> = { concept: 'Concept', spec: 'Spec', report: 'Report' }
/** how the document found the plan, in the reader's words */
const DOCUMENT_HOWS: Record<PlanDocument['how'], string> = {
  stated: 'named by its writer',
  issue: 'from its Issue',
  named: 'named in the plan',
  session: 'written while planning',
  title: 'the plan is in its title',
}

/** The link to the rows of the plan, on the Plan tab of the project that holds its folder. */
function RowsLink({ plan }: { plan: string }) {
  return (
    <Link
      to="/projects/$name/plan"
      params={{ name: projectOfPlan(plan) }}
      className={`${LINK} inline-flex min-h-6 items-center text-sm underline`}
    >
      Every row of the plan
    </Link>
  )
}

function OpenPlan({ entry, now }: { entry: PlanRoadmapEntry; now: number }) {
  const at = endAt(entry, now)
  const shipped = entry.closed.reduce((sum, one) => sum + one.rows, 0)
  const rows = entry.rows
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {entry.outcome ? <p className="text-sm">{entry.outcome}</p> : null}
      <Meter
        sentence={`${entry.name}: ${rows.done} rows done, ${rows.inWork} in work, ${rows.waiting} not started, ${rows.held} on hold`}
        parts={[
          { label: 'Done', value: rows.done, tone: 'good' },
          { label: 'In work', value: rows.inWork, tone: 'info' },
          { label: 'Not started', value: rows.waiting, tone: 'neutral' },
          { label: 'On hold', value: rows.held, tone: 'warn' },
        ]}
        caption={`${rows.done} of ${rows.total} rows done`}
        legend
      />
      <Facts
        rows={[
          { label: 'Product', value: entry.product },
          { label: 'Stands', value: standsWords(entry) },
          { label: 'Built', value: `${entry.built} of ${entry.buildTotal} build rows` },
          {
            label: entry.phase === 'proving' ? 'Proving until' : 'Ends',
            value:
              entry.phase === 'proving' && entry.proofDate
                ? day(Date.parse(entry.proofDate))
                : at === null
                  ? 'No estimate'
                  : day(at),
          },
          { label: 'Builds', value: entry.about.join(', ') || projectOfPlan(entry.plan) },
        ]}
      />
      <StatCell
        title="Shipped in 14 days"
        value={shipped}
        sub={
          entry.estimateDays === null
            ? undefined
            : `about ${format.number(entry.estimateDays, { maximumFractionDigits: 1 })} days of work left`
        }
        chart={(box) => (
          <MiniBars
            points={shippedPoints(entry)}
            height={box.height}
            sentence={`Rows of ${entry.name} shipped per day over the last 14 days`}
          />
        )}
      />
      {entry.chunks.length > 0 ? (
        <section aria-label="Chunks" className="flex min-w-0 flex-col gap-2">
          <Heading level={3}>Chunks</Heading>
          <ul className="flex min-w-0 flex-col gap-2">
            {entry.chunks.map((chunk) => (
              <li key={chunk.name} className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3">
                <span className="min-w-0 text-sm wrap-anywhere">{chunk.name}</span>
                <Meter
                  sentence={`${chunk.name}: ${chunk.done} of ${chunk.total} rows done`}
                  value={chunk.done}
                  max={Math.max(1, chunk.total)}
                  caption={`of ${chunk.total}`}
                  tone={chunk.done === chunk.total ? 'good' : 'neutral'}
                  layout="inline"
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {entry.marks.length > 0 ? (
        <section aria-label="Ahead" className="flex min-w-0 flex-col gap-1">
          <Heading level={3}>Ahead</Heading>
          <ul className="flex min-w-0 flex-col gap-1 text-sm">
            {entry.marks.map((mark) => (
              <li key={`${mark.kind}-${mark.row ?? mark.title}-${mark.at ?? ''}`} className="wrap-anywhere">
                {markLine(mark)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Documents documents={entry.documents} count={entry.documentCount} />
      <RowsLink plan={entry.plan} />
    </div>
  )
}

/** The Concepts, Specs and Reports of the plan, newest first; each opens in the Console. */
function Documents({ documents, count }: { documents: PlanRoadmapEntry['documents']; count: number }) {
  if (documents.length === 0) return null
  return (
    <section aria-label="Pages" className="flex min-w-0 flex-col gap-1">
      <Heading level={3}>Pages</Heading>
      <ul className="flex min-w-0 flex-col gap-1 text-sm">
        {documents.map((one) => (
          <li key={one.id} className="flex min-w-0 flex-col">
            <Link to="/artifacts/$id" params={{ id: one.id }} className={`${LINK} underline wrap-anywhere`}>
              {one.title}
            </Link>
            <span className="text-muted-foreground text-xs">
              {`${DOCUMENT_KINDS[one.kind]} · ${day(Date.parse(one.at))} · ${DOCUMENT_HOWS[one.how]}`}
            </span>
          </li>
        ))}
      </ul>
      {count > documents.length ? (
        <p className="text-muted-foreground text-xs">{`The newest ${documents.length} of ${count}`}</p>
      ) : null}
    </section>
  )
}

/** One part of the closing card as a list; a part with nothing in it is not drawn. */
function CardPart({ title, lines }: { title: string; lines: string[] }) {
  if (lines.length === 0) return null
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1">
      <Heading level={3}>{title}</Heading>
      <ul className="flex min-w-0 flex-col gap-1 text-sm">
        {lines.map((line, i) => (
          // two lines may read the same, and a read list is never reordered
          <li key={`${i}-${line}`} className="wrap-anywhere">
            {line}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The finished plan's changes to look at, newest first. */
function Pictures({ pictures }: { pictures: PlanClosingCard['pictures'] }) {
  if (pictures.length === 0) return null
  return (
    <ul className="flex min-w-0 flex-col gap-4 text-sm">
      {pictures.map((one) => (
        <li key={one.issue} className="flex min-w-0 flex-col gap-1">
          <ShipPicture issue={one.issue} title={one.title} />
          <Link
            to="/issues/$id"
            params={{ id: one.issue.replace('issue_', '') }}
            className={`${LINK} inline-flex min-h-6 items-center underline wrap-anywhere`}
          >
            {one.title}
          </Link>
        </li>
      ))}
    </ul>
  )
}

function DonePlan({ done }: { done: PlanRoadmapDone }) {
  const { card } = done
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {done.outcome ? <p className="text-sm">{done.outcome}</p> : null}
      <Facts
        rows={[
          { label: 'Product', value: done.product },
          { label: 'Stands', value: PLAN_WORDS.over },
          { label: 'Verdict', value: PLAN_VERDICT_WORDS[card.verdict] },
          { label: 'Finished', value: day(Date.parse(done.at)) },
          { label: 'Issues shipped', value: format.number(done.shipped) },
        ]}
      />
      <Pictures pictures={card.pictures} />
      <CardPart title="Figures" lines={card.figures.map(figureLine)} />
      <CardPart title="Not reached" lines={card.notReached.map(notReachedLine)} />
      <CardPart title="Goes on elsewhere" lines={card.elsewhere.map((one) => one.title)} />
      <CardPart title="Left for you" lines={card.left.map((one) => one.text)} />
      <Documents documents={done.documents} count={done.documentCount} />
      <RowsLink plan={done.plan} />
    </div>
  )
}

/** What of one plan of a finished group needs a look: the figures and rows it did not reach, and what it leaves him. */
const lookLines = (card: PlanClosingCard): string[] => [
  ...card.figures.filter((figure) => figure.verdict !== 'met').map(figureLine),
  ...card.notReached.map(notReachedLine),
  ...card.left.map((one) => `For you: ${one.text}`),
]

/** The count of the plans a group's card does not list. */
function restLine(card: NonNullable<PlanRoadmapInitiative['card']>): string {
  const rest = format.number(card.rest)
  return card.plans.length === 0 ? `All ${rest} plans need nothing.` : `${rest} other plans need nothing.`
}

/** A group: while open its plans, each with where it stands; once over, one card of the plans' cards. */
function GroupOfPlans({ group }: { group: PlanRoadmapInitiative }) {
  const { card } = group
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <p className="text-sm">{group.outcome}</p>
      <Facts
        rows={[
          { label: 'Stands', value: groupStandsWords(group) },
          ...(card ? [{ label: 'Verdict', value: PLAN_VERDICT_WORDS[card.verdict] }] : []),
          ...(group.overAt ? [{ label: 'Finished', value: day(Date.parse(group.overAt)) }] : []),
          { label: 'Built', value: `${format.number(group.built)} of ${format.number(group.total)} steps` },
          { label: 'Plans over', value: `${format.number(group.over)} of ${format.number(group.plans.length)}` },
        ]}
      />
      {card ? (
        <>
          {card.plans.map((one) => (
            <CardPart
              key={one.plan}
              title={`${one.name}: ${PLAN_VERDICT_WORDS[one.card.verdict]}`}
              lines={lookLines(one.card)}
            />
          ))}
          <p className="text-sm text-muted-foreground">{restLine(card)}</p>
        </>
      ) : (
        <ul className="flex min-w-0 flex-col gap-1 text-sm">
          {group.plans.map((plan) => (
            <li key={plan.plan} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
              <Link
                to="/projects/$name/plan"
                params={{ name: projectOfPlan(plan.plan) }}
                className={`${LINK} inline-flex min-h-6 min-w-0 items-center underline wrap-anywhere`}
              >
                {plan.name}
              </Link>
              <span className="text-muted-foreground">
                {`${PLAN_WORDS[plan.state]}, ${format.number(plan.built)} of ${format.number(plan.total)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * One plan in the side panel a row of Building or Done opens: what it is for, its rows by where they stand, its facts, what
 * it shipped in 14 days, its chunks and the dates and gates ahead. A group's line opens its plans. It reads the roadmap the
 * tables read.
 */
export function PlanDetailBody({ plan, now }: { plan: string; now: number }) {
  const query = shotState(usePlanRoadmap())
  const found = query.data ? planDetailOf(query.data, plan) : null
  return (
    <div data-testid="plan-detail" className="flex min-w-0 flex-col gap-4 p-4">
      <QueryState
        phase={query}
        tier="section"
        label="the plan"
        empty={{
          when: () => found === null,
          cause: 'This plan has no open row and did not finish in the last 14 days.',
        }}
      >
        {found?.kind === 'open' ? <OpenPlan entry={found.entry} now={now} /> : null}
        {found?.kind === 'done' ? <DonePlan done={found.done} /> : null}
        {found?.kind === 'group' ? <GroupOfPlans group={found.group} /> : null}
      </QueryState>
    </div>
  )
}
