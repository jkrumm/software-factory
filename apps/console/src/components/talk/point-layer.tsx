import { THREAD_POINT_TEXT_MAX, type ThreadPoint, type ThreadPoints } from '@software-factory/contract'
import { PaperPlaneTiltIcon, XIcon } from '@phosphor-icons/react'
import { useControl } from 'basalt-ui'
import { cn, vars } from 'basalt-ui/core/cn'
import { CountBadge } from 'basalt-ui/ui/badge'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Input } from 'basalt-ui/ui/input'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { pictureSrc } from '@/lib/picture'
import { isFull, numbered, placeOf, type DraftPoint } from '@/lib/points'
import { pointStore } from '@/lib/talk'

/**
 * He points at places of a picture and says what is wrong there: a tap sets a numbered point, a drag a box, Esc takes
 * the last one back, and Send sends all of them as one message.
 */

/** With this much room the field stands beside its place; with less, as on a phone, the fields stand below the picture. */
const FIELD_BESIDE_PX = 560

type Place = Omit<DraftPoint, 'text'>

/** The numbers, and boxes, on a picture. Never in the way of a press. */
export function Markers({ points }: { points: readonly Place[] }) {
  return (
    <div className="pointer-events-none absolute inset-0">
      {points.map((point, index) => (
        <span
          key={index}
          className={cn(
            'absolute top-(--y) left-(--x)',
            point.w === undefined ? '' : 'h-(--h) w-(--w) rounded-ctrl border-2 border-primary ring-1 ring-background',
          )}
          style={vars({
            '--x': `${point.x * 100}%`,
            '--y': `${point.y * 100}%`,
            '--w': `${(point.w ?? 0) * 100}%`,
            '--h': `${(point.h ?? 0) * 100}%`,
          })}
          data-testid="result-point"
        >
          <span className="absolute top-0 left-0 -translate-x-1/2 -translate-y-1/2">
            {/* the solid chip: a tinted one is lost on a light picture */}
            <CountBadge attention count={index + 1} />
          </span>
        </span>
      ))}
    </div>
  )
}

const pressAt = (event: PointerEvent<HTMLElement>) => {
  const box = event.currentTarget.getBoundingClientRect()
  return { x: event.clientX - box.left, y: event.clientY - box.top, size: { width: box.width, height: box.height } }
}

/** The surface over the picture that takes a tap or a drag. */
function Surface({ onPlace }: { onPlace: (place: Place) => void }) {
  const from = useRef<{ x: number; y: number } | null>(null)
  const [drag, setDrag] = useState<Place | null>(null)
  const end = () => {
    from.current = null
    setDrag(null)
  }
  return (
    <div
      // an up or down swipe scrolls the tab, as the picture may be taller than a phone; a drag that starts sideways is a box
      className="absolute inset-0 cursor-crosshair touch-pan-y touch-pinch-zoom select-none"
      data-testid="result-surface"
      onPointerDown={(event) => {
        // a second finger is a pinch, not a place
        if (!event.isPrimary) return end()
        if (event.button !== 0) return
        // the drag is not the browser's, which would take the picture along
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        from.current = pressAt(event)
      }}
      onPointerMove={(event) => {
        if (!from.current) return
        const to = pressAt(event)
        const place = placeOf(from.current, to, to.size)
        setDrag(place?.w === undefined ? null : place)
      }}
      onPointerUp={(event) => {
        if (!from.current) return
        const to = pressAt(event)
        const place = placeOf(from.current, to, to.size)
        end()
        if (place) onPlace(place)
      }}
      onPointerCancel={end}
    >
      {drag ? (
        <span
          className="pointer-events-none absolute top-(--y) left-(--x) h-(--h) w-(--w) rounded-ctrl border-2 border-primary"
          style={vars({
            '--x': `${drag.x * 100}%`,
            '--y': `${drag.y * 100}%`,
            '--w': `${(drag.w ?? 0) * 100}%`,
            '--h': `${(drag.h ?? 0) * 100}%`,
          })}
        />
      ) : null}
    </div>
  )
}

/** The points not sent yet on one picture, kept on the device. */
export function usePointDraft(thread: number, sha: string) {
  const store = pointStore(thread, sha)
  const [points] = useControl(store)
  const [active, setActive] = useState<number | null>(null)
  return {
    points,
    active,
    setActive,
    add: (place: Place) => {
      const now = store.get()
      if (isFull(now)) return
      store.set([...now, { ...place, text: '' }])
      setActive(now.length)
    },
    say: (index: number, text: string) =>
      store.set((now) => now.map((one, i) => (i === index ? { ...one, text } : one))),
    remove: (index: number) => {
      store.set((now) => now.filter((_, i) => i !== index))
      setActive(null)
    },
  }
}

export type Draft = ReturnType<typeof usePointDraft>

/**
 * Esc takes the last point back, also from a field, and nothing else hears it. With the focus elsewhere (Full size, the
 * Yours drawer, a popup) the key is theirs.
 */
