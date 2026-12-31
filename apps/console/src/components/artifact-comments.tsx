import { useFormat } from 'basalt-ui'
import { CaretLeftIcon, CaretRightIcon, ImageIcon, PencilSimpleIcon, TrashIcon, XIcon } from '@phosphor-icons/react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ArtifactDetail } from '@software-factory/contract'
import { TONE_TINT } from '@/components/kit/tone'
import { MarkColumn, type Placed } from '@/components/marks-margin/column'
import { Alert } from 'basalt-ui/ui/alert'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { Photo } from 'basalt-ui/ui/photo'
import { Card } from 'basalt-ui/ui/card'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Status } from 'basalt-ui/ui/status'
import { Textarea } from 'basalt-ui/ui/textarea'
import { GLOBAL_PATH, normalizeQuote, type PaintAnchor } from '@/lib/artifact'
import { foldWords, hasPlace, tapOpens, markState } from '@/lib/doc-marks'
import { type Drafts, useDraft } from '@/lib/drafts'
import type { Review, ReviewItem } from '@/lib/review'
import { isField } from '@/lib/shortcuts'
import { scrollParentOf } from '@/lib/toc'
import { cn } from 'basalt-ui/core/cn'

/** The comment the owner is on: which card is open and which passage to bring into view (`tick` repeats a click). */
export interface Focus extends PaintAnchor {
  id: string
  tick: number
  /** the passage is scrolled to (a click on the card); a click on the passage itself is already there */
  scroll: boolean
  /** where it is scrolled to: `upper` leaves the passage above a card that opens from below */
  block?: 'upper' | 'center'
  /** the card opens for editing (a click on the passage, the owner's own comment) */
  edit: boolean
  /** a comment on a picture: its viewer opens on it when it marks a spot */
  image?: { spot: boolean }
}

/** What a comment on a picture quotes: the picture's thumbnail (where the page can show it), its label and its place. */
function ImageQuote({ image, thumbnail }: { image: NonNullable<ReviewItem['image']>; thumbnail?: string }) {
  return (
    <span className={cn('flex items-center gap-2.5 rounded-md p-1.5 text-xs text-muted-foreground', TONE_TINT.neutral)}>
      <Photo
        src={thumbnail}
        alt=""
        className="h-12 w-18 shrink-0"
        fallback={<ImageIcon aria-hidden="true" className="size-5" />}
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="line-clamp-2">{image.label || `Image ${image.occurrence + 1}`}</span>
        <span className="font-mono text-micro">
          Image {image.occurrence + 1}
          {image.x === null ? '' : ' · at a spot'}
        </span>
      </span>
    </span>
  )
}

/** A write that has not landed: on its way, or failed with the words and a way to try again or let go. */
function Delivery({ item, review }: { item: ReviewItem; review: Review }) {
  const { delivery } = item
  if (!delivery) return null
  if (delivery.state === 'sending')
    return (
      <output className="text-xs text-muted-foreground">{delivery.kind === 'delete' ? 'Deleting…' : 'Sending…'}</output>
    )
  const failed = { create: 'send', edit: 'save', delete: 'delete' }[delivery.kind]
  const letGo = { create: 'Discard', edit: 'Undo', delete: 'Keep' }[delivery.kind]
  return (
    <Alert tone="bad">
      <span className="flex flex-col gap-2">
        <span>
          Could not {failed}: {delivery.error}
        </span>
        <span className="flex gap-2">
          <Button type="button" variant="primary" size="sm" onClick={() => review.retry(delivery.key)}>
            Retry
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => review.dismiss(delivery.key)}>
            {letGo}
          </Button>
        </span>
      </span>
    </Alert>
  )
}

/** The number a mark has on its card and at its place. */
function MarkNumber({ n }: { n: number }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary font-mono text-micro font-semibold text-primary-foreground">
      {n}
    </span>
  )
}

/** What every card of one view shares. */
export interface MarkContext {
  focus: Focus | null
  review: Review
  drafts: Drafts
  numbers: ReadonlyMap<string, number>
  /** the artifact's pictures by hash, for the thumbnail of a comment on a picture */
  sources: ReadonlyMap<string, string>
  onFocus: (item: ReviewItem) => void
}

/**
 * One mark as a card: its number, the words, the state, and below it the answer. The card is a button that brings its
 * place into view and paints it; edit (the owner's own) and delete (any) are its siblings, shown on the open card, on
 * hover and on focus, and work in place. A write that has not landed says so on the card.
 */
