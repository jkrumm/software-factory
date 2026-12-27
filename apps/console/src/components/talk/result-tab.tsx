import type { MarkView, ShippedLine, ThreadState } from '@software-factory/contract'
import { ArrowsInIcon, ArrowsOutIcon, ArrowSquareOutIcon } from '@phosphor-icons/react'
import { vars } from 'basalt-ui/core/cn'
import { ControlHome } from 'basalt-ui/controls'
import { Heading } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Badge } from 'basalt-ui/ui/badge'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { Card } from 'basalt-ui/ui/card'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Select } from 'basalt-ui/ui/select'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { MarkList, type Numbered } from '@/components/talk/marks-message'
import { issueNumber, marksOfResult, pinOf, resultsByPlan, triedWords } from '@/lib/result'
import { webAddress } from '@/lib/shipped'
import { useTalkMarks } from '@/queries/threads'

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

/** The picture with a number at the place of each mark. */
function Picture({ line, items, full }: { line: ShippedLine; items: readonly Numbered[]; full?: boolean }) {
  const [pins, setPins] = useState(false)
  const measure = (element: HTMLDivElement | null) => {
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setPins((entry?.contentRect.width ?? 0) >= PINS_FROM_PX))
    // the room it has, not its own width: at full size a picture scrolls wider than a phone
    observer.observe(element.parentElement ?? element)
    return () => observer.disconnect()
  }
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [failed, setFailed] = useState(false)
  if (line.pictureGone || failed)
    return (
      <p className="text-sm text-muted-foreground" data-testid="result-gone">
        The picture of this result is gone.
      </p>
    )
  return (
    <div
      className={full ? 'relative min-w-(--least)' : 'relative min-w-0'}
      // full size on a small screen is read by scrolling across, never shrunk back to the width of the pane
      style={vars({ '--least': `${Math.min(size?.width ?? 0, FULL_LEAST_PX)}px` })}
      ref={measure}
    >
      <img
        src={`/v1/issues/${issueNumber(line)}/picture`}
        alt={line.title}
        onError={() => setFailed(true)}
        onLoad={(event) =>
          setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
        }
        className="block h-auto w-full"
        data-testid="result-picture"
      />
      {pins
        ? items.map(({ mark, n }) => {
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
        : null}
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
          <Picture key={line.issue} line={line} items={items} full />
        </ScrollArea>
      </div>
    </dialog>,
    document.body,
  )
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
}: {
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
        <Picture key={line.issue} line={line} items={items} />
      ) : address ? (
        <Address address={address} />
      ) : null}
      {marked.isError ? <p className="text-sm text-muted-foreground">Your marks could not be read.</p> : null}
      {items.length > 0 ? <MarkList items={items} messageState={messageState} folds /> : null}
      {full && line.picture ? <FullSize line={line} items={items} onClose={onClose} /> : null}
    </div>
  )
}
