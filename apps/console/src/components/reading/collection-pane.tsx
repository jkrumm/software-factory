import { Link, linkOptions } from '@tanstack/react-router'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { Section } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { useEffect, useState } from 'react'
import { PinButton } from '@/components/reading/pin-button'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState } from '@/components/page'
import { ageWords } from '@/lib/age'
import { markCollectionRead } from '@/lib/api'
import { type CollectionEntry, type Hidden, HIDDEN_WORDS } from '@/lib/artifacts'
import { ARTIFACT_KIND_LABEL } from '@/lib/needs'
import { queryClient } from '@/queries/client'
import type { Endeavour } from '@/lib/reading-list'
import { figureWords } from '@/lib/reading-list'

type RowListItem = RowListProps['items'][number]

/**
 * A collection beside the list: what it holds, what changed in it, and its running summary. Opening it (not a `glance`)
 * marks it read; the changes shown are the ones from before that mark.
 */
export function CollectionPane({
  entry,
  loading,
  hidden,
  endeavour,
  now,
  glance,
}: {
  entry: CollectionEntry | undefined
  loading: boolean
  hidden: ReadonlyMap<string, Hidden>
  endeavour: Endeavour | undefined
  now: number
  glance?: boolean
}) {
  const id = entry?.collection.id
  // the changes as they stood when the pane opened: the mark below clears them from the list
  const [seen, setSeen] = useState<{ id: string; texts: string[] } | null>(null)
  if (entry && seen?.id !== entry.collection.id)
    // "not opened yet" is no change to list: it is the whole collection
    setSeen({
      id: entry.collection.id,
      texts: entry.collection.changedSinceSeen.changes.flatMap((c) => (c.kind === 'new' ? [] : [c.text])),
    })
  useEffect(() => {
    if (glance || id === undefined) return
    void markCollectionRead(id)
      .then(() =>
        Promise.all(
          ['artifact-collections', 'open-for-you'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
        ),
      )
      .catch(() => undefined)
  }, [id, glance])

  if (!entry)
    return loading ? (
      <div aria-busy aria-label="Loading the collection" className="grid gap-2 p-4">
        <Skeleton height={32} width={240} />
        <Skeleton height={240} />
      </div>
    ) : (
      <EmptyState title="No such collection" cause="It may have been renamed or removed. Pick one from the list." />
    )

  const { collection, members } = entry
  const lead = members.find((row) => row.artifact.id === collection.lead)
  const rest = members.filter((row) => row !== lead)
  const ordered = lead ? [lead, ...rest] : rest
  const changes = seen?.id === collection.id ? seen.texts : []
  return (
    <ScrollArea aria-label={collection.title} className="max-h-full">
      <div className="flex flex-col gap-4 p-4 @regular:px-8 @regular:py-6">
        <header className="flex flex-col gap-3">
          {/* oxlint-disable-next-line basalt/primitive-bypass -- the title reads like the artifact's beside it; the one PageBar is the list's */}
          <h1 className="font-heading text-xl font-semibold tracking-tight">{collection.title}</h1>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
              <p className="text-xs text-muted-foreground">
                <Link
                  to="/projects/$name"
                  params={{ name: collection.repo }}
                  className="rounded-md outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {collection.repo}
                </Link>
                {` · ${collection.memberCount} ${collection.memberCount === 1 ? 'page' : 'pages'}`}
                {collection.openComments > 0
                  ? ` · ${collection.openComments} open ${collection.openComments === 1 ? 'comment' : 'comments'}`
                  : ''}
                {collection.lastChange
                  ? ` · changed ${ageWords(Math.max(0, now - Date.parse(collection.lastChange)))}`
                  : ''}
              </p>
              <PinButton collection={collection} />
            </div>
            {endeavour ? (
              <section aria-label="Where it stands" className="flex max-w-prose flex-col gap-1 text-sm">
                <p className="text-xs text-muted-foreground tabular-nums">{figureWords(endeavour)}</p>
                {endeavour.summary ? <p>{endeavour.summary}</p> : null}
              </section>
            ) : null}
          </div>
        </header>
        {changes.length > 0 && !glance ? (
          <Section title="Changed since you looked" headingLevel={3}>
            <ul className="flex max-w-prose list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
              {changes.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </Section>
        ) : null}
        <RowList
          title="Pages"
          lines={2}
          {...(ordered.length === 0
            ? { empty: { cause: 'No page yet. Add pages with `factory artifact collection-edit`.' } }
            : {})}
          bodyRows={Math.max(1, ordered.length)}
          items={ordered.map((row): RowListItem => {
            const tag = row === lead ? 'Overview' : hidden.get(row.artifact.id)
            return {
              key: row.artifact.id,
              label: row.artifact.title,
              detail: [
                ARTIFACT_KIND_LABEL[row.artifact.kind] ?? row.artifact.kind,
                tag ? (tag === 'Overview' ? tag : HIDDEN_WORDS[tag]) : null,
                row.issue ? `Issue ${row.issue}` : null,
              ]
                .filter(Boolean)
                .join(' · '),
              value: ageWords(Math.max(0, now - Date.parse(row.artifact.createdAt))),
              href: navTarget(linkOptions({ to: '/artifacts/$id', params: { id: row.artifact.id } })),
            }
          })}
        />
      </div>
    </ScrollArea>
  )
}
