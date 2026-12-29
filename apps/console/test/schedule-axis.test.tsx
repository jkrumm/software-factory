import { expect, test } from 'bun:test'
import type { ChainNode } from '@software-factory/contract'
import { chartLabels } from 'basalt-ui/charts'
import { renderToStaticMarkup } from 'react-dom/server'
import { Schedule } from '../src/components/chain/schedule.tsx'
import { format } from '../src/lib/format.ts'

const DAY = 86_400_000
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const row = (i: number, at: number): ChainNode => ({
  id: `row:argo:${i}`,
  kind: 'row',
  repo: 'argo',
  title: `row ${i}`,
  short: `row ${i}`,
  state: 'waiting',
  stands: null,
  planned: 'date',
  issueKind: 'feature',
  since: null,
  waitReason: null,
  notBefore: new Date(at).toISOString(),
  seat: null,
})

/** A tick sits on a UTC midnight: its label names that UTC day, whatever the host's zone. */
const utcLabel = (at: Date): string => `${WEEKDAYS[at.getUTCDay()]} ${at.getUTCDate()}`

test('the schedule draws its grid lines and tick labels from chartLabels.axis', () => {
  const now = Date.now()
  const nodes = Array.from({ length: 20 }, (_, i) => row(i, now + (i === 19 ? 90 : 2 + i * 4) * DAY))
  const html = renderToStaticMarkup(<Schedule nodes={nodes} />)
  const axis = chartLabels.axis({
    domain: [new Date(now), new Date(now + 90 * DAY)],
    nice: false,
    format: (date) => format.date(date, 'weekday', { day: 'numeric', timeZone: 'UTC' }),
    size: 12,
  })
  expect(axis.ticks.length).toBeGreaterThan(5)
  // the two ends are the domain's own (now and the last date); the ticks between them sit on UTC midnights
  const inside = axis.ticks.filter((tick) => tick.at > 0 && tick.at < 1)
  expect(inside.length).toBeGreaterThan(0)
  expect(inside.every((tick) => tick.value.getUTCHours() === 0 && tick.value.getUTCMinutes() === 0)).toBe(true)
  expect(html.split('bg-grid').length - 1).toBe(axis.ticks.length)
  for (const tick of axis.ticks) expect(html).toContain(`>${utcLabel(tick.value)}</div>`)
})