function MarkCard({
  item,
  context,
  cardRef,
  style,
  className,
  compact,
  waiting,
}: {
  item: ReviewItem
  context: MarkContext
  /** its place is not known yet: not shown (`[data-mark-waiting]` in styles/index.css) */
  waiting?: boolean
  /** above a narrow document: two lines until it is pressed, or the text would start below the screen */
  compact?: boolean
  cardRef?: Placed['ref']
  style?: Placed['style']
  className?: string
}) {
  const { focus, review, drafts, numbers, sources, onFocus } = context
  const f = useFormat()
  const active = focus?.id === item.id
  const [full, setFull] = useState(false)
  const clamp = active || full ? undefined : compact ? 'line-clamp-2' : 'line-clamp-6'
  const [confirming, setConfirming] = useState(false)
  // the words of an edit in progress live in `drafts` (present = editing), so a layout switch that remounts the card keeps them
  const [draft, setDraft] = useDraft(drafts, `edit:${item.id}`)
  const [opened, setOpened] = useDraft(drafts, `opened:${item.id}`)
  const editing = draft !== undefined
  const card = useRef<HTMLLIElement | null>(null)
  const editBox = useRef<HTMLTextAreaElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const isGeneral = item.path === GLOBAL_PATH
  const mine = item.author === 'owner'
  const state = markState(item)
  // where it was said: the heading above the passage, as the drawing names each card
  const section = isGeneral ? 'Whole artifact' : item.path?.split(' > ').at(-1)
  const n = numbers.get(item.id)
  // a comment that is on its way (or never arrived) has no server id to edit or delete yet
  const stored = !item.id.startsWith('pending:')
  const editable = mine && stored && item.delivery?.state !== 'failed'
  // his old words are quoted only where the text beside the card no longer says them
  const gone = isGeneral ? null : (item.was ?? (item.anchored ? null : item.quote))

  // A click on the passage in the document opens its card here: in view, and for the owner's own comment, in edit mode.
  const tick = active ? focus?.tick : undefined
  const openFromPassage = useEffectEvent((at: number) => {
    card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // a click already answered (the card was built anew by a layout switch) does not reopen an edit that was left
    if (focus?.edit && editable && opened !== String(at)) {
      setOpened(String(at))
      if (!editing) setDraft(item.comment)
    }
  })
  // only a new click on this card's passage reopens it: the comment's own changes must not
  useEffect(() => {
    if (tick !== undefined) openFromPassage(tick)
  }, [tick])
  // the box that opens takes the focus: the edit's words, or Keep when a delete asks first. A card built anew around
  // an edit already open (a layout switch) leaves the focus where he has it.
  const [keptOpen] = useState(editing)
  useEffect(() => {
    if (editing && !keptOpen) editBox.current?.focus({ preventScroll: true })
  }, [editing, keptOpen])
  useEffect(() => {
    if (confirming) keep.current?.focus()
  }, [confirming])

  const leave = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    setConfirming(false)
    setDraft(undefined)
  }
  const attach = (element: HTMLLIElement | null) => {
    card.current = element
    cardRef?.(element)
  }
  // the card's surface is basalt's; which one is open and how it moves is `[data-mark-card]` in styles/index.css
  const frame = (children: React.ReactNode, props: { current?: boolean } = {}) => (
    <Card
      flush
      fill={false}
      className={className}
      render={
        <li
          ref={attach}
          style={style}
          aria-current={props.current ? 'true' : undefined}
          data-annotation={item.id}
          data-mark-card=""
          data-mark-waiting={waiting ? '' : undefined}
        />
      }
    >
      <div
        className={cn(
          'group/item relative flex flex-col gap-2 p-3',
          item.delivery?.state === 'sending' && 'opacity-70',
        )}
      >
        {children}
      </div>
    </Card>
  )

  const top = (
    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      {n === undefined ? null : <MarkNumber n={n} />}
      {mine ? null : <span className="font-semibold text-foreground">The lead</span>}
      <span
        className={cn(
          'line-clamp-2 min-w-0',
          // the edit and delete buttons take the name's place while they show
          stored &&
            !item.delivery &&
            'group-focus-within/item:invisible group-hover/item:invisible pointer-coarse:visible',
          stored && !item.delivery && active && 'invisible',
        )}
        title={f.dateTime(new Date(item.at), 'long')}
      >
        {section}
      </span>
      {item.editedAt ? (
        <span className="whitespace-nowrap" title={f.dateTime(new Date(item.editedAt), 'long')}>
          · edited
        </span>
      ) : null}
      {state ? (
        <Status
          tone={state === 'In the text' ? 'good' : 'neutral'}
          className="ml-auto shrink-0"
          data-testid="mark-state"
        >
          {state}
        </Status>
      ) : null}
    </span>
  )

  if (editing)
    return frame(
      <form
        aria-label="Edit comment"
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const next = draft.trim()
          if (next === '' || next === item.comment) return
          setDraft(undefined)
          review.edit(item.id, next)
        }}
      >
        {top}
        <Textarea
          ref={editBox}
          aria-label="Comment"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={leave}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onKeyDown={leave} onClick={() => setDraft(undefined)}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            onKeyDown={leave}
            disabled={draft.trim() === '' || draft.trim() === item.comment}
          >
            Save
          </Button>
        </div>
      </form>,
    )

  const body = (
    <>
      {top}
      {item.image ? (
        <ImageQuote image={item.image} thumbnail={sources.get(item.image.srcHash)} />
      ) : gone ? (
        <span className={cn('line-clamp-3 rounded-md px-2 py-1.5 text-xs text-muted-foreground', TONE_TINT.neutral)}>
          “{gone}”
        </span>
      ) : null}
      {item.now?.how === 'heading' ? <span className="text-xs text-muted-foreground">About here</span> : null}
      <span className={cn('text-sm leading-5 whitespace-pre-wrap wrap-anywhere', clamp)}>{item.comment}</span>
      {item.disposition?.note ? (
        <span
          className={cn(
            'border-t border-border pt-2 text-sm leading-5 whitespace-pre-wrap text-muted-foreground wrap-anywhere',
            clamp,
          )}
          data-testid="disposition"
        >
          {item.disposition.note}
        </span>
      ) : null}
    </>
  )
  const text = 'flex w-full min-w-0 flex-col gap-2 text-left'
  // only a stored comment takes the focus: it holds the id, and the server's own replaces a `pending:` one when read back
  const clickable = stored && hasPlace(item)

  return frame(
    <>
      {clickable || (compact && stored) ? (
        <Pressable
          type="button"
          data-mark-press=""
          className="w-full"
          onClick={() => (clickable ? onFocus(item) : setFull(!full))}
        >
          <span className={text}>{body}</span>
        </Pressable>
      ) : (
        <div className={text}>{body}</div>
      )}
      {item.delivery ? <Delivery item={item} review={review} /> : null}
      {confirming ? (
        <div className="flex items-center gap-2 text-sm">
          <span className="mr-auto">Delete comment?</span>
          <Button
            ref={keep}
            type="button"
            variant="ghost"
            size="sm"
            onKeyDown={leave}
            onClick={() => setConfirming(false)}
          >
            Keep
          </Button>
          <Button
            type="button"
            variant="danger"
            size="sm"
            onKeyDown={leave}
            onClick={() => {
              setConfirming(false)
              review.remove(item.id)
            }}
          >
            Delete
          </Button>
        </div>
      ) : stored && !item.delivery ? (
        // over the section's name while the card is hovered or has the focus, never over the state; a finger gets them as a
        // line of their own
        <div
          data-shown={active ? '' : undefined}
          className="absolute top-1.5 left-10 flex rounded-md bg-popover opacity-0 transition-opacity group-hover/item:opacity-100 group-focus-within/item:opacity-100 data-shown:opacity-100 pointer-coarse:static pointer-coarse:self-end pointer-coarse:opacity-100"
        >
          {editable ? (
            <Button
              type="button"
              variant="ghost"
              shape="icon"
              size="sm"
              aria-label="Edit comment"
              onClick={() => setDraft(item.comment)}
            >
              <PencilSimpleIcon />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            shape="icon"
            size="sm"
            aria-label="Delete comment"
            onClick={() => setConfirming(true)}
          >
            <TrashIcon />
          </Button>
        </div>
      ) : null}
    </>,
    { current: active },
  )
}

/** A comment on the artifact as a whole: the API wants a quote, so it hangs on the title with the path `global`. */
function GeneralComment({
  detail,
  review,
  drafts,
  focus,
}: {
  detail: ArtifactDetail
  review: Review
  drafts: Drafts
  focus: boolean
}) {
  const [draft, setComment] = useDraft(drafts, 'general')
  const comment = draft ?? ''
  const box = useRef<HTMLTextAreaElement>(null)
  // it was asked for: the next words go into it. A box built anew by a layout switch leaves the focus where it is.
  useEffect(() => {
    if (focus && drafts.get('general') === undefined) box.current?.focus()
  }, [focus, drafts])
  return (
    <form
      aria-label="General comment"
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (comment.trim() === '') return
        review.create({
          revision: detail.revision,
          quote: normalizeQuote(detail.artifact.title),
          path: GLOBAL_PATH,
          comment,
        })
        setComment(undefined)
      }}
    >
      <Textarea
        aria-label="General comment"
        value={comment}
        onChange={(event) => setComment(event.target.value === '' ? undefined : event.target.value)}
        placeholder="A comment on the whole artifact"
        rows={1}
        ref={box}
      />
      {draft === undefined ? null : (
        <Button type="submit" variant="primary" size="sm" className="self-end" disabled={comment.trim() === ''}>
          Add general comment
        </Button>
      )}
    </form>
  )
}

