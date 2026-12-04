import { createFileRoute } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { ViewTabs } from 'basalt-ui/controls'
import { shotState } from 'basalt-ui/data'
import { Page, PageBar } from 'basalt-ui/page'
import { DataTable, useDataTable, useTableViews } from 'basalt-ui/table'
import { useMemo } from 'react'
import { usePeekedIssue } from '@/components/peek/use-peeked'
import { seatCode } from '@/components/kit/seat-badge'
import { WorkBoard } from '@/components/work/board'
import { WorkChain } from '@/components/chain/view'
import { WorkSummary } from '@/components/work/summary'
import type { ChainFilters } from '@/lib/chain'
import { useNow } from '@/lib/now'
import { openPeek } from '@/lib/peek'
import { chainQuery, flowQuery, queryClient, useChain, useFlow } from '@/lib/queries'
import { useScreen, useScreenNote } from '@/lib/screen'
import { purposeOfLabel } from '@/lib/screens'
import { REASON_KEYS, type WorkRow, workRows } from '@/lib/work'
import { filterValues, workColumns, workControls } from '@/lib/work-table'

export const Route = createFileRoute('/work')({
  /** `/work?state=ready&reason=tests` is a filtered view anyone can link; `as` picks list, board or chain. */
  validateSearch: workControls.validateSearch,
  search: { middlewares: workControls.middlewares },
  loader: () => {
    // warm the cache ahead of the paint; a failure shows in the component's own query
    void queryClient.query(flowQuery).catch(() => {})
    void queryClient.query(chainQuery).catch(() => {})
    void import('@/components/chain/graph')
  },
  component: Work,
})

/** What the seat codes of these rows (the board's cards, the chain's nodes) stand for. */
function SeatLegend({ rows }: { rows: readonly Pick<WorkRow, 'seat'>[] }) {
  const seats = new Map(
    rows.flatMap((row) => (row.seat ? [[seatCode(row.seat), `${row.seat.tier} ${row.seat.effort}`] as const] : [])),
  )
  if (seats.size === 0) return null
  return (
    <p className="text-sm text-muted-foreground">
      Seats: {[...seats].map(([code, words]) => `${code} ${words}`).join(', ')}
    </p>
  )
}

/** Every Issue in one place: one table over them, drawn as a list, as a board by state or as a chain of who waits on whom. */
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
  const [shown] = useControl(workControls.field.as)
  const [state] = useControl(workControls.field.table)
  const [applied, setApplied] = useControl(workControls.field.view)
  // what closed in the last day joins the rows only when the state filter asks for it
  const closed = filterValues(state, 'state').includes('closed')
  const rows = useMemo(() => (flow.data ? workRows(flow.data, now, closed) : []), [flow.data, now, closed])
  // the reasons the filter offers: those of the rows in view, and what is picked
  const picked = filterValues(state, 'reason').join(',')
  const reasons = useMemo(() => {
    const held = new Set([...rows.flatMap((row) => (row.reason ? [row.reason] : [])), ...picked.split(',')])
    return REASON_KEYS.filter((key) => held.has(key))
  }, [rows, picked])
  const columns = useMemo(() => workColumns(reasons), [reasons])
  // the summary and the chain speak of every open Issue, whatever the list is filtered to
  const open = useMemo(() => (flow.data ? workRows(flow.data, now, false) : undefined), [flow.data, now])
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
    empty: { cause: 'No Issue is open. One shows here when it is filed.' },
    onRowActivate: (row) => openPeek({ kind: 'issue', id: String(row.number) }),
    ...(peeked ? { activeRowId: `issue_${peeked}` } : {}),
  })
  const views = useTableViews(t, {
    view: {
      id: applied === '' ? undefined : applied,
      set: (id) => (id === undefined ? workControls.field.view.clear() : setApplied(id)),
    },
  })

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
    <Page area="work">
      <PageBar
        title="Work"
        tabs={views.tabs}
        search={views.search}
        controls={views.controls}
        settings={views.settings}
      />
      <p data-testid="page-purpose" className="text-sm text-foreground/75">
        {purposeOfLabel('Work')}
      </p>
      {screen === 'loading' && note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      <WorkSummary
        rows={open}
        picked={filterValues(state, 'state')}
        figures={shown !== 'board'}
        failed={screen === 'failed'}
      />
      <div className="flex flex-wrap items-center gap-3">
        <ViewTabs state={workControls.field.as} label="Shown as" />
        {views.chips}
        {/* the chain draws blockers outside the filter, so its legend covers every open Issue */}
        {shown === 'list' ? null : (
          // a board card shows no planned seat; the chain writes a code on every node, closed blockers included
          <SeatLegend
            rows={shown === 'board' ? matched.filter((row) => !row.seat?.planned) : (chain.data?.nodes ?? [])}
          />
        )}
      </div>
      {shown === 'chain' ? (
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
      ) : shown === 'board' && flow.data ? (
        <WorkBoard rows={matched} filtered={filtered} />
      ) : (
        <DataTable table={t} />
      )}
      {views.panel}
    </Page>
  )
}
