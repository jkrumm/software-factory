import { Link } from '@tanstack/react-router'
import type { LeftDocument, LeftModel, LeftPlan } from '@software-factory/contract'
import { DividedItem, DividedList, useSizeClass } from 'basalt-ui/page'
import { Card, CardBand } from 'basalt-ui/ui/card'
import { type ReactNode, useCallback, useState } from 'react'
import { SourceLink } from '@/components/issue/source-link'
import { Fold } from '@/components/kit/fold'
import { LINK } from '@/components/project/parts'
import { ShipPictures } from '@/components/ship-picture'
import type { LeftOf } from '@/lib/left'
import { PLAN_WORDS, planCount, projectOfPlan } from '@/lib/plan-roadmap'
import { useLeft } from '@/queries/left'

const KINDS: Record<LeftDocument['kind'], string> = { concept: 'Concept', spec: 'Spec', report: 'Report' }
const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`
const numberOf = (ref: string): string => ref.replace('issue_', '')
const isEmpty = (left: LeftModel): boolean =>
  [left.pictures, left.pages, left.documents, left.plans, left.pulls, left.rest].every((kind) => kind.length === 0)

/** One row: what it is in the narrow column, the thing itself beside it. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DividedItem className="flex items-baseline gap-3 text-sm">
      <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
      <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">{children}</span>
    </DividedItem>
  )
}

const Quiet = ({ children }: { children: ReactNode }) => (
  <span className="text-xs text-muted-foreground tabular-nums">{children}</span>
)

const ROW_LINK = `${LINK} inline-flex min-h-6 items-center underline pointer-coarse:min-h-11`

const planLine = ({ state, built, total, figures }: LeftPlan): string =>
  [
    `${PLAN_WORDS[state]}, ${planCount({ built, total })}`,
    figures.met > 0 ? `${counted(figures.met, 'figure')} met` : null,
    figures.missed > 0 ? `${figures.missed} missed` : null,
    figures.unclear > 0 ? `${figures.unclear} unclear` : null,
  ]
    .filter(Boolean)
    .join(' · ')

/** What the card holds, pictures first and pull requests last and closed; an empty kind is not drawn. */
function Contents({ left }: { left: LeftModel }) {
  const { pictures, pages, documents, plans, pulls, rest } = left
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ShipPictures pictures={pictures} />
      {pages.length + documents.length + plans.length + rest.length > 0 ? (
        <DividedList padding="compact" label="What it left">
          {pages.map((page) => (
            <Row key={page.url} label="Open">
              <SourceLink href={page.url}>
                <span className="min-w-0 wrap-anywhere">{page.url.replace(/^https?:\/\//i, '')}</span>
              </SourceLink>
              {page.tried ? <Quiet>{page.tried}</Quiet> : null}
            </Row>
          ))}
          {documents.map((one) => (
            <Row key={one.id} label={KINDS[one.kind]}>
              <Link to="/artifacts/$id" params={{ id: one.id }} className={ROW_LINK}>
                {one.title}
              </Link>
              <Quiet>{`${one.minutes} min read`}</Quiet>
            </Row>
          ))}
          {plans.map((plan) => (
            <Row key={plan.plan} label="Plan">
              <Link to="/projects/$name/plan" params={{ name: projectOfPlan(plan.plan) }} className={ROW_LINK}>
                {plan.name}
              </Link>
              <Quiet>{planLine(plan)}</Quiet>
            </Row>
          ))}
          {rest.map((one) => (
            <Row key={`${one.kind}|${one.issue}|${one.text}`} label="For you">
              <Link to="/issues/$id" params={{ id: numberOf(one.issue) }} className={ROW_LINK}>
                {one.text}
              </Link>
            </Row>
          ))}
        </DividedList>
      ) : null}
      {pulls.length > 0 ? (
        <Fold title="Pull requests" count={pulls.length} quiet>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm tabular-nums">
            {pulls.map((pull) => (
              <li key={`${pull.issue}|${pull.number}`} className="inline-flex min-h-6 items-center">
                {pull.url ? <SourceLink href={pull.url}>{`#${pull.number}`}</SourceLink> : `#${pull.number}`}
              </li>
            ))}
          </ul>
        </Fold>
      ) : null}
    </div>
  )
}

/** The one line a phone shows of it: how many of each kind, else what there is. */
function summaryOf({ counts, plans, pulls, rest }: LeftModel): string {
  const shown = [
    counts.pictures > 0 ? counted(counts.pictures, 'picture') : null,
    counts.pages > 0 ? counted(counts.pages, 'page') : null,
    counts.documents > 0 ? counted(counts.documents, 'document') : null,
    plans.length > 0 ? counted(plans.length, 'plan') : null,
    rest.length > 0 ? `${rest.length} for you` : null,
  ].filter(Boolean)
  return shown.length > 0 ? shown.join(', ') : counted(pulls.length, 'pull request')
}

/** A phone's column holds no card: under this width (and in the compact frame) it is the one line that unfolds. */
const PHONE_COLUMN_PX = 420

/** The width of the element the returned ref is on, read before the first paint; 0 until then. */
function useWidth() {
  const [width, setWidth] = useState(0)
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    setWidth(node.clientWidth)
    const observer = new ResizeObserver(() => setWidth(node.clientWidth))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [ref, width] as const
}

/** Without what the page already says: its own plan, and the documents (`told`) the words above name. */
function withoutKnown(read: LeftModel, of: LeftOf, told: ReadonlySet<string> | undefined): LeftModel {
  const documents = read.documents.filter((one) => !told?.has(one.id))
  // the phone's one line counts documents: it counts what is listed
  const unlisted = read.documents.length - documents.length
  return {
    ...read,
    documents,
    plans: read.plans.filter((plan) => !('plan' in of) || plan.plan !== of.plan),
    counts: { ...read.counts, documents: read.counts.documents - unlisted },
  }
}

/**
 * "What it left": the same card at a plan, on an Issue's page and at the end of a chat, so no page has its own idea of a
 * result. With nothing at all there is no card; on a phone it is one line that unfolds.
 */
export function LeftCard({ of, told }: { of: LeftOf; told?: ReadonlySet<string> }) {
  const { data: read, isError } = useLeft(of)
  // at its own plan the card's plan row would point to itself
  const data = read && withoutKnown(read, of, told)
  const compact = useSizeClass() === 'compact'
  const [column, width] = useWidth()
  if (!data)
    return isError ? (
      <p className="text-sm text-muted-foreground">What it left could not be loaded. The page retries by itself.</p>
    ) : null
  if (isEmpty(data)) return null
  return (
    <div ref={column} className="min-w-0">
      {compact && width > 0 && width < PHONE_COLUMN_PX ? (
        <section aria-label="What it left" className="min-w-0">
          <Fold title="What it left" summary={summaryOf(data)}>
            <Contents left={data} />
          </Fold>
        </section>
      ) : (
        <Card flush fill={false} className="w-full min-w-0" render={<section aria-label="What it left" />}>
          <CardBand title="What it left" />
          <div className="min-w-0 px-(--basalt-card-edge) pb-(--basalt-card-edge)">
            <Contents left={data} />
          </div>
        </Card>
      )}
    </div>
  )
}