export function useTakeBack(draft: Draft, within: RefObject<HTMLElement | null>, sending: boolean) {
  useHotkey(
    'Escape',
    (event) => {
      const { target } = event
      // the body has the focus also under Full size or a popup, once a press there fell on nothing
      const here =
        (target === document.body &&
          ![...document.querySelectorAll('dialog[open], [role="dialog"]')].some((el) => el.checkVisibility())) ||
        (target instanceof Node && within.current?.contains(target))
      if (!here || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      draft.remove(draft.points.length - 1)
    },
    {
      enabled: !sending && draft.points.length > 0,
      target: window,
      capture: true,
      ignoreInputs: false,
      preventDefault: false,
      stopPropagation: false,
    },
  )
}

function Words({ draft, index }: { draft: Draft; index: number }) {
  const field = useRef<HTMLInputElement>(null)
  // the field of a point just set takes the words, in the same press so a phone opens its keyboard
  const fresh = useRef(draft.active === index)
  useLayoutEffect(() => {
    if (fresh.current) field.current?.focus()
  }, [])
  return (
    <Input
      size="sm"
      className="w-full"
      aria-label={`What is wrong at point ${index + 1}`}
      placeholder="What is wrong here?"
      maxLength={THREAD_POINT_TEXT_MAX}
      autoComplete="off"
      ref={field}
      value={draft.points[index]?.text ?? ''}
      onChange={(event) => draft.say(index, event.currentTarget.value)}
      onFocus={() => draft.setActive(index)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
        event.currentTarget.blur()
        draft.setActive(null)
      }}
    />
  )
}

/** What lies over the picture: the surface, the places, and beside the open one its field where there is room. */
export function PointLayer({ draft, room }: { draft: Draft; room: number }) {
  const open = draft.active === null ? undefined : draft.points[draft.active]
  return (
    <>
      <Surface onPlace={draft.add} />
      <Markers points={draft.points} />
      {room >= FIELD_BESIDE_PX && open && draft.active !== null ? (
        <div
          className={cn(
            'absolute top-(--y) left-(--x) w-72 -translate-y-1/2',
            // left of a place in the right half, so it stays on the picture
            open.x > 0.5 ? '-translate-x-full pr-5' : 'pl-5',
          )}
          style={vars({
            '--x': `${(open.x > 0.5 ? open.x : open.x + (open.w ?? 0)) * 100}%`,
            '--y': `${(open.y + (open.h ?? 0) / 2) * 100}%`,
          })}
          data-testid="result-point-field"
        >
          <div className="flex items-center gap-2 rounded-ctrl bg-popover p-1">
            <CountBadge attention count={draft.active + 1} />
            <Words key={draft.active} draft={draft} index={draft.active} />
          </div>
        </div>
      ) : null}
    </>
  )
}

/** The list of the points under the picture, and Send. */
export function PointList({
  draft,
  room,
  sending,
  failed,
  onSend,
}: {
  draft: Draft
  room: number
  sending: boolean
  failed: string | null
  onSend: (points: ThreadPoint[]) => void
}) {
  if (draft.points.length === 0) return null
  const beside = room >= FIELD_BESIDE_PX
  const ready = numbered(draft.points)
  const count = draft.points.length
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="result-points">
      <DividedList label="Your points" padding="compact">
        {draft.points.map((point, index) => (
          <DividedItem key={index} className="flex min-w-0 items-center gap-2">
            <CountBadge attention count={index + 1} />
            <div className="min-w-0 flex-1">
              {beside ? (
                <Pressable size="row" className="w-full rounded-ctrl" onClick={() => draft.setActive(index)}>
                  <span className={cn('min-w-0 text-sm wrap-anywhere', point.text ? '' : 'text-muted-foreground')}>
                    {point.text || 'No words yet'}
                  </span>
                </Pressable>
              ) : (
                <Words draft={draft} index={index} />
              )}
            </div>
            <Button
              variant="ghost"
              size="sm"
              shape="icon"
              aria-label={`Take back point ${index + 1}`}
              onClick={() => draft.remove(index)}
            >
              <XIcon />
            </Button>
          </DividedItem>
        ))}
      </DividedList>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {failed || !ready ? (
          <output className="mr-auto text-sm text-muted-foreground">{failed ?? 'Each point needs its words.'}</output>
        ) : null}
        <Button variant="primary" size="sm" disabled={!ready || sending} onClick={() => ready && onSend(ready)}>
          <PaperPlaneTiltIcon />
          {count === 1 ? 'Send 1 point' : `Send ${count} points`}
        </Button>
      </div>
    </div>
  )
}

/** A message's picture, small, with its numbers; a press opens it on the Result tab. */
export function PointsThumb({ of, onOpen }: { of: ThreadPoints; onOpen: (() => void) | null }) {
  const [gone, setGone] = useState(false)
  if (gone)
    return (
      <p className="text-sm text-muted-foreground" data-testid="talk-points">
        The picture of these points is gone.
      </p>
    )
  const picture = (
    <span className="relative block w-56 rounded-ctrl border border-border">
      <img
        src={pictureSrc(of.sha)}
        alt="What the points are on"
        className="block h-auto w-full rounded-ctrl"
        onError={() => setGone(true)}
      />
      <Markers points={of.points} />
    </span>
  )
  if (!onOpen) return <div data-testid="talk-points">{picture}</div>
  return (
    <div data-testid="talk-points">
      <Pressable size="none" className="cursor-zoom-in rounded-ctrl" aria-label="Open the points" onClick={onOpen}>
        {picture}
      </Pressable>
    </div>
  )
}
