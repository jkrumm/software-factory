import { Loading } from '@/components/loading'
import { PageBox } from '@/components/talk/page-box'
import type {
  ArtifactSearch,
  LibraryDocument,
  LibraryModel,
  LibraryPlan,
  ProductModel,
} from '@software-factory/contract'
import { useControl, useNow } from 'basalt-ui'
import { RowList } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { linkOptions } from '@tanstack/react-router'
import { filter, filters } from 'basalt-ui/controls'
import { EmptyState, Heading, QueryState, Section } from 'basalt-ui/page'
import { Card } from 'basalt-ui/ui/card'
import { Status } from 'basalt-ui/ui/status'
import { useState, type ReactNode } from 'react'
import { Fold } from '@/components/kit/fold'
import { DocumentLink, DocumentRows, PlanBlock, PlanName } from '@/components/library/row'
import { Answer, Page, PageHead } from '@/components/page'
import { productTabs } from '@/components/product/product-tabs'
import { useViewHead } from '@/components/product/view-head'
import { libraryAnswer } from '@/lib/answers'
import { ageWords } from '@/lib/age'
import { libraryFilters } from '@/lib/filters'
import { stopOf } from '@/lib/tabs'
import { format } from '@/lib/format'
import {
  commentWords,
  DOCUMENT_KINDS,
  type DocumentKind,
  ofKind,
  plainDays,
  plainSentence,
  shelvesOf,
  stopWords,
  whenWords,
} from '@/lib/library'
import { pick } from '@/lib/pick-control'
import { useScreen, useScreenNote } from '@/lib/screen'
import { SEARCH_MIN, useDocumentSearch, useLibrary, usePastDocuments } from '@/queries/library'

const KIND_LABELS: Record<DocumentKind, string> = {
  all: 'All',
  plans: 'Plans',
  pictures: 'Pictures',
  agents: 'By agents',
}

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

/** A card's right hand: where he stopped, as this device kept it, else when he had it open. */
const stoppedAt = (document: LibraryDocument, now: number): string =>
  stopWords(stopOf(document.id), document.minutes) ?? (document.openedAt ? whenWords(document.openedAt, now) : '')

/** What he had open last, each a thing opened as a whole; on a phone they stand beside each other. */
function OpenAgain({ documents, now }: { documents: readonly LibraryDocument[]; now: number }) {
  return (
    <Section title="Open again">
      {documents.length === 0 ? (
        <EmptyState tier="line" cause="Documents you open will appear here." />
      ) : (
        <ScrollArea orientation="horizontal" fit="wrap" aria-label="Cards">
          <div className="flex w-0 min-w-full gap-3 p-1">
            {documents.map((document) => (
              <Card key={document.id} className="relative min-w-56 flex-1 @regular:min-w-0">
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="truncate font-semibold">
                    <DocumentLink id={document.id}>{document.title}</DocumentLink>
                  </p>
                  <p className="line-clamp-2 text-sm text-muted-foreground">{plainSentence(document.sentence)}</p>
                </div>
                <p className="mt-auto flex justify-between gap-2 pt-2 text-sm text-muted-foreground">
                  <span className="shrink-0">{document.product ?? ''}</span>
                  <span className="truncate tabular-nums">{stoppedAt(document, now)}</span>
                </p>
              </Card>
            ))}
          </div>
        </ScrollArea>
      )}
    </Section>
  )
}

/** The rows of a list that show before the rest fold. */
const NEW_ROWS = 8
const COMMENT_ROWS = 7
const AGENT_ROWS = 30

/** The first rows, and the rest behind "N more". */
function Capped<T>({
  name,
  items,
  cap,
  draw,
}: {
  name: string
  items: readonly T[]
  cap: number
  draw: (some: readonly T[]) => ReactNode
}) {
  const more = items.slice(cap)
  return (
    <>
      {draw(items.slice(0, cap))}
      {more.length > 0 ? (
        <Unfold name={name} title={`${more.length} more`}>
          {(open) => (open ? draw(more) : null)}
        </Unfold>
      ) : null}
    </>
  )
}

