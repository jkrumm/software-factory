import type { ArtifactSearch, LibraryDocument, LibraryModel, LibraryPlan } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Heading, Page, PageBar, QueryState, Section } from 'basalt-ui/page'
import { Card } from 'basalt-ui/ui/card'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Status } from 'basalt-ui/ui/status'
import { useState, type ReactNode } from 'react'
import { Fold } from '@/components/kit/fold'
import { Skeleton } from '@/components/kit/skeleton'
import { DocumentLink, DocumentRows, PlanBlock, PlanName, ROW_FOCUS } from '@/components/library/row'
import { ageWords } from '@/lib/age'
import { libraryFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { commentWords, measuredOf, plainDays, plainSentence, planStateWords, shelvesOf, whenWords } from '@/lib/library'
import { useScreen, useScreenNote } from '@/lib/screen'
import { SEARCH_MIN, useDocumentSearch, useLibrary, usePastDocuments } from '@/queries/library'

/** The folds he opened, kept while the app runs: Back from a document finds its row where he left it. */
const openFolds = new Set<string>()

function Unfold({
  name,
  title,
  summary,
  children,
}: {
  name: string
  title: string
  summary?: string
  children: (open: boolean) => ReactNode
}) {
  const [open, setOpen] = useState(() => openFolds.has(name))
  return (
    <Fold
      quiet
      title={title}
      {...(summary === undefined ? {} : { summary })}
      open={open}
      onOpenChange={(next) => {
        if (next) openFolds.add(name)
        else openFolds.delete(name)
        setOpen(next)
      }}
    >
      {children(open)}
    </Fold>
  )
}

function Products({ products, chosen }: { products: readonly string[]; chosen: string }) {
  return (
    // one line that scrolls: wrapped, a phone's products would push the page's own answer out of view
    <ScrollArea orientation="horizontal" fit="wrap">
      <nav aria-label="Products" className="flex gap-1 @regular:flex-wrap">
        {['', ...products].map((product) => (
          <Link
            key={product}
            to="/library"
            {...libraryFilters.field.product.link(product)}
            aria-current={product === chosen ? 'true' : undefined}
            className={cn(
              'inline-flex min-h-8 shrink-0 items-center whitespace-nowrap rounded-md px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11',
              product === chosen ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent',
            )}
          >
            {product || 'All products'}
          </Link>
        ))}
      </nav>
    </ScrollArea>
  )
}

function OpenAgain({ documents, now }: { documents: readonly LibraryDocument[]; now: number }) {
  return (
    <Section title="Open again">
      {documents.length === 0 ? (
        <p className="text-sm text-muted-foreground">Documents you open will appear here.</p>
      ) : (
        <div className="grid min-w-0 grid-cols-2 gap-3 @regular:grid-cols-4">
          {documents.map((document) => (
            <Card key={document.id} className="relative min-w-0">
              <div className="flex min-w-0 flex-col gap-1">
                <p className="font-semibold wrap-anywhere">
                  <DocumentLink id={document.id}>{document.title}</DocumentLink>
                </p>
                <p className="line-clamp-3 text-sm text-muted-foreground">{plainSentence(document.sentence)}</p>
              </div>
              <p className="mt-auto flex justify-between gap-2 pt-2 text-sm text-muted-foreground">
                <span className="truncate">{document.product ?? ''}</span>
                <span className="shrink-0 tabular-nums">
                  {document.openedAt ? whenWords(document.openedAt, now) : ''}
                </span>
              </p>
            </Card>
          ))}
        </div>
      )}
    </Section>
  )
}

/** The rows of a side block that show before the rest fold. */
const SIDE_ROWS = 5

/** One block at the side; a quiet one is a single line. */
function Side({ title, note, quiet, rows }: { title: string; note?: string; quiet: string; rows: ReactNode[] }) {
  const summary = rows.length === 0 ? quiet : note
  const more = rows.slice(SIDE_ROWS)
  return (
    <Section title={title} {...(summary ? { summary } : {})}>
      {rows.length > 0 ? <ul className="min-w-0">{rows.slice(0, SIDE_ROWS)}</ul> : null}
      {more.length > 0 ? (
        <Unfold name={title} title={`${more.length} more`}>
          {(open) => (open ? <ul className="min-w-0">{more}</ul> : null)}
        </Unfold>
      ) : null}
    </Section>
  )
}

function SideRow({ id, title, words }: { id: string; title: string; words: string }) {
  return (
    <li className="relative min-h-11 rounded-md border-t py-2 hover:bg-accent">
      <p className="line-clamp-1 text-sm font-medium wrap-anywhere @regular:line-clamp-none">
        <DocumentLink id={id}>{title}</DocumentLink>
      </p>
      <p className="text-sm text-muted-foreground wrap-anywhere">{words}</p>
    </li>
  )
}

function Sides({ model, now }: { model: LibraryModel; now: number }) {
  const open = model.comments.reduce((sum, entry) => sum + entry.count, 0)
  return (
    <aside className="flex min-w-0 flex-col gap-6">
      <Side
        title="Asks you"
        {...(model.asks.length > 0 ? { note: String(model.asks.length) } : {})}
        quiet="No document waits for an answer."
        rows={model.asks.map((document) => (
          <SideRow key={document.id} id={document.id} title={document.title} words={plainSentence(document.sentence)} />
        ))}
      />
      <Side
        title="Your comments"
        {...(open > 0 ? { note: `${open} open` } : {})}
        quiet="None in the last two weeks."
        rows={model.comments.map((entry) => (
          <SideRow key={entry.id} id={entry.id} title={entry.title} words={commentWords(entry, now)} />
        ))}
      />
      <Side
        title="Measured for you"
        quiet="No figure for a current plan."
        rows={measuredOf(model).map((one) => (
          <SideRow key={one.id} id={one.id} title={one.plan} words={one.words} />
        ))}
      />
    </aside>
  )
}

function PastMonths({
  product,
  open,
  sent,
  now,
}: {
  product: string
  open: boolean
  sent: ReadonlyMap<string, number>
  now: number
}) {
  const past = usePastDocuments(product, open)
  if (!open) return null
  if (!past.data?.past.months)
    return past.isError ? (
      <Status tone="warn">The past documents did not load. Close this and open it again.</Status>
    ) : (
      <Skeleton height={80} width="100%" />
    )
  return (
    <div className="flex flex-col gap-4">
      {past.data.past.months.map(({ month, documents }) => (
        <section key={month} aria-label={month} className="min-w-0">
          <Heading level={3}>
            {format.date(new Date(`${month}-01T12:00:00Z`), 'day', { month: 'long', year: 'numeric', day: undefined })}
          </Heading>
          <DocumentRows documents={documents} sent={sent} now={now} />
        </section>
      ))}
    </div>
  )
}

interface CurrentProps {
  model: LibraryModel
  product: string
  now: number
}

function Plans({
  groups,
  sent,
  now,
}: {
  groups: readonly LibraryPlan[]
  sent: ReadonlyMap<string, number>
  now: number
}) {
  return (
    <>
      {groups.map((group) =>
        group.documents.length > 0 ? (
          <PlanBlock
            key={group.plan}
            name={<PlanName group={group} />}
            group={group}
            documents={group.documents}
            sent={sent}
            now={now}
          />
        ) : (
          <p key={group.plan} className="border-t py-2 text-sm">
            <PlanName group={group} />
            <span className="text-muted-foreground"> · {planStateWords(group)}</span>
          </p>
        ),
      )}
    </>
  )
}

function Current({ model, product, now }: CurrentProps) {
  const sent = new Map(model.comments.map((entry) => [entry.id, entry.count] as const))
  const shelves = shelvesOf(model)
  const pastWords = `${model.past.count} past ${model.past.count === 1 ? 'document' : 'documents'}`
  return (
    <Section title="Current" summary="by plan">
      {model.current.length === 0 ? (
        <p className="text-sm text-muted-foreground">No current document here. Search finds the past ones.</p>
      ) : null}
      <Plans groups={shelves.plans} sent={sent} now={now} />
      {shelves.morePlans.length > 0 ? (
        <Unfold name="plans" title={`${shelves.morePlans.length} more plans`}>
          {(open) => (open ? <Plans groups={shelves.morePlans} sent={sent} now={now} /> : null)}
        </Unfold>
      ) : null}
      {shelves.measuring.length > 0 ? (
        <Unfold
          name="measuring"
          title="Built and being measured"
          summary={shelves.measuring.map((g) => g.name).join(', ')}
        >
          {(open) => (open ? <Plans groups={shelves.measuring} sent={sent} now={now} /> : null)}
        </Unfold>
      ) : null}
      {shelves.loose.length > 0 ? <PlanBlock name="No plan" documents={shelves.loose} sent={sent} now={now} /> : null}
      {shelves.moreLoose.length > 0 ? (
        <Unfold name="loose" title={`${shelves.moreLoose.length} more without a plan`}>
          {(open) => (open ? <DocumentRows documents={shelves.moreLoose} sent={sent} now={now} /> : null)}
        </Unfold>
      ) : null}
      {model.past.count > 0 ? (
        <Unfold name="past" title={pastWords}>
          {(open) => <PastMonths product={product} open={open} sent={sent} now={now} />}
        </Unfold>
      ) : null}
    </Section>
  )
}

function Hit({ hit }: { hit: ArtifactSearch['results'][number] }) {
  return (
    <li className="relative min-h-11 rounded-md border-t py-2 hover:bg-accent">
      <p className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="min-w-0 font-medium wrap-anywhere">
          <DocumentLink id={hit.id}>{hit.title}</DocumentLink>
        </span>
        <span className="shrink-0 text-sm text-muted-foreground">{hit.product ?? ''}</span>
      </p>
      <p className="text-sm text-muted-foreground wrap-anywhere">
        {hit.comment?.author === 'owner' ? `You: ${hit.comment.comment}` : plainDays(hit.passage)}
      </p>
    </li>
  )
}

function Found({ words, product }: { words: string; product: string }) {
  const search = useDocumentSearch(words, product)
  if (!search.data)
    return search.isError ? (
      <Status tone="warn">The search is away. Try again in a moment.</Status>
    ) : (
      <Skeleton height={120} width="100%" />
    )
  const hits = search.data.results
  if (hits.length === 0)
    return <p className="text-sm text-muted-foreground">No document found. Try fewer words or all products.</p>
  return (
    <ul aria-label="Found" className="min-w-0">
      {hits.map((hit) => (
        <Hit key={hit.id} hit={hit} />
      ))}
    </ul>
  )
}

/** Open again, then what waits beside it, then the current documents: one order, two columns where there is room. */
function Shelves({ model, product, now }: CurrentProps) {
  return (
    <div className="grid min-w-0 items-start gap-6 @wide:grid-cols-4">
      <div className="@container min-w-0 @wide:col-span-3 @wide:col-start-1 @wide:row-start-1">
        <OpenAgain documents={model.again} now={now} />
      </div>
      <div className="min-w-0 @wide:col-start-4 @wide:row-span-2 @wide:row-start-1">
        <Sides model={model} now={now} />
      </div>
      <div className="@container min-w-0 @wide:col-span-3 @wide:col-start-1 @wide:row-start-2">
        <Current model={model} product={product} now={now} />
      </div>
    </div>
  )
}

/** The Library: search, what he had open, the current documents by their plan, and what waits beside them. */
export function LibraryPage() {
  const [product] = useControl(libraryFilters.field.product)
  const [q] = useControl(libraryFilters.field.q)
  const query = useLibrary(product)
  const screen = useScreen(query)
  const failureWords = useScreenNote(screen, query.error)
  const now = useNow(30_000)
  const model = query.data
  // the list stays on screen while the server is away, with its age
  const away =
    model && (query.isError || query.failureCount > 0)
      ? `The server cannot be reached. This is the list from ${ageWords(now - query.dataUpdatedAt)}.`
      : null

  return (
    <Page>
      <PageBar title="Documents" search={{ state: libraryFilters.field.q, label: 'Find in every document' }} />
      <div className="@container flex min-w-0 flex-col gap-4">
        {away ? <Status tone="warn">{away}</Status> : null}
        {model ? (
          <>
            <Products products={model.products} chosen={product} />
            {q.trim().length >= SEARCH_MIN ? (
              <Found words={q} product={product} />
            ) : (
              <Shelves model={model} product={product} now={now} />
            )}
          </>
        ) : screen === 'failed' ? (
          <QueryState
            phase={{ tag: 'error', message: failureWords ?? '', retry: () => void query.refetch() }}
            label="the documents"
          />
        ) : (
          <Skeleton height={400} width="100%" />
        )}
        <p className="pt-2 text-sm text-muted-foreground">
          <Link
            to="/reading"
            className={`${ROW_FOCUS} inline-flex min-h-6 items-center underline pointer-coarse:min-h-11`}
          >
            The list of every artifact and collection
          </Link>
        </p>
      </div>
    </Page>
  )
}
