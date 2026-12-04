// oxlint-disable-next-line basalt/import-boundary -- the Console binds its keys with the hotkeys library, as the shell does
import { useHotkeys } from '@tanstack/react-hotkeys'
import { createFileRoute, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { Page, PageBar, SplitPage, useSizeClass } from 'basalt-ui/page'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Status } from 'basalt-ui/ui/status'
import { useEffect, useMemo, useState } from 'react'
import { useReadingData } from '@/components/reading/data'
import { type ChangedRow, ReadingList } from '@/components/reading/list'
import { Preview } from '@/components/reading/preview'
import { markArtifactRead, markCollectionRead, pinCollection } from '@/lib/api'
import { ARTIFACT_KINDS, kindCounts, listedRows, projectCounts, projectsOfRows } from '@/lib/artifacts'
import { readingFilters } from '@/lib/filters'
import { ARTIFACT_KIND_LABEL } from '@/lib/needs'
import { useNow } from '@/lib/now'
import { useScreen, useScreenNote } from '@/lib/screen'
import { peekOf } from '@/lib/peek'
import { pick } from '@/lib/pick-control'
import { queryClient } from '@/lib/queries'
import {
  changedItems,
  datedItems,
  endeavoursOf,
  firstKey,
  idOfKey,
  keyOfPath,
  shelves,
  subjectShown,
} from '@/lib/reading-list'
import { stepIndex } from '@/lib/shortcuts'
import { useEndeavours } from '@/queries/pulse'

export const Route = createFileRoute('/_reading')({
  /** `kind` shows one kind, `project` one project and `all` the pages the default view leaves out: `/reading?kind=report` is a linkable view. */
  validateSearch: readingFilters.validateSearch,
  search: { middlewares: readingFilters.middlewares },
  component: Reading,
})

