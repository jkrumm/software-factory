import type { MarkView, ShippedLine, ThreadPoints, ThreadState, ThreadView } from '@software-factory/contract'
import { ArrowLeftIcon, ArrowsInIcon, ArrowsOutIcon, ArrowSquareOutIcon, MapPinIcon } from '@phosphor-icons/react'
import { vars } from 'basalt-ui/core/cn'
import { ControlHome } from 'basalt-ui/controls'
import { DividedItem, DividedList, Heading } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Badge, CountBadge } from 'basalt-ui/ui/badge'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { Card } from 'basalt-ui/ui/card'
import { Skeleton } from '@/components/kit/skeleton'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Select } from 'basalt-ui/ui/select'
import { useQuery } from '@tanstack/react-query'
import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MarkList, type Numbered } from '@/components/talk/marks-message'
import { Markers, PointLayer, PointList, usePointDraft, useTakeBack } from '@/components/talk/point-layer'
import { ApiError, uploadThreadFile } from '@/lib/api'
import { startFlight, useFlight } from '@/lib/flight'
import { format } from '@/lib/format'
import { base64Of, pictureSrc } from '@/lib/picture'
import { partsOf } from '@/lib/points'
import { issueNumber, marksOfResult, pinOf, resultsByPlan, triedWords } from '@/lib/result'
import { webAddress } from '@/lib/shipped'
import { pointStore, refusalOf } from '@/lib/talk'
import { shipPictureQuery, useTalkMarks } from '@/queries/threads'

/**
 * The Result tab of a chat: one shipped result at a time, its picture as wide as the pane or the window, the real page
 * one click away, and his marks on that page with what became of each. The page itself is never framed.
 */

function RealPage({ address }: { address: string }) {
  return (
    <a href={address} target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
      <ArrowSquareOutIcon aria-hidden />
      Open the real page
    </a>
  )
}

/** A pin's mark is below the picture: a press brings it into view. */
const goToMark = (id: string) =>
  document.querySelector(`[data-testid="talk-result"] [data-mark="${id}"]`)?.scrollIntoView({ block: 'nearest' })

/** With less room than this, as on a phone, a number would cover what it points at: the marks stand below alone. */
const PINS_FROM_PX = 400
/** The least width of a picture at full size, where it has that many pixels. */
const FULL_LEAST_PX = 900

const Gone = () => (
  <p className="text-sm text-muted-foreground" data-testid="result-gone">
    The picture of this result is gone.
  </p>
)

/** A picture as wide as its room, with what lies over it; `overlay` is told how much room that is. */
function Frame({
  src,
  alt,
  full,
  onGone,
  onRoom,
  overlay,
}: {
  src: string
  alt: string
  full?: boolean | undefined
  onGone: () => void
  onRoom?: (room: number) => void
  overlay: (room: number, size: { width: number; height: number } | null) => ReactNode
}) {
  const [room, setRoom] = useState(0)
  const measure = (element: HTMLDivElement | null) => {
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      setRoom(width)
      onRoom?.(width)
    })
    // the room it has, not its own width: at full size a picture scrolls wider than a phone
    observer.observe(element.parentElement ?? element)
    return () => observer.disconnect()
  }
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  return (
    <div
      className={full ? 'relative min-w-(--least)' : 'relative min-w-0'}
      // full size on a small screen is read by scrolling across, never shrunk back to the width of the pane
      style={vars({ '--least': `${Math.min(size?.width ?? 0, FULL_LEAST_PX)}px` })}
      ref={measure}
    >
      <img
        src={src}
        alt={alt}
        onError={onGone}
        onLoad={(event) =>
          setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
        }
        className="block h-auto w-full"
        data-testid="result-picture"
      />
      {overlay(room, size)}
    </div>
  )
}