/** The answered marks he has seen, held back at the end of the column; one press shows them at their places. */
function SeenFold({ folded, onUnfold }: { folded: readonly ReviewItem[]; onUnfold: () => void }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="w-full" onClick={onUnfold}>
      {foldWords(folded)}
    </Button>
  )
}

export interface ColumnProps {
  detail: ArtifactDetail
  context: MarkContext
  /** the box for a comment on the whole document is open (asked for from the menu) */
  writing?: boolean
  /** the marks shown, the folded ones not among them */
  items: readonly ReviewItem[]
  folded: readonly ReviewItem[]
  onUnfold: () => void
}

/** The id the general comment's box takes in the stack of the margin: it stands on top, like a comment on the whole. */
const FORM = 'general-form'
/** A card not yet measured. */
const CARD_HEIGHT = 96

/**
 * The margin of a wide document: each mark's card at the height of its place (`tops`, from the column's own top), pushed
 * down where two would touch; the one the owner is on keeps its height. A comment on the whole stands on top, a mark
 * with no place at the end.
 */
export function MarginMarks({
  detail,
  context,
  items,
  folded,
  onUnfold,
  writing,
  tops,
  minHeight,
  drawn,
}: ColumnProps & {
  tops: ReadonlyMap<string, number>
  minHeight?: number
  /** a view drawn from figures: it places nothing, so no card waits for a place */
  drawn: boolean
}) {
  const whole = items.filter((item) => item.path === GLOBAL_PATH)
  const placed = items
    .filter((item) => hasPlace(item) && tops.has(item.id))
    .toSorted(
      (a, b) =>
        (tops.get(a.id) ?? 0) - (tops.get(b.id) ?? 0) ||
        (context.numbers.get(a.id) ?? 0) - (context.numbers.get(b.id) ?? 0),
    )
  // those whose words are gone, or stand where nothing shows them, come last: on top they would push every other down
  const rest = items.filter((item) => item.path !== GLOBAL_PATH && !(hasPlace(item) && tops.has(item.id)))
  const last = Math.max(0, ...placed.map((item) => tops.get(item.id) ?? 0))
  const cards = [...whole, ...placed, ...rest]
  // a card waits out of sight until the page has said where its passage is, after a load as after writing it: shown at
  // once it stands on top or at the column's end and slides from there, and a press on one of its buttons is lost
  const waits = (item: ReviewItem) =>
    !drawn && hasPlace(item) && !tops.has(item.id) && item.delivery?.state !== 'failed'
  const general = writing || context.drafts.get('general') !== undefined
  const wantOf = (item: ReviewItem) =>
    item.path === GLOBAL_PATH ? 0 : hasPlace(item) ? (tops.get(item.id) ?? last) : last
  return (
    <aside aria-label="Comments" className="min-w-0">
      <MarkColumn
        held={context.focus?.id ?? null}
        minHeight={minHeight}
        head={
          general
            ? {
                id: FORM,
                want: 0,
                height: 40,
                render: ({ ref, style, className }) => (
                  <div key={FORM} ref={ref} style={style} className={className} data-stack={FORM}>
                    <GeneralComment
                      detail={detail}
                      review={context.review}
                      drafts={context.drafts}
                      focus={writing === true}
                    />
                  </div>
                ),
              }
            : undefined
        }
        cards={cards.map((item) => ({
          id: item.id,
          want: wantOf(item),
          height: CARD_HEIGHT,
          // a card that was waiting is built anew once placed, so no transition takes it there
          render: ({ ref, style, className }) => (
            <MarkCard
              key={waits(item) ? `${item.id}:waiting` : item.id}
              item={item}
              context={context}
              cardRef={ref}
              style={style}
              className={className}
              waiting={waits(item)}
            />
          ),
        }))}
        tail={folded.length > 0 ? <SeenFold folded={folded} onUnfold={onUnfold} /> : null}
      />
    </aside>
  )
}

