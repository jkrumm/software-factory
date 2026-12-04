import { seatCode } from '@/components/kit/seat-badge'
import type { WorkRow } from '@/lib/work'

/** What the seat codes drawn on these cards or nodes stand for. A planned seat is drawn on neither, so it is not named. */
export function SeatLegend({ rows }: { rows: readonly { seat?: WorkRow['seat'] | undefined }[] }) {
  const seats = new Map(
    rows.flatMap((row) =>
      row.seat && !row.seat.planned ? [[seatCode(row.seat), `${row.seat.tier} ${row.seat.effort}`] as const] : [],
    ),
  )
  if (seats.size === 0) return null
  return <span>Seats: {[...seats].map(([code, words]) => `${code} ${words}`).join(', ')}</span>
}
