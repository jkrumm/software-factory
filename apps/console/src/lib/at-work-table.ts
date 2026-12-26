import { AT_WORK_STATIONS, type AtWorkStation } from '@software-factory/contract'
import type { LinkHref } from 'basalt-ui'
import { defineControls, field, navTarget } from 'basalt-ui/router'
import { col, tableCodec } from 'basalt-ui/table'
import { type AtWorkRow, STATION_NAMES } from './at-work.ts'
import { agentHref } from './rooms.ts'
import { shortFilterParams } from './work-url.ts'

const c = col<AtWorkRow>()

/** A figure of the row in its words, sorted by the minutes behind them. */
const minutes = (id: 'here' | 'all' | 'usual', header: string, words: keyof AtWorkRow, extra: object = {}) =>
  c.cell(id, {
    header,
    value: (row: AtWorkRow) => row[id],
    text: String,
    render: (_value: number, row: AtWorkRow) => String(row[words]),
    priority: 2,
    ...extra,
  })

export const atWorkColumns = [
  c.entity('title', {
    header: 'What is being built',
    // annotated: the route tree holds /at-work, which holds these columns, so an inferred href type would be circular
    href: (row: AtWorkRow): LinkHref => navTarget(agentHref(row)),
    // one line, as wide as the titles: a long one is cut at the column's end, never pushed past a phone
    width: 'content',
    wrap: false,
    priority: 1,
  }),
  c.cell('product', {
    header: 'Product',
    value: (row) => row.product,
    text: (product) => product,
    render: (product) => product,
    filter: 'multi',
    // on a card too, beside the title: rows read apart by product, and station and time keep the second line
    priority: 1,
    card: 'value',
    // the longest project name in whole
    width: 22,
  }),
  c.status('station', {
    header: 'Station',
    options: AT_WORK_STATIONS,
    labels: Object.fromEntries(AT_WORK_STATIONS.map((id) => [id, STATION_NAMES[id]])) as Record<AtWorkStation, string>,
    dot: false,
    filter: 'multi',
    priority: 2,
    card: 'meta',
  }),
  minutes('here', 'At this station', 'hereWords', { priority: 1, card: 'meta' }),
  minutes('all', 'In all', 'allWords'),
  minutes('usual', 'Usually', 'usualWords'),
]

export const atWorkControls = defineControls({
  id: 'at-work',
  scope: 'page',
  fields: {
    // no default sort: the rows come in the belt's order, in each station the longest first, and the groups follow them
    table: field.composite(shortFilterParams(tableCodec(c.codec(atWorkColumns)))),
  },
})