/** A number at the place of each mark. */
function Pins({
  items,
  size,
  full,
}: {
  items: readonly Numbered[]
  size: { width: number; height: number } | null
  full?: boolean | undefined
}) {
  return items.map(({ mark, n }) => {
    const pin = pinOf(mark, size)
    return pin ? (
      <span
        key={mark.id}
        className="absolute top-(--y) left-(--x) -translate-x-1/2 -translate-y-1/2"
        style={vars({ '--x': `${pin.x * 100}%`, '--y': `${pin.y * 100}%` })}
        data-testid="result-pin"
      >
        {/* at full size the marks are out of sight: a number there leads nowhere, so it is no button */}
        {full ? (
          <Badge tone="accent">{`${n}`}</Badge>
        ) : (
          <Button
            variant="primary"
            size="sm"
            shape="icon"
            aria-label={`Go to mark ${n}`}
            onClick={() => goToMark(mark.id)}
          >
            {n}
          </Button>
        )}
      </span>
    ) : null
  })
}

/** What the Result tab sends for him: the places of one picture, with their words. */
export type SendPoints = (points: ThreadPoints) => void

/**
 * The picture of a result, with his marks' numbers, and, not at full size, his points: the picture is read as bytes so
 * that what he points at is what is sent with his words.
 */
function Picture({
  line,
  items,
  full,
  draft,
}: {
  line: ShippedLine
  items: readonly Numbered[]
  full?: boolean
  /** `below`: what stands under the picture while no point is set */
  draft?: { thread: number; onSend: SendPoints; below: ReactNode }
}) {
  const issue = Number(issueNumber(line))
  // the line already says the file is gone: asking would only be refused
  const picture = useQuery({ ...shipPictureQuery(issue, line.at), enabled: !line.pictureGone })
  const [failed, setFailed] = useState(false)
  const gone = line.pictureGone || failed || (picture.error instanceof ApiError && picture.error.status === 404)
  if (gone || !picture.data)
    return (
      <>
        {gone ? (
          <Gone />
        ) : picture.isError ? (
          <p className="text-sm text-muted-foreground">The picture could not be read.</p>
        ) : (
          <Skeleton height={160} width="100%" />
        )}
        {draft?.below}
      </>
    )
  const { sha, src } = picture.data
  const frame = { src, alt: line.title, full, onGone: () => setFailed(true) }
  const pins = (room: number, size: { width: number; height: number } | null) =>
    room >= PINS_FROM_PX ? <Pins items={items} size={size} full={full} /> : null
  return draft ? (
    <Pointing
      key={sha}
      thread={draft.thread}
      onSend={draft.onSend}
      below={draft.below}
      issue={issue}
      sha={sha}
      src={src}
      frame={frame}
      pins={pins}
    />
  ) : (
    <Frame {...frame} overlay={pins} />
  )
}

/** A picture he can point at: the points not sent stay on the device under its sha256. */
function Pointing({
  thread,
  onSend,
  below,
  issue,
  sha,
  src,
  frame,
  pins,
}: {
  thread: number
  onSend: SendPoints
  below: ReactNode
  issue: number
  sha: string
  src: string
  frame: { src: string; alt: string; onGone: () => void }
  pins: (room: number, size: { width: number; height: number } | null) => ReactNode
}) {
  const draft = usePointDraft(thread, sha)
  const [room, setRoom] = useState(0)
  const flightKey = `points:${thread}:${sha}`
  const { sending, failed } = useFlight(flightKey)
  const within = useRef<HTMLDivElement>(null)
  useTakeBack(draft, within, sending)
  const send = (points: ThreadPoints['points']) =>
    startFlight(
      flightKey,
      async () => {
        // the bytes he looked at, kept beside the message: a later ship cannot move his places
        await uploadThreadFile(base64Of(src))
        onSend({ issue, sha, points })
        pointStore(thread, sha).set([])
      },
      (error) => refusalOf(error) ?? 'Not sent. Once more?',
    )
  return (
    // nothing is placed or typed while they go: the draft is emptied once they are sent
    <div ref={within} inert={sending} className="flex min-w-0 flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        <span className="pointer-coarse:hidden">Click</span>
        <span className="hidden pointer-coarse:inline">Tap</span> a spot to say what is wrong, or drag
        <span className="hidden pointer-coarse:inline"> sideways</span> for a box.
      </p>
      <Frame
        {...frame}
        onRoom={setRoom}
        overlay={(width, size) => (
          <>
            <PointLayer draft={draft} room={width} />
            {/* his points and the marks' numbers would read as one list */}
            {draft.points.length === 0 ? pins(width, size) : null}
          </>
        )}
      />
      <PointList draft={draft} room={room} sending={sending} failed={failed} onSend={send} />
      {draft.points.length === 0 ? below : null}
    </div>
  )
}

