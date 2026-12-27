import { THREAD_POINTS_MAX, type ThreadPoint } from '@software-factory/contract'

// Placing and reading the numbered points of a picture; pure, so every rule of them has a test.

/** A place of a picture as shares of its width and height, with what he says about it. */
export type DraftPoint = Omit<ThreadPoint, 'n'>

/** A drag shorter than this on the picture, in px, is a tap. */
const DRAG_FROM_PX = 8

const share = (value: number): number => Math.min(1, Math.max(0, Math.round(value * 10_000) / 10_000))

/** What a press from `from` to `to` (px inside the picture) sets: a point, or the box dragged over it. */
export function placeOf(
  from: { x: number; y: number },
  to: { x: number; y: number },
  size: { width: number; height: number },
): Omit<DraftPoint, 'text'> | null {
  if (size.width <= 0 || size.height <= 0) return null
  if (Math.hypot(to.x - from.x, to.y - from.y) < DRAG_FROM_PX)
    return { x: share(from.x / size.width), y: share(from.y / size.height) }
  const left = share(Math.min(from.x, to.x) / size.width)
  const top = share(Math.min(from.y, to.y) / size.height)
  return {
    x: left,
    y: top,
    w: share(share(Math.max(from.x, to.x) / size.width) - left),
    h: share(share(Math.max(from.y, to.y) / size.height) - top),
  }
}

export const isFull = (points: readonly DraftPoint[]): boolean => points.length >= THREAD_POINTS_MAX

/** The points as a message carries them, numbered in the order set; null while one has no words yet. */
export function numbered(points: readonly DraftPoint[]): ThreadPoint[] | null {
  if (points.length === 0 || points.some((point) => point.text.trim() === '')) return null
  return points.map((point, at) => ({ ...point, text: point.text.trim(), n: at + 1 }))
}

/** A message's text: the numbered list of his words. */
export const pointsText = (points: readonly ThreadPoint[]): string =>
  points.map((point) => `${point.n}. ${point.text.replaceAll('\n', ' ')}`).join('\n')

/** The start of a part of an answer that names a number: "2.", "2)", "**2.**", "- 2:", "Point 2:". */
const PART = /^\s*(?:[-*]\s+)?(?:\*\*)?(?:point\s+|punkt\s+)?(\d{1,2})[.):](?:\*\*)?(?:\s+|$)/i

/**
 * What an answer says under each number: a part runs from the line that names it to the next such line or a blank one.
 * Empty where the answer names none.
 */
export function partsOf(answer: string): ReadonlyMap<number, string> {
  const parts = new Map<number, string[]>()
  let open: string[] | null = null
  for (const line of answer.split('\n')) {
    const match = PART.exec(line)
    if (match) {
      const n = Number(match[1])
      open = parts.get(n) ?? []
      parts.set(n, open)
      open.push(line.slice(match[0].length))
    } else if (line.trim() === '') open = null
    else open?.push(line)
  }
  return new Map(
    [...parts].flatMap(([n, lines]) => {
      const text = lines
        .join('\n')
        .replace(/^\*\*\s*/, '')
        .trim()
      return text ? [[n, text] as const] : []
    }),
  )
}
