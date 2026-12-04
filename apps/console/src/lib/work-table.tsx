import { ISSUE_ORIGINS } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import { defineControls, field, navTarget } from 'basalt-ui/router'
import { col, tableCodec, type TableState } from 'basalt-ui/table'
import type { LinkHref } from 'basalt-ui'
import { KIND_ICON } from '@/components/kit/kind-badge'
import { SeatBadge, seatCode } from '@/components/kit/seat-badge'
import { LINK } from '@/components/project/parts'
import { ageWords } from '@/lib/age'
import { originWord } from '@/lib/flow'
import { LANGUAGE } from '@/lib/language.gen'
import { REASON_KEYS, REASON_WORDS, STATE_WORDS, type WorkRow, WORK_STATES, type WorkState } from '@/lib/work'
import { shortFilterParams } from '@/lib/work-url'

/** A duration without "ago": "3 h", "2 d". */
export const spanWords = (ms: number): string => ageWords(ms).replace(/ ago$/, '')

export const STATE_TONE = {
  running: 'accent',
  waiting: 'warn',
  ready: 'neutral',
  held: 'neutral',
  closed: 'neutral',
} as const

const ORIGIN_LABELS = Object.fromEntries(ISSUE_ORIGINS.map((origin) => [origin, originWord(origin)])) as Record<
  (typeof ISSUE_ORIGINS)[number],
  string
>

const c = col<WorkRow>()

/** The list's columns. `reasons` are the choices its filter offers: every kind for the URL, the ones in view on screen. */
export const workColumns = (reasons: readonly string[]) => [
  c.title('title', {
    header: 'Issue',
    type: (row) => row.kind,
    icons: KIND_ICON,
    ref: (row) => `#${row.number}`,
    // annotated: the route tree holds /work, which holds these columns, so an inferred href type would be circular
    href: (row: WorkRow): LinkHref => navTarget(linkOptions({ to: '/issues/$id', params: { id: String(row.number) } })),
    filter: 'text',
    width: 'content',
    priority: 1,
  }),
  c.status('state', {
    header: 'State',
    options: WORK_STATES,
    labels: STATE_WORDS,
    tone: (state: WorkState) => STATE_TONE[state],
    sub: (row) => (row.state === 'closed' ? row.detail : null),
    filter: 'multi',
    priority: 1,
  }),
  c.status('reason', {
    header: 'Reason',
    info: `Why the Issue stands there. Decision: ${LANGUAGE.decision.split('.')[0]}. Errand: ${LANGUAGE.errand.split('.')[0]}.`,
    options: reasons,
    labels: REASON_WORDS,
    sub: (row) => (row.state === 'closed' ? null : row.detail),
    filter: 'multi',
    priority: 2,
  }),
  c.meter('age', {
    header: 'In state',
    max: (row) => row.oldest,
    format: spanWords,
    priority: 2,
    card: 'value',
  }),
  c.cell('project', {
    header: 'Project',
    value: (row) => row.project,
    text: (project) => project,
    render: (project) => (
      <Link to="/projects/$name" params={{ name: project }} className={LINK}>
        {project}
      </Link>
    ),
    filter: 'multi',
    priority: 2,
  }),
  c.status('origin', {
    header: 'Origin',
    options: ISSUE_ORIGINS,
    labels: ORIGIN_LABELS,
    filter: 'multi',
    priority: 3,
  }),
  c.cell('seat', {
    header: 'Seat',
    info: `${LANGUAGE.seat.split('.')[0]}. Dashed: the lead has not started on it.`,
    value: (row) => (row.seat ? seatCode(row.seat) : null),
    text: (code) => code,
    render: (_code, row) => <SeatBadge seat={row.seat} />,
    priority: 3,
  }),
]

const columns = workColumns(REASON_KEYS)

const codec = tableCodec(c.codec(columns, { defaults: { sort: [{ id: 'age', desc: true }] } }))

export type WorkTableState = typeof codec extends { fallback: infer S } ? S : TableState

/** The Work screen's address: the list's filters, search and sort, which presentation is shown and the saved view. */
export const workControls = defineControls({
  id: 'work',
  scope: 'page',
  fields: {
    table: field.composite(shortFilterParams(codec)),
    as: field.enum(['list', 'board', 'chain'], 'list').labels({ list: 'List', board: 'Board', chain: 'Chain' }),
    view: field.string(''),
  },
})

/** The values the table is filtered to by one column; empty: not filtered. */
export const filterValues = (state: WorkTableState, id: string): readonly string[] =>
  state.request.filters.find((filter) => filter.id === id)?.values ?? []
