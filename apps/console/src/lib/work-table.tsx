import { ISSUE_ORIGINS, STATE_LABELS } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import type { LinkHref } from 'basalt-ui'
import { defineControls, field, navTarget } from 'basalt-ui/router'
import { col, tableCodec, type TableState } from 'basalt-ui/table'
import { KIND_ICON } from '@/components/kit/kind-badge'
import { SeatBadge, seatCode } from '@/components/kit/seat-badge'
import { LINK } from '@/components/project/parts'
import { ageWords } from '@/lib/age'
import { originWord } from '@/lib/flow'
import { LANGUAGE } from '@/lib/language.gen'
import { STATE_WORDS, type WorkRow, WHY_KEYS, WHY_WORDS, WORK_STATES, WORK_TABS, type WorkState } from '@/lib/work'
import { shortFilterParams } from '@/lib/work-url'

/** A duration without "ago": "3 h", "2 d". */
const spanWords = (ms: number): string => ageWords(ms).replace(/ ago$/, '')

export const STATE_TONE = {
  running: 'accent',
  proving: 'accent',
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

/** The list's columns, one line per Issue. `reasons` are the choices the why filter offers: every kind for the URL, the ones in view on screen. */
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
    wrap: false,
    priority: 1,
  }),
  c.status('state', {
    header: 'State',
    options: WORK_STATES,
    labels: STATE_WORDS,
    tone: (state: WorkState) => STATE_TONE[state],
    filter: 'multi',
    priority: 1,
  }),
  c.status('reason', {
    header: 'Why',
    info: `Why an open Issue is where it is, or how a closed one ended. Decision: ${LANGUAGE.decision.split('.')[0]}. Errand: ${LANGUAGE.errand.split('.')[0]}.`,
    options: reasons,
    labels: WHY_WORDS,
    dot: false,
    filter: 'multi',
    priority: 2,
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
  c.relativeTime('since', {
    header: 'Age',
    info: 'The time in this state; for a closed Issue, since it closed.',
    priority: 2,
    card: 'value',
  }),
  c.status('origin', {
    header: 'Origin',
    options: ISSUE_ORIGINS,
    labels: ORIGIN_LABELS,
    filter: 'multi',
    priority: 3,
    show: false,
  }),
  c.cell('seat', {
    header: 'Seat',
    info: `${LANGUAGE.seat.split('.')[0]}. Dashed: the lead does not work on it yet.`,
    value: (row) => (row.seat ? seatCode(row.seat) : null),
    text: (code) => code,
    render: (_code, row) => <SeatBadge seat={row.seat} />,
    priority: 3,
    show: false,
  }),
  c.meter('age', {
    header: 'Age bar',
    info: 'The time in this state against the longest of the listed Issues.',
    max: (row) => row.oldest,
    format: spanWords,
    priority: 3,
    show: false,
  }),
]

const columns = workColumns(WHY_KEYS)

/** The longest-standing Issue first. */
const SORT = { id: 'since', desc: false } as const

const codec = tableCodec(c.codec(columns, { defaults: { sort: [SORT] } }))

export type WorkTableState = typeof codec extends { fallback: infer S } ? S : TableState

/** The Work screen's address: the list's filters, search and sort, and which tab is shown. */
export const workControls = defineControls({
  id: 'work',
  scope: 'page',
  fields: {
    table: field.composite(shortFilterParams(codec)),
    as: field
      .enum(WORK_TABS, 'moving')
      .labels({ moving: 'Moving', held: STATE_LABELS.cannotYet, done: 'Done', chain: 'Chain' }),
  },
})

/** The values the table is filtered to by one column; empty: not filtered. */
export const filterValues = (state: WorkTableState, id: string): readonly string[] =>
  state.request.filters.find((filter) => filter.id === id)?.values ?? []