/**
 * Above a narrow document: the general comment and every mark no number in the text opens (`tapOpens`); the answered ones
 * with no place wait behind one line, or they would push the document off the screen. The others are numbers in the
 * text, each opening its card from below.
 */
export function TopMarks({
  detail,
  context,
  items,
  folded,
  onUnfold,
  writing,
  tops,
}: ColumnProps & { tops: ReadonlyMap<string, number> | null }) {
  const [shown, setShown] = useState(false)
  const listed = items.filter((item) => !tapOpens(item, tops))
  const gone = listed.filter((item) => !hasPlace(item) && item.path !== GLOBAL_PATH && item.disposition)
  const cards = shown ? listed : listed.filter((item) => !gone.includes(item))
  const unseen = folded.filter((item) => !tapOpens(item, tops))
  const general = writing || context.drafts.get('general') !== undefined
  if (!general && cards.length === 0 && gone.length === 0 && unseen.length === 0) return null
  return (
    <aside aria-label="Comments" className="flex flex-col gap-2 px-4 pt-4">
      {general ? (
        <GeneralComment detail={detail} review={context.review} drafts={context.drafts} focus={writing === true} />
      ) : null}
      {cards.length === 0 ? null : (
        <ul className="flex flex-col gap-2">
          {cards.map((item) => (
            <MarkCard key={item.id} item={item} context={context} className="relative" compact />
          ))}
        </ul>
      )}
      {shown || gone.length === 0 ? null : (
        <Button type="button" variant="ghost" size="sm" className="w-full" onClick={() => setShown(true)}>
          {gone.length} answered on words since changed
        </Button>
      )}
      {unseen.length === 0 ? null : <SeenFold folded={unseen} onUnfold={onUnfold} />}
    </aside>
  )
}

