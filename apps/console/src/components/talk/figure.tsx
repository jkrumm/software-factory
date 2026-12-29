import type { ThreadFigureView } from '@software-factory/contract'
import { StatCard } from 'basalt-ui/cards'
import { MiniBars } from 'basalt-ui/charts'
import { format } from '@/lib/format'

const dayWords = (day: string) => format.date(new Date(`${day}T12:00:00Z`), 'day')
const many = (value: number) => format.number(value)

/** The one figure a chat measures, a bar a full day, held against the week before the chat began. */
export function ChatFigure({ figure }: { figure: ThreadFigureView }) {
  const first = figure.days[0]
  const last = figure.days.at(-1)
  if (!first || !last) return null
  const { usual, unit } = figure
  const change = usual ? Math.round(((last.value - usual) / usual) * 100) : null
  return (
    <div data-testid="talk-figure">
      <StatCard
        title={figure.title}
        headingLevel={2}
        value={many(last.value)}
        unit={unit}
        sub={`${dayWords(last.day)}${usual === null ? '' : `, ${many(usual)} a day before this chat`}`}
        {...(change === null
          ? {}
          : {
              delta: {
                value: `${change > 0 ? '+' : ''}${change} %`,
                polarity: figure.better === 'up' ? ('up-good' as const) : ('up-bad' as const),
              },
            })}
        height={120}
        chart={(box) => (
          <MiniBars
            height={box.height}            points={figure.days.map((day) => ({ value: day.value, label: dayWords(day.day) }))}
            format={(value) => `${many(value)} ${unit}`}
            axisLabels={[dayWords(first.day), '', dayWords(last.day)]}
            sentence={`${figure.title}, ${unit} a day from ${dayWords(first.day)} to ${dayWords(last.day)}`}
          />
        )}
      />
    </div>
  )
}
