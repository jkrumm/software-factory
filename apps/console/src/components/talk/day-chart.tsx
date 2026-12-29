import { STATE_LABELS } from '@software-factory/contract'
import { IntervalTrack, type IntervalSeries } from 'basalt-ui/charts'
import { Heading } from 'basalt-ui/page'
import { SERIES } from '@/components/kit/series'
import { type DaySpan, SAID_ROW } from '@/lib/chat-work'
import { format } from '@/lib/format'

const SERIES_OF: readonly IntervalSeries<DaySpan['kind']>[] = [
  { key: 'said', label: SAID_ROW, color: SERIES.ink },
  { key: 'wait', label: 'Waited', color: SERIES.faint, fill: 'outline' },
  { key: 'work', label: STATE_LABELS.atWork, color: SERIES.first },
  { key: 'stuck', label: 'Stuck', color: SERIES.warn },
  { key: 'done', label: 'Done', color: SERIES.quiet },
]

const clock = (at: number): string => format.time(new Date(at), { hour: '2-digit', minute: '2-digit' })
/** A row of the chart in px, and the room for its axis and key. */
const ROW_PX = 14
const AXIS_PX = 72

/** The last 24 hours of the chat: a row a change, and his messages on the first. */
export function DayChart({ spans }: { spans: readonly DaySpan[] }) {
  if (spans.length === 0) return null
  const rows = [...new Set(spans.map((one) => one.row))]
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="chat-day" data-shot="chat-day">
      <Heading level={3}>The day of this chat</Heading>
      <IntervalTrack
        label="The last 24 hours of this chat"
        data={spans}
        rows={rows}
        formatRow={(row) => (row === SAID_ROW ? 'You' : '')}
        getRow={(span) => span.row}
        getStart={(span) => new Date(span.from)}
        getEnd={(span) => (span.to === null ? null : new Date(span.to))}
        series={SERIES_OF}
        getSeries={(span) => span.kind}
        formatX={(at) => clock(Number(at))}
        height={rows.length * ROW_PX + AXIS_PX}
        tooltip={{
          rows: (span) => [
            {
              label: span.words.slice(0, 60),
              value: span.to === null ? clock(span.from) : `${clock(span.from)} to ${clock(span.to)}`,
            },
          ],
        }}
      />
    </div>
  )
}