const refreshMarks = () =>
  Promise.all(
    ['artifact-list', 'artifact-collections'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
  )

/** Reading: what changed since the owner looked, the endeavours, the shelves and everything by date, beside the open document. */
function Reading() {
  const navigate = useNavigate()
  const { pathname, search } = useRouterState({ select: (state) => state.location })
  const chosen = keyOfPath(pathname)
  // a phone's open item has the whole page: the list's filters have nothing to filter there
  const barHidden = useSizeClass() === 'compact' && chosen !== null
  const resetFilters = readingFilters.useReset()
  const data = useReadingData()
  // an answer this bundle cannot read shows the skeleton while the new bundle is fetched, never "unreachable"
  const listScreen = useScreen(data.list)
  const collectionScreen = useScreen(data.collections)
  const failed = listScreen === 'failed' ? data.list : collectionScreen === 'failed' ? data.collections : null
  const note = useScreenNote(failed ? 'failed' : listScreen, (failed ?? data.list).error)
  const endeavours = useEndeavours(true)
  const now = useNow(30_000)
  const [rawKind] = useControl(readingFilters.field.kind)
  const kind = rawKind === '' ? undefined : rawKind
  const [rawProject] = useControl(readingFilters.field.project)
  const project = rawProject === '' ? undefined : rawProject
  const [all] = useControl(readingFilters.field.all)
  const filters = useMemo(() => ({ ...(kind ? { kind } : {}), ...(project ? { project } : {}) }), [kind, project])
  const listed = useMemo(() => listedRows(data.rows, all), [data.rows, all])
  const current = useMemo(
    () => changedItems(data.rows, data.entries, data.hidden, filters, now),
    [data.rows, data.entries, data.hidden, filters, now],
  )

  // an item opened in this visit stays in Changed, marked Read, so the list does not move under the reader
  const [opened, setOpened] = useState<ReadonlyMap<string, ChangedRow>>(new Map())
  // "Mark read" hides the change it was pressed on, by its time: a later change lists the item again
  const [dismissed, setDismissed] = useState<ReadonlyMap<string, number>>(new Map())
  const found = chosen === null ? undefined : current.find((item) => item.subject.key === chosen)
  if (found && !opened.has(found.subject.key))
    setOpened(new Map(opened).set(found.subject.key, { ...found, read: true }))
  const changed = useMemo(() => {
    const unread = current.map((item): ChangedRow => ({ ...item, read: false }))
    const here = new Set(unread.map((row) => row.subject.key))
    const kept = [...opened.values()].filter((row) => !here.has(row.subject.key) && subjectShown(row.subject, filters))
    return [...unread, ...kept]
      .filter((row) => row.at > (dismissed.get(row.subject.key) ?? Number.NEGATIVE_INFINITY))
      .sort((a, b) => b.at - a.at)
  }, [current, opened, dismissed, filters])

  const pinned = useMemo(() => shelves(data.entries, filters), [data.entries, filters])
  const dated = useMemo(() => datedItems(listed, data.entries, data.hidden, filters), [listed, data, filters])
  const running = useMemo(
    () => (endeavours.data ? endeavoursOf(endeavours.data.endeavours, project) : undefined),
    [endeavours.data, project],
  )
  // the open item's row is in view, wherever the address came from (a click, a key, a link)
  useEffect(() => {
    if (chosen !== null && !data.loading)
      document.querySelector('[data-reading-list] [aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [chosen, data.loading])
  const first = data.loading ? undefined : firstKey(changed, running ?? [], pinned, dated)

  const [failure, setFailure] = useState<string | null>(null)
  const write = (action: Promise<unknown>) => {
    setFailure(null)
    void action.then(refreshMarks).catch((error: unknown) => {
      setFailure(error instanceof Error ? error.message : 'The factory did not take it. Try again.')
    })
  }
  const onMarkRead = (key: string) => {
    const { kind: what, id } = idOfKey(key)
    const at = changed.find((row) => row.subject.key === key)?.at ?? now
    setDismissed((was) => new Map(was).set(key, at))
    write(
      (what === 'artifact' ? markArtifactRead(id) : markCollectionRead(id)).catch((error: unknown) => {
        setDismissed((was) => new Map([...was].filter(([k]) => k !== key)))
        throw error
      }),
    )
  }

  const open = (key: string) => {
    const { kind: what, id } = idOfKey(key)
    const replace = chosen !== null
    if (what === 'artifact') void navigate({ to: '/artifacts/$id', params: { id }, replace })
    else void navigate({ to: '/artifacts/collections/$id', params: { id }, replace })
  }
  // the rows as drawn, top to bottom and each once: what a section holds back behind "Show more" is not stepped to
  const drawn = () => {
    const links = document.querySelectorAll<HTMLAnchorElement>('[data-reading-list] a[href]')
    return [...new Set([...links].flatMap((link) => keyOfPath(link.pathname) ?? []))]
  }
  const step = (by: 1 | -1) => {
    // a dialog over the page (the shortcuts, the palette) has the keys: nothing moves, or is marked read, behind it
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
    const order = drawn()
    const next = order[stepIndex(order.indexOf(chosen ?? first ?? ''), order.length, by)]
    if (!next || next === chosen) return
    open(next)
  }
  useHotkeys(
    [
      { hotkey: 'J', callback: () => step(1) },
      { hotkey: 'K', callback: () => step(-1) },
    ],
    // the shell binds the same keys for lists that mark their rows; this list opens what it steps to
    { enabled: peekOf(search) === null, conflictBehavior: 'allow' },
  )

  const kinds = kindCounts(listed, project)
  const projects = projectCounts(listed, kind)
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
    <Page fill>
      {barHidden ? null : <PageBar title="Reading" controls={controls} />}
      <SplitPage
        selected={chosen !== null}
        onBack={() => void navigate({ to: '/reading' })}
        backLabel="Reading"
        scroll="panes"
        resize={{ id: 'reading', initial: 360, min: 280, max: 560 }}
        list={() => (
          <ScrollArea aria-label="Artifacts and collections" className="max-h-full">
            <div
              data-reading-list=""
              // the row of the open document: a shipped row is a link, which the router marks current; RowList has no active row of its own (upstream:issue_4864)
              className="flex flex-col gap-3 p-3 [&_li:has([aria-current=page])]:rounded-ctrl [&_li:has([aria-current=page])]:bg-accent [&_li:has([aria-current=page])]:ring-4 [&_li:has([aria-current=page])]:ring-accent [&_li_a[aria-current=page]]:bg-transparent"
            >
              {note ? <Status tone="warn">{note}</Status> : null}
              {failure ? (
                <Status tone="bad" role="alert">
                  {failure}
                </Status>
              ) : null}
              <ReadingList
                now={now}
                loading={data.loading}
                changed={changed}
                endeavours={running}
                endeavoursFailed={endeavours.isError}
                shelves={pinned}
                dated={dated}
                left={all ? 0 : data.hidden.size}
                onMarkRead={onMarkRead}
                onPin={(id, on) => write(pinCollection(id, on))}
                onClearFilters={kind || project ? resetFilters : undefined}
                filtersWords={[
                  kind ? `kind ${ARTIFACT_KIND_LABEL[kind] ?? kind}` : null,
                  project ? `project ${project}` : null,
                ]
                  .filter(Boolean)
                  .join(', ')}
              />
            </div>
          </ScrollArea>
        )}
        detail={() =>
          chosen === null ? (
            <Preview
              // the item it holds is the filtered list's: a new filter starts over from that list's first
              key={`${kind ?? ''}|${project ?? ''}`}
              first={first}
              data={data}
              endeavours={running ?? []}
              now={now}
              filtered={Boolean(kind || project)}
            />
          ) : (
            <Outlet />
          )
        }
      />
    </Page>
  )
}
