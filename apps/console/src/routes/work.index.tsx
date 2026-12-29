import { createFileRoute, redirect } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { ViewTabs } from 'basalt-ui/controls'
import { shotState } from 'basalt-ui/data'
import { DataTable, useDataTable, useTableViews } from 'basalt-ui/table'
import { useMemo } from 'react'
import { Answer, Page, PageHead } from '@/components/page'
import { workAnswer } from '@/lib/answers'
import { usePeekedIssue } from '@/components/peek/use-peeked'
import { WorkChain } from '@/components/chain/view'
import { viewTabs } from '@/components/views'
import { WorkSummary } from '@/components/work/summary'
import type { ChainFilters } from '@/lib/chain'
import { openPeek } from '@/lib/peek'
import { chainQuery, flowQuery, useChain, useFlow } from '@/queries/work'
import { queryClient } from '@/queries/client'
import { useScreen, useScreenNote } from '@/lib/screen'
import { inTab, stateCounts, WHY_KEYS, workRows, workTabSearch } from '@/lib/work'
import { filterValues, workColumns, workControls } from '@/lib/work-table'
import { useWhy } from '@/queries/now'

export const Route = createFileRoute('/work/')({
  /** `/work?state=ready&reason=tests` is a filtered view anyone can link; `as` picks the list. */
  validateSearch: workControls.validateSearch,
  search: { middlewares: workControls.middlewares },
  // the retired `as=list`, `as=board` and `state=held` or `state=closed` forms lead to the list that holds them
  beforeLoad: ({ search }) => {
    const target = workTabSearch(search)
    if (target) throw redirect({ to: '/work', search: target as never, replace: true })
  },
  loader: () => {
    // warm the cache ahead of the paint; a failure shows in the component's own query
    void queryClient.query(flowQuery).catch(() => {})
    void queryClient.query(chainQuery).catch(() => {})
    void import('@/components/chain/graph')
  },
  component: Work,
})

const EMPTY = {
  moving: 'Nothing is moving. An Issue shows here when it is filed.',
  held: 'Every queued Issue can start.',
  done: 'No Issue has closed in the last day.',
  chain: 'No Issue is open.',
} as const

const HERE = viewTabs('/work')

/** Every Issue in one place, the List of Work: the count of each state, then one list (Moving, Held, Done) or the chain of who waits on whom. */
function Work() {
  // `basalt-ui shot` forces the loading, empty and error states through this
  const flow = shotState(useFlow())
  const chain = useChain()
  // a bundle older than the server holds the skeleton and asks for the new one, as on every screen
  const screen = useScreen(flow)
  const note = useScreenNote(screen, flow.error)
  const chainScreen = useScreen(chain)
  const chainNote = useScreenNote(chainScreen, chain.error)
  const now = useNow(30_000)
  const [tab] = useControl(workControls.field.as)
  const [state] = useControl(workControls.field.table)
  // what closed in the last day is the Done tab's, and the other tabs list what is open
  const rows = useMemo(
    () => (flow.data ? workRows(flow.data, now, tab === 'done').filter((row) => inTab(row, tab)) : []),
    [flow.data, now, tab],
  )
  // the reasons the filter offers: those of the rows in view, and what is picked
  const picked = filterValues(state, 'reason').join(',')
  const reasons = useMemo(() => {
    const held = new Set([...rows.flatMap((row) => (row.reason ? [row.reason] : [])), ...picked.split(',')])
    return WHY_KEYS.filter((key) => held.has(key))
  }, [rows, picked])
  const columns = useMemo(() => workColumns(reasons), [reasons])
  // the counts and the chain speak of every open Issue, whatever the list is filtered to
  const open = useMemo(() => (flow.data ? workRows(flow.data, now, false) : undefined), [flow.data, now])
  const all = useMemo(() => (flow.data ? stateCounts(workRows(flow.data, now, true)) : undefined), [flow.data, now])
  const said = all ? workAnswer(all) : null
  const why = useWhy()
  const states = useMemo(() => new Map((open ?? []).map((row) => [row.id, row.state])), [open])
  const peeked = usePeekedIssue()
  const t = useDataTable({
    id: 'work',
    label: 'Issues',
    columns,
    data: flow.data ? rows : undefined,
    // no answer yet and a failed read: say what to do (DESIGN.md "Copy"), not the request that failed
    phase:
      screen === 'failed'
        ? { tag: 'error' as const, message: note ?? '', retry: () => void flow.refetch() }
        : screen === 'loading'
          ? 'loading'
          : flow,
    getRowId: (row) => row.id,
    mode: { kind: 'client' },
    state: workControls.field.table,
    bodyRows: 12,
    now,
    empty: { cause: EMPTY[tab] },
    onRowActivate: (row) => openPeek({ kind: 'issue', id: String(row.number) }),
    ...(peeked ? { activeRowId: `issue_${peeked}` } : {}),
  })
  // the applied view stays on the device: the address holds the filters only, so the default view writes nothing to it
  const views = useTableViews(t)

  const matched = t.table.matched
  const filtered = state.request.filters.length > 0 || state.request.q !== ''
  const matchedKey = matched.map((row) => row.id).join(',')
  const projects = filterValues(state, 'project').join(',')
  // a plan row has a project and nothing else, so it stays only while no other filter narrows the list
  const rowsToo = state.request.q === '' && state.request.filters.every((filter) => filter.id === 'project')
  const own = useMemo<ChainFilters>(() => {
    if (!filtered) return {}
    const ids = new Set(matchedKey.split(','))
    const of = new Set(projects.split(',').filter(Boolean))
    return {
      own: (node) => (node.kind === 'row' ? rowsToo && node.repo !== null && of.has(node.repo) : ids.has(node.id)),
    }
  }, [filtered, matchedKey, projects, rowsToo])

  return (
    <Page>
      <PageHead
        title="Work"
        tools={{
          tabs: HERE,
          search: views.search,
          controls: views.controls,
          settings: views.settings,
        }}
      >
        <Answer
          loading={!all && screen === 'loading' && !note}
          sentence={said?.sentence ?? 'Work'}
          facts={[note, why, ...(said?.facts ?? [])]}
        />
      </PageHead>
      <div className="flex min-w-0 flex-col gap-6">
        <WorkSummary rows={open} tab={tab} picked={filterValues(state, 'state')} failed={screen === 'failed'} />
        {/* the list's own switch and its saved views stand over the list: the tool row holds the views of Work alone */}
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <ViewTabs state={workControls.field.as} label="Show" />
          {views.tabs?.render()}
        </div>
        {views.chips}
        {tab === 'chain' ? (
          <WorkChain
            // a filter picks the nodes from the list's rows: no graph before they are read
            data={filtered && !flow.data ? undefined : chain.data}
            filters={own}
            states={states}
            failed={
              chainScreen === 'failed' || (filtered && screen === 'failed')
                ? {
                    message: chainNote ?? note ?? '',
                    retry: () => void Promise.all([chain.refetch(), flow.refetch()]),
                  }
                : undefined
            }
          />
        ) : (
          // one line per Issue (DESIGN.md "Work"): a long title ends in an ellipsis
          <div data-shot-cut="one line per Issue; a tap opens the Issue, which says the title whole">
            <DataTable table={t} />
          </div>
        )}
        {views.panel}
      </div>
    </Page>
  )
}
