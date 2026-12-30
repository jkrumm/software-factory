import type { LinkHref } from 'basalt-ui'
import { defineControls, field, navTarget } from 'basalt-ui/router'
import { col, tableCodec } from 'basalt-ui/table'
import { agentHref } from './rooms.ts'
import { CAUSES, CAUSE_LABELS, STATION_LABELS, type WorkItem } from './work-list.ts'
import { shortFilterParams } from './work-url.ts'

/**
 * The filters, search and saved views of Work's list. The list draws its own rows (`components/work/list.tsx`); the
 * table holds what narrows them, so a filtered view is an address and a saved view.
 */

const c = col<WorkItem>()

/** The columns that narrow the list; a product and a seat are any the rows hold. */
export const workListColumns = [
  c.entity('title', {
    header: 'Change',
    // annotated: the route tree holds /work, which holds these columns, so an inferred href type would be circular
    href: (row: WorkItem): LinkHref => navTarget(agentHref({ agent: null, number: row.number ?? 0 })),
    filter: 'text',
    priority: 1,
  }),
  c.cell('product', {
    header: 'Product',
    value: (row) => row.product,
    text: (product) => product,
    render: (product) => product,
    filter: 'multi',
    priority: 2,
  }),
  c.status('cause', { header: 'Waits for', options: CAUSES, labels: CAUSE_LABELS, filter: 'multi', priority: 2 }),
  c.cell('seat', {
    header: 'Agent',
    value: (row) => row.seat || null,
    text: (seat) => seat,
    render: (seat) => seat,
    filter: 'multi',
    priority: 3,
  }),
  // a row that asks him answers two: its station and Asks you
  c.tags('heads', {
    id: 'station',
    header: 'Only',
    labels: STATION_LABELS,
    filter: 'multi',
    priority: 2,
  }),
]

export const workListControls = defineControls({
  id: 'work',
  scope: 'page',
  fields: {
    table: field.composite(shortFilterParams(tableCodec(c.codec(workListColumns)))),
    /** the Overview's stretch, carried through the views and back */
    from: field.string(''),
    to: field.string(''),
  },
})
