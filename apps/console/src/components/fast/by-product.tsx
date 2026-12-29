import type { WayModel } from '@software-factory/contract'
import { Strips, useChartFocus } from 'basalt-ui/charts'
import { useMemo } from 'react'
import { useActs } from '@/components/acts/context'
import { minuteWords } from '@/lib/delivery'
import { axisWords, byProduct, type Dot, LIVE_TICKS } from '@/lib/fast'
import { useRoomPhone } from '@/lib/pane'
import { openPeek } from '@/lib/peek'

/** Every change seen live as a dot at its time from filed to live, one row per product. A dot opens its change. */
export function ByProduct({ model }: { model: WayModel }) {
  const phone = useRoomPhone()
  const { rows, dots, end } = useMemo(() => byProduct(model), [model])
  const focus = useChartFocus(dots, {
    announce: (dot: Dot) => `${dot.name}, ${dot.row}: ${minuteWords(dot.minutes)} from filed to live`,
  })
  const acts = useActs()
  // the chart names no dot on a click: the one under the pointer or the arrow keys is the focused one
  const focused = (): number | null => {
    const issue = focus.datum?.issue
    return issue ? Number(issue.replace('issue_', '')) : null
  }
  const open = () => {
    const number = focused()
    if (number !== null) openPeek({ kind: 'issue', id: String(number) })
  }
  if (dots.length === 0) return <p className="text-sm text-muted-foreground">No change of this time was seen live.</p>
  return (
    <div
      role="presentation"
      data-testid="way-dots"
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter') open()
      }}
      onContextMenu={(event) => {
        const number = focused()
        if (number === null) return
        event.preventDefault()
        acts.open({ kind: 'change', number }, { x: event.clientX, y: event.clientY })
      }}
    >
      <Strips
        label="Filed to live, by product"
        data={dots}
        rows={rows}
        getRow={(dot) => dot.row}
        getValue={(dot) => dot.minutes}
        getName={(dot) => dot.name}
        scale="log"
        // room under the first tick, or its word leaves the plot
        domain={[Math.min(7, ...dots.map((dot) => dot.minutes)), Math.max(1440, ...dots.map((dot) => dot.minutes))]}
        format={axisWords}
        xTicks={LIVE_TICKS}
        xTitle="Filed to live, uneven steps"
        {...(phone ? {} : { rowEnd: (row: string) => end[row] ?? '' })}
        tooltip={{
          rows: (dot) =>
            dot.worked === null
              ? []
              : [
                  { label: 'worked', value: minuteWords(dot.worked) },
                  { label: 'waited', value: minuteWords(Math.max(0, dot.minutes - dot.worked)) },
                ],
        }}
        focus={focus}
      />
      {/* a phone has no room behind a row: the same words stand under the chart */}
      {phone ? (
        <ul className="flex flex-col gap-1 pt-2 text-xs text-muted-foreground tabular-nums">
          {rows.map((row) => (
            <li key={row}>
              <span className="text-foreground">{row}</span> {end[row]}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
