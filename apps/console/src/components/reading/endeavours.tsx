import { Link } from '@tanstack/react-router'
import { Card, CardBand, Inset } from 'basalt-ui/ui/card'
import { Skeleton } from '@/components/kit/skeleton'
import { type Endeavour, figureWords } from '@/lib/reading-list'

const ROW =
  'flex flex-col gap-0.5 rounded-ctrl py-2 outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50'

/** One running endeavour: its title, its figures and the words written from them. It opens its collection or its plan. */
function EndeavourRow({ endeavour }: { endeavour: Endeavour }) {
  const { shipped, open, waiting } = endeavour.figures
  const quiet = shipped === 0 && open === 0 && waiting === 0
  const body = (
    <>
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 truncate text-sm font-medium">{endeavour.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {endeavour.kind === 'plan' ? 'Plan' : 'Collection'}
        </span>
      </span>
      {!quiet ? (
        <span className="block text-xs text-muted-foreground tabular-nums">{figureWords(endeavour)}</span>
      ) : null}
      {!quiet && endeavour.summary ? (
        <span className="line-clamp-3 text-xs text-foreground/80">{endeavour.summary}</span>
      ) : null}
    </>
  )
  if (endeavour.kind === 'plan')
    return endeavour.repo ? (
      <Link to="/projects/$name/plan" params={{ name: endeavour.repo }} className={ROW}>
        {body}
      </Link>
    ) : (
      <div className={ROW}>{body}</div>
    )
  return (
    <Link to="/artifacts/collections/$id" params={{ id: endeavour.id.replace(/^collection:/, '') }} className={ROW}>
      {body}
    </Link>
  )
}

/** The running endeavours with their living summaries; `undefined` while they load. */
export function Endeavours(props: EndeavoursProps) {
  return (
    // the container the shipped list cards sit in: their head and rows take their padding from its width
    <section aria-label="Endeavours" className="@container min-w-0">
      <Card flush>
        <CardBand title="Endeavours" />
        <Inset>
          <EndeavourRows {...props} />
        </Inset>
      </Card>
    </section>
  )
}

interface EndeavoursProps {
  items: readonly Endeavour[] | undefined
  failed: boolean
  /** a filter is set, so an empty list is the filter's */
  filtered: boolean
}

function EndeavourRows({ items, failed, filtered }: EndeavoursProps) {
  if (items === undefined)
    return failed ? (
      <p className="text-xs text-muted-foreground">The endeavours cannot be read. This page retries by itself.</p>
    ) : (
      <div aria-busy aria-label="Loading the endeavours" className="grid gap-2">
        <Skeleton height={48} />
        <Skeleton height={48} />
      </div>
    )
  if (items.length === 0)
    return (
      <p className="text-xs text-muted-foreground">
        {filtered
          ? 'Nothing here passes the filters.'
          : 'No endeavour runs. Pin a collection or add rows to a project plan.'}
      </p>
    )
  return (
    <ul className="flex flex-col">
      {items.map((endeavour) => (
        <li key={endeavour.id}>
          <EndeavourRow endeavour={endeavour} />
        </li>
      ))}
    </ul>
  )
}
