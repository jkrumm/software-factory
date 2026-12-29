import { MOTION_EASE_STANDARD } from 'basalt-ui/tokens'
import { type RefObject, useLayoutEffect, useRef } from 'react'

// The movement of the Flow room and the belt: a square that stands at another place than before is seen going there.

/** A square of the picture: the place it stands at, and where it is drawn, in px of the picture. */
export interface Spot {
  place: string
  x: number
  y: number
}
export type Spots = ReadonlyMap<string, Spot>

/** The squares that are seen moving at once; the others change place without. */
export const MOVES_MOST = 10

/** The name of the queue's box among the places: a change that was nowhere before comes from there. */
const QUEUE_PLACE = 'queue'
/** Where a change stands once it is live. */
const LIVE_PLACES = new Set(['proving', 'shipped'])

/** Who moved between two pictures, and from where. A change first seen once it is live moved unseen. */
export function movedOf(before: Spots, after: Spots, queue: Spot | null): { issue: string; from: Spot; to: Spot }[] {
  return [...after]
    .flatMap(([issue, to]) => {
      const from = before.get(issue) ?? (LIVE_PLACES.has(to.place) ? null : queue)
      return from && from.place !== to.place ? [{ issue, from, to }] : []
    })
    .slice(0, MOVES_MOST)
}

/** Where an element is laid out inside `root`, whatever moves it right now. */
function laidOut(element: HTMLElement, root: HTMLElement): { x: number; y: number } {
  let [x, y] = [0, 0]
  for (let at: HTMLElement | null = element; at && at !== root; at = at.offsetParent as HTMLElement | null) {
    x += at.offsetLeft
    y += at.offsetTop
  }
  return { x, y }
}

const squaresIn = (root: HTMLElement) => root.querySelectorAll<HTMLElement>('[data-square]')

function spotsIn(root: HTMLElement): Map<string, Spot> {
  const spots = new Map<string, Spot>()
  for (const square of squaresIn(root)) {
    const place = square.closest<HTMLElement>('[data-place]')?.dataset.place
    const { square: issue } = square.dataset
    if (place && issue) spots.set(issue, { place, ...laidOut(square, root) })
  }
  return spots
}

/** A move between stations glides this long (docs/design/clear.md, "The grammar"). */
const JOURNEY_MS = 200

const wantsRest = (): boolean =>
  matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced'

/**
 * Lets the squares inside `root` travel after each new `picture`. A change that left every station keeps its last spot, as
 * the read that says it is live can come after the one that says no agent is on it.
 */
export function useMoves(root: RefObject<HTMLElement | null>, picture: unknown, still: boolean): void {
  const seen = useRef<Map<string, Spot> | null>(null)
  useLayoutEffect(() => {
    const element = root.current
    if (!element || picture === null) return
    const before = seen.current
    const after = spotsIn(element)
    // the first squares, and those after a stretch with none on screen, stand where they stand
    seen.current = new Map([...(before ?? []), ...after])
    if (!before || still || document.visibilityState === 'hidden' || wantsRest()) return
    const box = element.querySelector<HTMLElement>(`[data-place="${QUEUE_PLACE}"]`)
    const queue = box && { place: QUEUE_PLACE, ...laidOut(box, element) }
    const start =
      queue && box ? { ...queue, x: queue.x + box.offsetWidth / 2, y: queue.y + box.offsetHeight / 2 } : null
    const moved = new Map(movedOf(before, after, start).map((move) => [move.issue, move]))
    for (const square of squaresIn(element)) {
      const move = moved.get(square.dataset.square ?? '')
      if (!move) continue
      square.dataset.moving = move.from.place
      const journey = square.animate(
        [
          { transform: `translate(${move.from.x - move.to.x}px, ${move.from.y - move.to.y}px)`, zIndex: 2 },
          { transform: 'none', zIndex: 2 },
        ],
        { duration: JOURNEY_MS, easing: `cubic-bezier(${MOTION_EASE_STANDARD.join(', ')})` },
      )
      void journey.finished.then(
        () => delete square.dataset.moving,
        () => undefined,
      )
    }
  }, [root, picture, still])
}
