import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { pick } from '@/lib/pick-control'
import { useMemo } from 'react'
import { ArtifactRowLink, CollectionCard, CollectionRow, hiddenTag } from '@/components/collection'
import { EmptyState, Page, PageHeader } from '@/components/page'
import { Fold } from '@/components/kit/fold'
import { Skeleton } from '@/components/kit/skeleton'
import {
  ARTIFACT_KINDS,
  artifactsNote,
  entriesOf,
  hiddenRows,
  kindCounts,
  listedRows,
  projectCounts,
  projectsOfRows,
  rowsOf,
  shelfOf,
} from '@/lib/artifacts'
import { ARTIFACT_KIND_LABEL } from '@/lib/needs'
import { readingFilters } from '@/lib/filters'
import { useNow } from '@/lib/now'
import { useArtifactList, useCollectionList, useIssueCards } from '@/lib/queries'
import { useScreen, useScreenNote } from '@/lib/screen'

export const Route = createFileRoute('/artifacts/')({
  /** `kind` shows one kind, `project` one project and `all` the pages the default view leaves out: `/artifacts?kind=report` is a linkable view. */
  validateSearch: readingFilters.validateSearch,
  search: { middlewares: readingFilters.middlewares },
  component: Artifacts,
})

function Artifacts() {
  const list = useArtifactList()
  const collectionList = useCollectionList()
  const cards = useIssueCards(true)
  const screen = useScreen(list)
  const note = useScreenNote(screen, list.error)
  const [rawKind] = useControl(readingFilters.field.kind)
  const kind = rawKind === '' ? undefined : rawKind
  const [rawProject] = useControl(readingFilters.field.project)
  const project = rawProject === '' ? undefined : rawProject
  const [all] = useControl(readingFilters.field.all)
  const now = useNow(30_000)
  const rows = useMemo(
    () => (list.data ? rowsOf(list.data.artifacts, cards.data?.issues ?? []) : []),
    [list.data, cards.data],
  )
  const hidden = useMemo(() => hiddenRows(rows), [rows])
  const listed = useMemo(() => listedRows(rows, all), [rows, all])
  const entries = useMemo(() => entriesOf(collectionList.data?.collections ?? [], rows), [collectionList.data, rows])

  if (!list.data)
    return (
      <Page fluid>
        <PageHeader title="Reading" loading={screen === 'loading'} holdBar={screen === 'loading'} note={note} />
        {screen === 'loading' ? (
          <div aria-busy aria-label="Loading the artifacts" className="grid gap-2">
            {Array.from({ length: 6 }, (_, row) => (
              <Skeleton key={row} height={44} />
            ))}
          </div>
        ) : null}
      </Page>
    )

  if (rows.length === 0)
    return (
      <Page fluid>
        <PageHeader title="Reading" />
        <EmptyState
          title="No artifact yet"
          cause="A Spec, Concept or Report shows here as soon as a lead hands one over."
        />
      </Page>
    )

  const filters = { ...(kind ? { kind } : {}), ...(project ? { project } : {}) }
  const shelf = shelfOf(entries, listed, filters, hidden)
  const kinds = kindCounts(listed, project)
  const projects = projectCounts(listed, kind)
  const filtered = Boolean(kind || project)
  const shown = shelf.groups.reduce((n, group) => n + group.items.length, 0) + shelf.pinned.length
  const left = all ? 0 : hidden.size
  const controls = filterSlot([
    spec(readingFilters.field.kind, 'Kind', {
      options: [
        { value: '', label: 'All' },
        ...ARTIFACT_KINDS.map((k) => ({ value: k, label: ARTIFACT_KIND_LABEL[k] ?? k })),
      ],
      facets: ARTIFACT_KINDS.map((k) => ({ value: k, count: kinds[k] })),
    }),
    spec(readingFilters.field.project, 'Project', {
      as: pick,
      options: [
        { value: '', label: 'All' },
        ...projectsOfRows(listed, project).map((name) => ({ value: name, label: name })),
      ],
      facets: projectsOfRows(listed, project).map((name) => ({ value: name, count: projects[name] ?? 0 })),
    }),
    spec(readingFilters.field.all, 'Show all', { as: 'switch' }),
  ])

  return (
    <Page fluid>
      <PageHeader title="Reading" note={artifactsNote(shown, listed.length, filtered, left)} controls={controls} />
      {shelf.pinned.length > 0 ? (
        <section aria-label="Pinned collections" className="mb-8">
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {shelf.pinned.map((entry) => (
              <li key={entry.collection.id} className="flex">
                <div className="flex w-full flex-col">
                  <CollectionCard entry={entry} now={now} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {shelf.groups.length === 0 && shelf.pinned.length === 0 ? (
        <EmptyState
          title="Nothing matches"
          cause="No artifact has this kind in this project. Remove a filter to see the rest."
        />
      ) : (
        <div className="flex flex-col gap-1" aria-label="Artifacts by project" role="group">
          {shelf.groups.map(({ project: name, items }) => (
            <Fold key={`${name}-${filtered}`} title={name} count={items.length} defaultOpen={filtered}>
              <ul className="flex flex-col text-[length:var(--basalt-text-sm)]">
                {items.map((item) => (
                  <li
                    key={item.kind === 'collection' ? item.entry.collection.id : item.row.artifact.id}
                    className="not-first:border-t"
                  >
                    {item.kind === 'collection' ? (
                      <CollectionRow entry={item.entry} now={now} />
                    ) : (
                      <ArtifactRowLink row={item.row} now={now} tag={hiddenTag(item.hidden)} />
                    )}
                  </li>
                ))}
              </ul>
            </Fold>
          ))}
        </div>
      )}
    </Page>
  )
}
