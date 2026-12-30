import { createFileRoute, Outlet, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { filters, filter } from 'basalt-ui/controls'
import { SplitPage, useSizeClass } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Status } from 'basalt-ui/ui/status'
import { useEffect, useMemo, useState } from 'react'
import { Answer, Page, PageHead } from '@/components/page'
import { DOCUMENTS } from '@/lib/path'
import { readingAnswer } from '@/lib/answers'
import { useReadingData } from '@/components/reading/data'
import { ReadingBack } from '@/lib/reading-back'
import { ReadingTable } from '@/components/reading/table'
import { viewTabs } from '@/components/views'
import { markArtifactRead, markCollectionRead, pinCollection } from '@/lib/api'
import { ARTIFACT_KINDS, kindCounts, projectCounts, projectsOfRows } from '@/lib/artifacts'
import { readingFilters } from '@/lib/filters'
import { ARTIFACT_KIND_LABEL, refreshOwnerReads } from '@/lib/needs'
import { useScreen, useScreenNote } from '@/lib/screen'
import { peekOf } from '@/lib/peek'
import { pick } from '@/lib/pick-control'
import { queryClient } from '@/queries/client'
import { idOfKey, keyOfPath, readingListed, readingRows, rowsOfTab, searched } from '@/lib/reading-list'
import { stepIndex } from '@/lib/shortcuts'

export const Route = createFileRoute('/_reading')({
  /** `kind` shows one kind, `project` one project, `who` whose (For you or Agent output) and `all` the pages the default view leaves out: `/documents/reading?kind=report` is a linkable view. */
  validateSearch: readingFilters.validateSearch,
  search: { middlewares: readingFilters.middlewares },
  component: Reading,
})

const refreshMarks = () => refreshOwnerReads(queryClient, 'artifact-list', 'artifact-collections')