/**
 * The card that opens from below on a narrow document, the passage still in view above it; it steps to the mark before
 * and after by their numbers. It is no modal: the document stays usable.
 */
export function MarkSheet({
  item,
  context,
  steps,
  onStep,
  onClose,
  className,
}: {
  item: ReviewItem
  context: MarkContext
  /** every placed mark, by number */
  steps: readonly ReviewItem[]
  onStep: (next: ReviewItem) => void
  onClose: () => void
  className?: string
}) {
  const at = steps.findIndex((step) => step.id === item.id)
  const previous = steps[at - 1]
  const next = steps[at + 1]
  const sheet = useRef<HTMLDialogElement>(null)
  // claimed in the capture phase: a panel around the card takes Escape on the way up and would close itself instead
  const escape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || isField(event.target)) return
    event.preventDefault()
    onClose()
  })
  useEffect(() => {
    const listen = (event: KeyboardEvent) => escape(event)
    window.addEventListener('keydown', listen, true)
    return () => window.removeEventListener('keydown', listen, true)
  }, [])
  // the passage is scrolled above the card: its own scroll area is left where it was put
  useEffect(() => {
    const area = sheet.current && scrollParentOf(sheet.current)
    if (area) area.style.scrollPaddingBottom = `${sheet.current?.offsetHeight ?? 0}px`
    return () => {
      if (area) area.style.scrollPaddingBottom = ''
    }
  }, [item.id])
  return (
    <dialog
      ref={sheet}
      open
      aria-modal="false"
      aria-label="Comment"
      data-mark-sheet=""
      className={cn(
        'relative z-panel m-0 flex h-auto max-h-96 shrink-0 w-full max-w-none flex-col gap-1 rounded-t-xl border-0 bg-popover p-3 text-foreground shadow-lg',
        className,
      )}
    >
      <div className="flex items-center gap-1">
        <span className="mr-auto pl-1 text-xs text-muted-foreground tabular-nums">
          {at + 1} of {steps.length}
        </span>
        <Button
          type="button"
          variant="ghost"
          shape="icon"
          aria-label="Previous comment"
          disabled={!previous}
          onClick={() => previous && onStep(previous)}
        >
          <CaretLeftIcon />
        </Button>
        <Button
          type="button"
          variant="ghost"
          shape="icon"
          aria-label="Next comment"
          disabled={!next}
          onClick={() => next && onStep(next)}
        >
          <CaretRightIcon />
        </Button>
        <Button type="button" variant="ghost" shape="icon" aria-label="Close comment" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <ScrollArea className="max-h-72">
        <ul className="pt-3">
          <MarkCard key={item.id} item={item} context={context} className="relative" />
        </ul>
      </ScrollArea>
    </dialog>
  )
}