type ChatMessage = ThreadView['messages'][number]

/** A message's points on their picture, each with the part of the answer that names its number. */
export function SentPoints({
  message,
  answers,
  title,
  onBack,
}: {
  message: ChatMessage & { points: ThreadPoints }
  answers: readonly ChatMessage[]
  title: string
  onBack: () => void
}) {
  const { points } = message
  const [gone, setGone] = useState(false)
  const parts = partsOf(answers.map((answer) => answer.text).join('\n\n'))
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="talk-result" data-shot="result-points">
      <Heading level={2} size="headline">
        {title}
      </Heading>
      <Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
        <ArrowLeftIcon />
        Back to the result
      </Button>
      {gone ? (
        <p className="text-sm text-muted-foreground" data-testid="result-gone">
          The picture of these points is gone.
        </p>
      ) : (
        <Frame
          src={pictureSrc(points.sha)}
          alt={title}
          onGone={() => setGone(true)}
          overlay={() => <Markers points={points.points} />}
        />
      )}
      <DividedList label="Your points" padding="compact">
        {points.points.map((point) => (
          <DividedItem key={point.n} className="flex min-w-0 items-baseline gap-2">
            <CountBadge attention count={point.n} />
            <div className="flex min-w-0 flex-1 flex-col gap-1" data-testid="result-point-row">
              <p className="min-w-0 text-sm font-medium wrap-anywhere">{point.text}</p>
              {parts.has(point.n) ? (
                <p className="min-w-0 text-sm wrap-anywhere whitespace-pre-line text-muted-foreground">
                  {parts.get(point.n)}
                </p>
              ) : null}
            </div>
          </DividedItem>
        ))}
      </DividedList>
    </div>
  )
}

/** A result with an address and no picture. */
function Address({ address }: { address: string }) {
  return (
    <Card>
      <div className="flex min-w-0 flex-col items-start gap-2" data-testid="result-address">
        <p className="min-w-0 text-sm wrap-anywhere text-muted-foreground">{address}</p>
        <RealPage address={address} />
      </div>
    </Card>
  )
}

/** The picture over the whole window: the talk and the rail are under it, Escape goes back. */
function FullSize({ line, items, onClose }: { line: ShippedLine; items: readonly Numbered[]; onClose: () => void }) {
  const address = webAddress(line.look)
  useHotkey('Escape', onClose)
  return createPortal(
    <dialog
      open
      aria-modal="false"
      aria-label={line.title}
      className="fixed inset-0 z-overlay m-0 flex size-full max-h-none max-w-none flex-col bg-background p-0 text-foreground"
      data-testid="result-full"
      data-shot="result-full"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 border-b px-3 py-2">
        <p className="min-w-0 flex-1 basis-64 text-md font-semibold wrap-anywhere">{line.title}</p>
        {address ? <RealPage address={address} /> : null}
        <Button variant="ghost" size="sm" autoFocus onClick={onClose}>
          <ArrowsInIcon />
          Close
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        {/* wrap: laid out at the window's width, so the picture's own pixels never widen it */}
        <ScrollArea orientation="both" fit="wrap" className="max-h-full" aria-label={line.title}>
          <Picture key={`${line.issue}:${line.at}`} line={line} items={items} full />
        </ScrollArea>
      </div>
    </dialog>,
    document.body,
  )
}

