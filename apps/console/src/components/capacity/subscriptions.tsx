import type { AccountRow, AccountsView } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { Facts, Section } from 'basalt-ui/page'
import { filterSlot, spec } from 'basalt-ui/controls'
import { TONE_TEXT } from '@/components/kit/tone'
import { limitsOf, machineNotes, modeLabel, quotaAtReset } from '@/lib/accounts'
import { fullRange, loginWarning, routingWords, weekTone } from '@/lib/capacity'
import { factoryFilters } from '@/lib/filters'
import { LANGUAGE } from '@/lib/language.gen'
import { type LoginEnd, loginEnds } from '@/lib/login-ends'
import { useKpis } from '@/queries/figures'
import { resetWords } from '@/lib/strip'
import { RowSteer } from './steer'

interface Row {
  id: string
  note: string
  week: number | null
  login: string
  full: string
  reset: string
  routing: string
  account: AccountRow
}

const c = col<Row>()

const columns = [
  c.entity('id', { header: 'Account', sub: (row) => row.note, priority: 1 }),
  c.meter('week', { header: 'Week used', max: 100, format: (v) => `${v} %`, tone: weekTone, priority: 2 }),
  c.text('login', { header: 'Login ends', priority: 2 }),
  c.text('full', { header: 'Likely full', priority: 2 }),
  c.text('reset', { header: 'Reset', priority: 3 }),
  c.text('routing', { header: 'Routing', priority: 3 }),
  c.cell('steer', {
    header: 'Steer',
    priority: 1,
    width: 28,
    value: (row) => row.id,
    text: () => 'Fill first, Pause',
    render: (_value, row) => <RowSteer account={row.account} />,
  }),
]

/** One account as its row reads it: the mode in force and a failing login under its name. */
function rowOf(view: AccountsView, account: AccountRow, lane: string, now: Date, ends: Map<string, LoginEnd>): Row {
  const weekly = limitsOf(account).find((l) => l.key === 'weekly_all')
  const full = fullRange(account, now)
  const routing = routingWords(account, lane)
  const login = loginWarning(view, account.id, now)
  const end = ends.get(account.id)
  const mode = account.mode.kind === 'normal' ? null : modeLabel(account.mode)
  const leads = account.leads.length === 0 ? null : `${account.leads.length} running`
  return {
    id: account.id,
    note: [account.plan, mode, leads, login].filter((part) => part !== null).join(' · '),
    week: weekly?.percent ?? null,
    login: end === undefined ? '–' : end.days === null ? end.text : `${end.text}, ${end.status}`,
    full: full.sub === null ? full.text : `${full.text}, ${full.sub}`,
    reset: weekly?.resetsAt ? resetWords(weekly.resetsAt, now, 'short') : '–',
    // an open lane says its place; a closed one says why, which the owner has to act on
    routing:
      account.lanes[lane]?.open === false && routing.sub !== '' ? `${routing.text}, ${routing.sub}` : routing.text,
    account,
  }
}

/** Quota used at reset over the last 7 days, the figure read beside queue wait; nothing is weighted here. */
function useQuotaFact(): string {
  const kpis = useKpis(7)
  if (!kpis.data) return '–'
  const found = quotaAtReset(kpis.data.kpis)
  if (found === null) return '–'
  if ('unread' in found) return found.unread
  return `${Math.round(found.share * 100)} % over ${found.resets} ${found.resets === 1 ? 'reset' : 'resets'}`
}

/**
 * One row per account in service, in the order the lane gives them: week used, when it is likely full, its reset, where
 * the lane sends it, and Fill first and Pause on the row. A row opens the account's detail beside the page.
 */
export function Subscriptions({ query, lane, now }: { query: UseQueryResult<AccountsView>; lane: string; now: Date }) {
  const view = query.data
  const [open, setOpen] = factoryFilters.field.account.useValue()
  const inService = view?.accounts.filter((a) => a.enabled) ?? []
  const off = view?.accounts.filter((a) => !a.enabled) ?? []
  const ends = new Map((view ? loginEnds(view, now) : []).map((end) => [end.id, end]))
  const rows = view
    ? inService
        .toSorted((a, b) => (a.lanes[lane]?.position ?? 99) - (b.lanes[lane]?.position ?? 99))
        .map((account) => rowOf(view, account, lane, now, ends))
    : undefined
  const table = useDataTable({
    id: 'accounts',
    label: 'Accounts',
    columns,
    ...(rows ? { data: rows } : {}),
    getRowId: (row) => row.id,
    mode: { kind: 'client' },
    phase: query,
    bodyRows: 3,
    phone: 'fields',
    empty: { cause: 'No account is in service. Add one with claude-account add, then verify it.' },
    onRowActivate: (row) => setOpen(row.id),
    ...(open === '' ? {} : { activeRowId: open }),
  })
  const quota = useQuotaFact()
  const controls = view
    ? filterSlot([
        spec(factoryFilters.field.lane, 'Lane', { options: view.lanes.map((name) => ({ value: name, label: name })) }),
      ])
    : undefined
  const notes = view ? machineNotes(view) : []
  return (
    <Section
      title="Accounts"
      info={[
        LANGUAGE.subscription,
        `Quota used at reset: ${LANGUAGE['quota used at reset']}`,
        ...(off.length === 0
          ? []
          : ['Switch an account that is not in service on with claude-account verify --enable.']),
      ]}
      {...(controls ? { controls } : {})}
    >
      <div className="grid min-w-0 gap-3">
        {notes.length === 0 ? null : (
          <ul aria-label="Machines" className="grid gap-1 text-sm">
            {notes.map((note) => (
              <li key={note.key} className={TONE_TEXT[note.tone]}>
                {note.words}
              </li>
            ))}
          </ul>
        )}
        <DataTable table={table} />
        {quota === '–' ? null : <Facts rows={[{ label: 'Quota used at reset, last 7 days', value: quota }]} />}
        {off.length === 0 ? null : (
          <p className="text-sm text-muted-foreground">Not in service: {off.map((account) => account.id).join(', ')}</p>
        )}
      </div>
    </Section>
  )
}
