import { MARK } from '@/components/flow/frame'
import { vars } from 'basalt-ui/core/cn'
import { Mark, type Roving } from '@/components/mark'
import { dotWords, minutesWords, type Placed, type Station } from '@/lib/flow-picture'
import { changeId } from '@/lib/mark'

/** One agent with its change, at the place its time against the usual gives it. A press opens the change's panel. */
export function Dot({ dot, station, now, roving }: { dot: Placed; station: Station; now: number; roving: Roving }) {
  return (
    <Mark
      change={changeId(dot.number)}
      issue={dot.number}
      label={dotWords(station, dot, now)}
      state={dot.stuck ? 'stuck' : 'working'}
      data-square={dot.issue}
      tabIndex={roving.focused === dot.issue ? 0 : -1}
      onFocus={() => roving.onFocus(dot.issue)}
      className="absolute top-(--y) left-(--x) z-1 pointer-coarse:pointer-events-none"
      style={vars({ '--x': `${dot.x - MARK / 2}px`, '--y': `${dot.y - MARK / 2}px` })}
    />
  )
}

/** Half the px of the widest minutes a mark carries, "88 min". */
const LABEL_HALF = 22

/** Over twice the usual a mark carries its minutes, where no other label or mark is in the way. */
export function DotLabel({ dots, usual, width }: { dots: Placed[]; usual: number | null; width: number }) {
  if (usual === null) return null
  const taken: { x: number; y: number }[] = []
  return dots
    .filter((dot) => (dot.minutes ?? 0) > usual * 2)
    .flatMap((dot) => {
      const y = dot.y - MARK / 2 - 8
      const blocked =
        y < 0 ||
        dots.some((other) => Math.abs(other.x - dot.x) < 24 && other.y < dot.y - 1 && other.y > y - 8) ||
        taken.some((label) => Math.abs(label.x - dot.x) < 40 && Math.abs(label.y - y) < 12)
      if (blocked) return []
      taken.push({ x: dot.x, y })
      return [
        <span
          key={dot.issue}
          aria-hidden
          className="absolute top-(--y) left-(--x) -translate-x-1/2 -translate-y-1/2 text-xs font-semibold whitespace-nowrap tabular-nums"
          // inside its station: the next one's ground is painted over whatever leaves the column
          style={vars({ '--x': `${Math.max(LABEL_HALF, Math.min(dot.x, width - LABEL_HALF))}px`, '--y': `${y}px` })}
        >
          {minutesWords(dot.minutes ?? 0)}
        </span>,
      ]
    })
}