const sentWords = (message: ChatMessage): string => {
  const count = message.points?.points.length ?? 0
  const at = format.time(new Date(message.storedAt), { hour: '2-digit', minute: '2-digit' })
  return `${count} ${count === 1 ? 'point' : 'points'} sent ${at}${message.state === 'answered' ? ', answered' : ''}`
}

export function ResultTab({
  thread,
  line,
  lines,
  full,
  onPick,
  onFull,
  onClose,
  messageState,
  onSendPoints,
  sent,
  onPoints,
}: {
  onSendPoints: SendPoints
  /** the messages of the chat that point at this result's picture, newest last */
  sent: readonly ChatMessage[]
  onPoints: (message: number) => void
  thread: number
  line: ShippedLine
  /** every result of the chat, newest first */
  lines: readonly ShippedLine[]
  full: boolean
  onPick: (issue: string) => void
  onFull: () => void
  onClose: () => void
  messageState: (mark: MarkView) => ThreadState | null | undefined
}) {
  const address = webAddress(line.look)
  const marked = useTalkMarks(address === null ? null : { repo: line.project })
  const items = marksOfResult(marked.data?.marks ?? [], thread, line.look).map((mark, index) => ({
    mark,
    n: index + 1,
  }))
  const hasPicture = line.picture || line.pictureGone
  const words = triedWords(line)
  const others = lines.filter((one) => one.issue !== line.issue)
  const marksList = items.length > 0 ? <MarkList items={items} messageState={messageState} folds /> : null
  const below = (
    <>
      {sent.map((message) => (
        <Button key={message.n} variant="ghost" size="sm" className="self-start" onClick={() => onPoints(message.n)}>
          <MapPinIcon />
          {sentWords(message)}
        </Button>
      ))}
      {/* the row above is no heading of his older marks */}
      {sent.length > 0 && marksList ? (
        <p className="border-t pt-3 text-xs text-muted-foreground">Marks from the page itself</p>
      ) : null}
      {marksList}
    </>
  )
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="talk-result" data-shot="result-tab">
      <Heading level={2} size="headline">
        {line.title}
      </Heading>
      {words ? (
        <p className="text-sm text-muted-foreground" data-testid="result-tried">
          {words}
        </p>
      ) : null}
      {hasPicture || others.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {line.picture ? (
            <Button variant="secondary" size="sm" onClick={onFull}>
              <ArrowsOutIcon />
              Full size
            </Button>
          ) : null}
          {hasPicture && address ? <RealPage address={address} /> : null}
          {others.length > 0 ? (
            <div className="ml-auto max-w-64 min-w-0">
              <ControlHome home="view-mode">
                <Select
                  aria-label="Other results"
                  size="sm"
                  className="w-full"
                  placeholder={`${others.length} other ${others.length === 1 ? 'result' : 'results'}`}
                  value={null}
                  onValueChange={(value) => onPick(value ?? '')}
                  options={resultsByPlan(others).map((group) => ({
                    label: group.plan,
                    options: group.lines.map((one) => ({ value: issueNumber(one), label: one.title })),
                  }))}
                />
              </ControlHome>
            </div>
          ) : null}
        </div>
      ) : null}
      {hasPicture ? (
        <Picture
          key={`${line.issue}:${line.at}`}
          line={line}
          items={items}
          draft={{ thread, onSend: onSendPoints, below }}
        />
      ) : address ? (
        <Address address={address} />
      ) : null}
      {marked.isError ? <p className="text-sm text-muted-foreground">Your marks could not be read.</p> : null}
      {/* under a picture they stand with it, and rest while he sets points */}
      {hasPicture ? null : below}
      {full && line.picture ? <FullSize line={line} items={items} onClose={onClose} /> : null}
    </div>
  )
}
