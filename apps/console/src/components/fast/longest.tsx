import type { WayModel } from '@software-factory/contract'
import { BarList } from 'basalt-ui/cards'
import tokens from '@/basalt.tokens'
import { hourWords, longestOf, longestWords } from '@/lib/fast'
import { useRoomPhone } from '@/lib/pane'

const SERIES = [
  { key: 'waits', label: 'Waited', color: tokens.series.way.waits },
  { key: 'works', label: 'Worked', color: tokens.series.way.works },
]

/** The parts of the way over every change, the longest first: waiting and work each in their own grey. */
export function TakesLongest({ model }: { model: WayModel }) {
  const lines = longestOf(model.parts)
  // on a phone the median and the count take their own line, or the name is cut
  const phone = useRoomPhone()
  return (
    <BarList
      title="What takes longest"
      headingLevel={2}
      subtitle={longestWords(model)}
      series={SERIES}
      bodyRows={lines.length || 1}
      items={lines.map((line) => ({
        key: line.part,
        label: line.name,
        value: line.minutes,
        parts: { [line.waits ? 'waits' : 'works']: line.minutes },
        ...(phone ? { detail: line.detail } : { secondary: line.detail }),
      }))}
      format={hourWords}
    />
  )
}
