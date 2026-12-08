import { shotState } from 'basalt-ui/data'
import { ChartCard, Heatmap } from 'basalt-ui/charts'
import { format } from '@/lib/format'
import { type WeekCell, weekCells } from '@/lib/roadmap-page'
import { useRoadmap } from '@/queries/roadmap'

const productOf = (cell: WeekCell) => cell.product
const dayOf = (cell: WeekCell) => cell.day
const plannedOf = (cell: WeekCell) => cell.planned
const countOf = (cell: WeekCell) => (cell.planned === 0 ? null : String(cell.planned))
const weekday = (day: string) => format.date(Date.parse(`${day}T12:00:00Z`), 'weekday')

/** Where the week went: the planned ships of each product the board draws, by UTC day. Drawn at the desk only. */
export function WeekGrid() {
  const query = shotState(useRoadmap())
  const cells = query.data ? weekCells(query.data) : []
  const days = [...new Set(cells.map(dayOf))]
  return (
    <div data-testid="pulse-week" data-shot="pulse-week" className="min-w-0">
      <ChartCard
        title="Planned ships, 7 days"
        headingLevel={2}
        info="Issues a plan row made that shipped, by product and UTC day; the last column is today so far. Products with no open row are left out."
        height="short"
        phase={query}
        empty={{ when: () => cells.length === 0, cause: 'No product with an open row.' }}
        chart={(box) => (
          <Heatmap
            label="Planned ships by product and day"
            data={cells}
            x={{ value: dayOf, format: weekday, ticks: days }}
            y={{ value: productOf }}
            value={plannedOf}
            annotate={countOf}
            tooltip={{ valueLabel: 'Planned ships' }}
            legend={false}
            height={box.height}
          />
        )}
      />
    </div>
  )
}