/** Reading: the table of what is there to read, and beside it, once one is open, the document. */
function Reading() {
  const navigate = useNavigate()
  const router = useRouter()
  const { pathname, search, state } = useRouterState({ select: (s) => s.location })
  const { fromLibrary, fromList } = state
  const chosen = keyOfPath(pathname)
  // a phone's open item has the whole page: the list's filters have nothing to filter there
  // the split's own line is 800 px, the width of the upright tablet: in a compact window a narrower column keeps the document alone
  const compact = useSizeClass() === 'compact'
  const barHidden = compact && chosen !== null
  const data = useReadingData()
  // an answer this bundle cannot read shows the skeleton while the new bundle is fetched, never "unreachable"
  const listScreen = useScreen(data.list)
  const collectionScreen = useScreen(data.collections)
  const failed = listScreen === 'failed' ? data.list : collectionScreen === 'failed' ? data.collections : null
  const note = useScreenNote(failed ? 'failed' : listScreen, (failed ?? data.list).error)
  const now = useNow(30_000)
  const [rawKind] = useControl(readingFilters.field.kind)
  const kind = rawKind === '' ? undefined : rawKind
  const [rawProject] = useControl(readingFilters.field.project)
  const project = rawProject === '' ? undefined : rawProject
  const [all] = useControl(readingFilters.field.all)
  const [tab] = useControl(readingFilters.field.who)
  const [q] = useControl(readingFilters.field.q)
  const narrowed = useMemo(() => ({ ...(kind ? { kind } : {}), ...(project ? { project } : {}) }), [kind, project])
  const listed = useMemo(() => readingListed(data.rows, data.hidden, all), [data.rows, data.hidden, all])
  const everything = useMemo(
    () => searched(readingRows(listed, data.entries, data.hidden, narrowed), q),
    [listed, data.entries, data.hidden, narrowed, q],
  )
  const shown = useMemo(() => rowsOfTab(everything, tab), [everything, tab])
  const forYou = everything.filter((row) => row.forOwner).length
  // the open item's name is the end of the path
  // looked up in all that was read: what the filters or a collection keep off the list still opens
  const chosenTitle =
    chosen === null
      ? null
      : (data.rows.find((row) => `a:${row.artifact.id}` === chosen)?.artifact.title ??
        data.entries.find((entry) => `c:${entry.collection.id}` === chosen)?.collection.title ??
        'Document')

  // the open item's row is in view, wherever the address came from (a click, a key, a link)
  useEffect(() => {
    if (chosen !== null && !data.loading)
      document.querySelector('[data-reading-list] [aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [chosen, data.loading])

  const [failure, setFailure] = useState<string | null>(null)
  const write = (action: Promise<unknown>) => {
    setFailure(null)
    void action.then(refreshMarks).catch((error: unknown) => {
      setFailure(error instanceof Error ? error.message : 'The factory did not take it. Try again.')
    })
  }
  const onMarkRead = (key: string) => {
    const { kind: what, id } = idOfKey(key)
    write(what === 'artifact' ? markArtifactRead(id) : markCollectionRead(id))
  }

  const open = (key: string) => {
    const { kind: what, id } = idOfKey(key)
    const replace = chosen !== null
    // where he came from travels with each step, so Back still leads there
    const from = chosen === null ? { fromList: true } : { fromList, fromLibrary }
    if (what === 'artifact') void navigate({ to: '/artifacts/$id', params: { id }, replace, state: from })
    else void navigate({ to: '/artifacts/collections/$id', params: { id }, replace, state: from })
  }
  // the rows as drawn, top to bottom and each once
  const drawn = () => {
    const links = document.querySelectorAll<HTMLAnchorElement>('[data-reading-list] a[href]')
    return [...new Set([...links].flatMap((link) => keyOfPath(link.pathname) ?? []))]
  }
  const step = (by: 1 | -1) => {
    // a dialog over the page (the shortcuts, the palette) has the keys: nothing moves, or is marked read, behind it
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
    const order = drawn()
    const next = order[stepIndex(order.indexOf(chosen ?? ''), order.length, by)]
    if (!next || next === chosen) return
    open(next)
  }
  // beside an open document the keys open what they step to; on the table alone they move its row and Enter opens it
  const stepKeys = { enabled: chosen !== null && peekOf(search) === null, conflictBehavior: 'allow' } as const
  useHotkey('J', () => step(1), stepKeys)
  useHotkey('K', () => step(-1), stepKeys)

  const kinds = kindCounts(listed, project)
  const projects = projectCounts(listed, kind)
  const controls = filters([
    filter(readingFilters.field.who, 'Written for', {
      // two choices are buttons, which draw no facet: the count stands in the words
      options: [
        { value: 'for-you' as const, label: `For you ${forYou}` },
        { value: 'agent' as const, label: `Agent output ${everything.length - forYou}` },
      ],
    }),
    filter(readingFilters.field.kind, 'Kind', {
      options: [
        { value: '', label: 'All' },
        ...ARTIFACT_KINDS.map((k) => ({ value: k, label: ARTIFACT_KIND_LABEL[k] ?? k })),
      ],
      facets: ARTIFACT_KINDS.map((k) => ({ value: k, count: kinds[k] })),
    }),
    filter(readingFilters.field.project, 'Project', {
      as: pick,
      options: [
        { value: '', label: 'All' },
        ...projectsOfRows(listed, project).map((name) => ({ value: name, label: name })),
      ],
      facets: projectsOfRows(listed, project).map((name) => ({ value: name, count: projects[name] ?? 0 })),
    }),
    filter(readingFilters.field.all, 'Show all', { as: 'switch' }),
  ])

  const filtered = Boolean(kind || project || q)
  const resetAll = () => {
    // the tab and Show all are the reader's view, not a filter: the reset leaves them
    readingFilters.field.q.clear()
    readingFilters.field.kind.clear()
    readingFilters.field.project.clear()
  }
  const table = (
    <div data-reading-list="" className="flex flex-col gap-3">
      {note ? <Status tone="warn">{note}</Status> : null}
      {data.older === 'failed' ? (
        <Status tone="warn">The older entries did not load, so this list is short. Reload the page.</Status>
      ) : null}
      {failure ? (
        <Status tone="bad" role="alert">
          {failure}
        </Status>
      ) : null}
      <ReadingTable
        tab={tab}
        rows={shown}
        now={now}
        phase={
          failed && !data.rows.length
            ? {
                tag: 'error',
                message: note ?? '',
                retry: () => void Promise.all([data.list.refetch(), data.collections.refetch()]),
              }
            : data.loading
              ? 'loading'
              : 'ready'
        }
        chosen={chosen}
        onOpen={open}
        onMarkRead={onMarkRead}
        onPin={(id, on) => write(pinCollection(id, on))}
        empty={{
          cause: filtered
            ? 'Nothing here passes the filters.'
            : tab === 'for-you'
              ? 'Nothing is addressed to you. A Report a lead hands over for you shows here.'
              : 'No agent has filed an artifact yet.',
          ...(filtered ? { reset: resetAll } : {}),
        }}
      />
    </div>
  )

  // from the Library, Back returns to the same row; else to where the document belongs
  const back = () => {
    if (fromLibrary) router.history.back()
    else void navigate({ to: fromList ? '/documents/reading' : '/documents' })
  }
  // an open document is a page of its own: no list beside it, and no tool row of the list above it
  if (chosen?.startsWith('a:')) {
    return (
      <Page fill>
        <PageHead title={chosenTitle ?? 'Documents'} {...(chosenTitle === null ? {} : { parent: DOCUMENTS })} />
        <ReadingBack value={back}>
          <div className="flex min-h-0 w-full flex-1 flex-col">
            <Outlet />
          </div>
        </ReadingBack>
      </Page>
    )
  }

  return (
    <Page fill={chosen !== null}>
      {barHidden ? (
        // no filters or tabs over a phone's open item, but its path and the way up stay
        <PageHead title={chosenTitle ?? 'Documents'} parent={DOCUMENTS} />
      ) : (
        <PageHead
          title={chosenTitle ?? 'Documents'}
          {...(chosenTitle === null ? {} : { parent: DOCUMENTS })}
          tools={{
            controls,
            tabs: viewTabs('/documents/reading'),
            search: { state: readingFilters.field.q, label: 'Search titles' },
          }}
        >
          {/* beside the list an open document has the page's height, and its title is the answer */}
          {chosen === null ? (
            <Answer
              loading={data.loading && !failed && !note}
              sentence={data.rows.length === 0 && failed ? 'Documents' : readingAnswer(forYou)}
              kept={!failed && !data.loading}
            />
          ) : null}
        </PageHead>
      )}
      {chosen === null ? (
        table
      ) : (
        <div className={compact ? '@container mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col' : 'contents'}>
          <SplitPage
            selected
            onBack={back}
            backLabel="Documents"
            scroll="panes"
            resize={{ id: 'reading', initial: 360, min: 280, max: 560 }}
            list={() => (
              <ScrollArea aria-label="Artifacts and collections" className="max-h-full">
                <div className="p-3">{table}</div>
              </ScrollArea>
            )}
            detail={() => (
              <div className="flex h-full min-h-0 flex-col">
                <div className="min-h-0 flex-1">
                  <Outlet />
                </div>
              </div>
            )}
          />
        </div>
      )}
    </Page>
  )
}