/** His comments of the last two weeks and the open ones, with what became of them. */
function Comments({ comments, now }: { comments: LibraryModel['comments']; now: number }) {
  const total = (entry: LibraryModel['comments'][number]): number =>
    entry.count + entry.applied + entry.deferred + entry.declined
  const sum = comments.reduce((all, entry) => all + total(entry), 0)
  return (
    <Section title="Your comments" {...(sum > 0 ? { summary: String(sum) } : {})}>
      {comments.length === 0 ? (
        <EmptyState tier="line" cause="No comments in the last two weeks." />
      ) : (
        <Capped
          name="comments"
          items={comments}
          cap={COMMENT_ROWS}
          draw={(some) => (
            <RowList
              size={48}
              label="Your comments"
              items={some.map((entry) => ({
                key: entry.id,
                label: entry.title,
                detail: commentWords(entry, now),
                href: navTarget(
                  linkOptions({ to: '/artifacts/$id', params: { id: entry.id }, state: { fromLibrary: true } }),
                ),
                data: { 'data-peek': 'off', 'data-document': entry.id },
              }))}
            />
          )}
        />
      )}
    </Section>
  )
}

function PastMonths({
  product,
  kind,
  open,
  sent,
  now,
}: {
  product: string
  kind: DocumentKind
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
      <Loading height={80} />
    )
  const months = past.data.past.months
    .map(({ month, documents }) => ({ month, documents: documents.filter((one) => ofKind(one, kind)) }))
    .filter(({ documents }) => documents.length > 0)
  return (
    <div className="flex flex-col gap-4">
      {months.map(({ month, documents }) => (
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

interface ListProps {
  model: LibraryModel
  product: string
  kind: DocumentKind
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
      {groups.map((group) => (
        <PlanBlock
          key={group.plan}
          name={<PlanName group={group} />}
          group={group}
          documents={group.documents}
          sent={sent}
          now={now}
        />
      ))}
    </>
  )
}

/** New to him, then every other document under its plan; the older ones behind "N more". */
function Current({ model, product, kind, now }: ListProps) {
  const sent = new Map(model.comments.map((entry) => [entry.id, entry.count] as const))
  const shelves = shelvesOf(model, kind)
  const planOf = new Map(
    model.current.flatMap((group) =>
      group.name ? group.documents.map((document) => [document.id, group.name ?? ''] as const) : [],
    ),
  )
  const hidden =
    shelves.rest.plans.reduce((sum, group) => sum + group.documents.length, 0) +
    shelves.rest.loose.length +
    (kind === 'all' ? model.past.count : 0)
  const behind = hidden > 0 || (kind !== 'all' && model.past.count > 0)
  const none = shelves.fresh.length === 0 && shelves.plans.length === 0 && shelves.loose.length === 0
  // with everything new to him the heading would stand over nothing
  const listed = shelves.plans.length > 0 || shelves.loose.length > 0
  return (
    <>
      {shelves.fresh.length > 0 ? (
        <Section title="New to you">
          <Capped
            name="new"
            items={shelves.fresh}
            cap={NEW_ROWS}
            draw={(some) => (
              <DocumentRows
                documents={some}
                sent={sent}
                label="New to you"
                place={(document) => planOf.get(document.id) ?? document.product}
                now={now}
              />
            )}
          />
        </Section>
      ) : null}
      {listed || behind || shelves.fresh.length === 0 ? (
        <Section title="By plan">
          {none ? <EmptyState tier="line" cause={behind ? 'No current document here.' : 'None of this kind.'} /> : null}
          <Plans groups={shelves.plans} sent={sent} now={now} />
          {shelves.loose.length > 0 ? (
            <PlanBlock name="Without a plan" documents={shelves.loose} sent={sent} now={now} />
          ) : null}
          {behind ? (
            <Unfold key={kind} name={`more-${kind}`} title={hidden > 0 ? `${hidden} more` : 'Past documents'}>
              {(open) =>
                open ? (
                  <>
                    <Plans groups={shelves.rest.plans} sent={sent} now={now} />
                    {shelves.rest.loose.length > 0 ? (
                      <PlanBlock name="Without a plan" documents={shelves.rest.loose} sent={sent} now={now} />
                    ) : null}
                    <PastMonths product={product} kind={kind} open={open} sent={sent} now={now} />
                  </>
                ) : null
              }
            </Unfold>
          ) : null}
        </Section>
      ) : null}
    </>
  )
}

/** What agents wrote for agents, newest first: specs, evidence and measured figures. */
function ByAgents({ model, now }: { model: LibraryModel; now: number }) {
  const documents = model.agents.documents
  if (!documents) return <Loading height={200} />
  return (
    <Section title="Newest first">
      {documents.length === 0 ? (
        <EmptyState tier="line" cause="Nothing was written for agents here." />
      ) : (
        <Capped
          name="agents"
          items={documents}
          cap={AGENT_ROWS}
          draw={(some) => (
            <DocumentRows
              documents={some}
              sent={new Map()}
              label="Written by agents"
              place={(document) => document.product}
              now={now}
            />
          )}
        />
      )}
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
      <Loading height={120} />
    )
  const hits = search.data.results
  if (hits.length === 0) return <EmptyState tier="line" cause="No document found. Try fewer words or all products." />
  return (
    <ul aria-label="Found" className="min-w-0">
      {hits.map((hit) => (
        <Hit key={hit.id} hit={hit} />
      ))}
    </ul>
  )
}

/** What he can open again, then the documents, and beside them what became of his comments. */
function Shelves({ model, product, kind, now, again }: ListProps & { again: boolean }) {
  return (
    <div className="grid min-w-0 items-start gap-6 @wide:grid-cols-3">
      <div className="@container flex min-w-0 flex-col gap-6 @wide:col-span-2">
        {again ? <OpenAgain documents={model.again.slice(0, 3)} now={now} /> : null}
        {kind === 'agents' ? (
          <ByAgents model={model} now={now} />
        ) : (
          <Current model={model} product={product} kind={kind} now={now} />
        )}
      </div>
      <aside className="min-w-0">
        <Comments comments={model.comments} now={now} />
      </aside>
    </div>
  )
}

/** Documents: what he can open again, what is new to him, every document by its plan, and his comments beside them. */
export function LibraryPage({ product: at }: { product?: ProductModel }) {
  const [picked] = useControl(libraryFilters.field.product)
  const product = at?.name ?? picked
  const bar = useViewHead(at, 'Documents')
  const [q] = useControl(libraryFilters.field.q)
  const [kind] = useControl(libraryFilters.field.kind)
  const query = useLibrary(product, { agents: kind === 'agents' })
  const screen = useScreen(query)
  const failureWords = useScreenNote(screen, query.error)
  const now = useNow(30_000)
  const model = query.data
  const said = model ? libraryAnswer(model, { kind, product, newest: (iso) => whenWords(iso, now) }) : null
  // the list stays on screen while the server is away, with its age
  const away =
    model && (query.isError || query.failureCount > 0)
      ? `The server cannot be reached. This is the list from ${ageWords(now - query.dataUpdatedAt)}.`
      : null

  return (
    <Page>
      <PageHead
        {...bar}
        tools={{
          tabs: at ? productTabs(at.key, 'documents') : { state: libraryFilters.field.kind, label: 'Show' },
          ...(model
            ? {
                controls: filters([
                  // a product's page has its own tabs, so the kind stands beside the search there
                  at
                    ? filter(libraryFilters.field.kind, 'Show', {
                        as: pick,
                        options: DOCUMENT_KINDS.map((value) => ({ value, label: KIND_LABELS[value] })),
                      })
                    : filter(libraryFilters.field.product, 'Product', {
                        as: pick,
                        options: ['', ...model.products].map((name) => ({
                          value: name,
                          label: name || 'All products',
                        })),
                      }),
                ]),
              }
            : {}),
          search: { state: libraryFilters.field.q, label: at ? 'Find in its documents' : 'Find in every document' },
        }}
      >
        <Answer
          loading={!said && screen !== 'failed'}
          sentence={said?.sentence ?? 'Documents'}
          kept={Boolean(said)}
          facts={[away, ...(said?.facts ?? [])]}
        />
      </PageHead>
      <div className="@container flex min-w-0 flex-col gap-4">
        {model ? (
          q.trim().length >= SEARCH_MIN ? (
            <Found words={q} product={product} />
          ) : (
            <Shelves model={model} product={product} kind={kind} now={now} again={kind === 'all'} />
          )
        ) : screen === 'failed' ? (
          <QueryState
            phase={{ tag: 'error', message: failureWords ?? '', retry: () => void query.refetch() }}
            label="the documents"
          />
        ) : (
          <Loading height={400} />
        )}
      </div>
      <PageBox hint="Ask about any document" about={product ? `Documents of ${product}` : 'Documents'} of={product} />
    </Page>
  )
}
