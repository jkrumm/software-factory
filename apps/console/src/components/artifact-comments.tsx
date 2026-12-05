import { useFormat } from 'basalt-ui'
import { ChatCircleTextIcon, ImageIcon, PencilSimpleIcon, TrashIcon } from '@phosphor-icons/react'
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { ArtifactDetail } from '@software-factory/contract'
import { Ago } from '@/components/issue/ago'
import { Fold } from '@/components/kit/fold'
import { Lozenge } from '@/components/kit/lozenge'
import { TONE_TINT } from '@/components/kit/tone'
import { paneControls } from '@/components/artifact-panes'
import { Section } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Textarea } from 'basalt-ui/ui/textarea'
import {
  DISPOSITION_TONE,
  DISPOSITION_WORDS,
  displayPath,
  firstH1,
  GLOBAL_PATH,
  normalizeQuote,
  type PaintAnchor,
  splitByRevision,
} from '@/lib/artifact'
import { type Drafts, useDraft } from '@/lib/drafts'
import type { Review, ReviewItem } from '@/lib/review'
import { cn } from 'basalt-ui/core/cn'

/** The comment the owner is on: which card is open and which passage to bring into view (`tick` repeats a click). */
export interface Focus extends PaintAnchor {
  id: string
  tick: number
  /** the passage is scrolled to (a click on the card); a click on the passage itself is already there */
  scroll: boolean
  /** the card opens for editing (a click on the passage, the owner's own comment) */
  edit: boolean
  /** a comment on a picture: its viewer opens on it when it marks a spot */
  image?: { spot: boolean }
}

/** What a comment on a picture quotes: the picture's thumbnail (where the page can show it), its label and its place. */
function ImageQuote({ image, thumbnail }: { image: NonNullable<ReviewItem['image']>; thumbnail?: string }) {
  const [failed, setFailed] = useState(false)
  const frame = 'h-12 w-18 shrink-0 rounded-sm border border-border'
  return (
    <span className={cn('flex items-center gap-2.5 rounded-md p-1.5 text-xs text-muted-foreground', TONE_TINT.neutral)}>
      {thumbnail && !failed ? (
        <img
          src={thumbnail}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className={cn(frame, 'bg-background object-cover')}
        />
      ) : (
        <span aria-hidden="true" className={cn(frame, 'flex items-center justify-center bg-background')}>
          <ImageIcon className="size-5" />
        </span>
      )}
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

/**
 * One comment as a card: who and when, the passage it quotes, the comment, where in the document. The card is a button
 * that brings its passage into view and paints it; edit (the owner's own) and delete (any) are its siblings, shown on
 * the open card, on hover and on focus, and work in place. A write that has not landed says so on the card.
 */
function AnnotationItem({
  item,
  active,
  focus,
  review,
  drafts,
  now,
  names,
  mark,
  thumbnail,
  onFocus,
}: {
  item: ReviewItem
  active: boolean
  focus: Focus | null
  review: Review
  drafts: Drafts
  now: number
  /** the document's own names, left off the front of the heading path */
  names: readonly string[]
  /** what became of a comment from an earlier revision */
  mark?: 'carried' | 'resolved by revision'
  /** the source of the picture a comment on a picture hangs on, where the page can load it */
  thumbnail?: string
  onFocus?: (item: ReviewItem) => void
}) {
  const f = useFormat()
  const [confirming, setConfirming] = useState(false)
  // the words of an edit in progress live in `drafts` (present = editing), so a layout switch that remounts the card keeps them
  const [draft, setDraft] = useDraft(drafts, `edit:${item.id}`)
  const [opened, setOpened] = useDraft(drafts, `opened:${item.id}`)
  const editing = draft !== undefined
  const card = useRef<HTMLLIElement>(null)
  const editBox = useRef<HTMLTextAreaElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const isGeneral = item.path === GLOBAL_PATH
  const mine = item.author === 'owner'
  // a comment that is on its way (or never arrived) has no server id to edit or delete yet
  const stored = !item.id.startsWith('pending:')
  const editable = mine && stored && item.delivery?.state !== 'failed'
  const path = item.path && !isGeneral ? displayPath(item.path, names) : ''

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
  // the box that opens takes the focus: the edit's words, or Keep when a delete asks first
  useEffect(() => {
    if (editing) editBox.current?.focus()
  }, [editing])
  useEffect(() => {
    if (confirming) keep.current?.focus()
  }, [confirming])

  const leave = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    setConfirming(false)
    setDraft(undefined)
  }
  const surface = cn(
    'group/item relative flex flex-col gap-2 rounded-lg bg-background p-3 transition-shadow',
    active && 'bg-muted shadow-sm',
    item.delivery?.state === 'sending' && 'opacity-70',
  )

  const who = (
    <span className="flex items-center gap-2 pr-16">
      <span
        aria-hidden="true"
        className={cn(
          'flex size-5 shrink-0 items-center justify-center rounded-full text-micro font-semibold text-muted-foreground',
          TONE_TINT.neutral,
        )}
      >
        {mine ? 'Y' : 'L'}
      </span>
      <span className="text-sm font-semibold">{mine ? 'You' : 'The lead'}</span>
      <Ago iso={item.at} now={now} className="font-mono text-xs whitespace-nowrap text-muted-foreground" />
      {item.editedAt ? (
        <span
          className="text-xs whitespace-nowrap text-muted-foreground"
          title={f.dateTime(new Date(item.editedAt), 'long')}
        >
          · edited
        </span>
      ) : null}
    </span>
  )

  if (editing)
    return (
      <li ref={card} className={surface} data-annotation={item.id}>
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
          {who}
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
        </form>
      </li>
    )

  const body = (
    <>
      {who}
      {isGeneral ? null : item.image ? (
        <ImageQuote image={item.image} thumbnail={thumbnail} />
      ) : (
        <span className={cn('line-clamp-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground', TONE_TINT.neutral)}>
          “{item.quote}”
        </span>
      )}
      <span className="text-sm leading-5 whitespace-pre-wrap wrap-anywhere">{item.comment}</span>
      {item.disposition ? (
        <span className="flex flex-col gap-1 border-l-2 border-border pl-2" data-testid="disposition">
          <span className="flex items-center gap-2">
            <Lozenge tone={DISPOSITION_TONE[item.disposition.disposition]}>
              {DISPOSITION_WORDS[item.disposition.disposition]}
            </Lozenge>
            <Ago iso={item.disposition.at} now={now} className="font-mono text-xs text-muted-foreground" />
          </span>
          {item.disposition.note ? (
            <span className="text-sm leading-5 whitespace-pre-wrap wrap-anywhere">{item.disposition.note}</span>
          ) : null}
        </span>
      ) : null}
      {mark || path || isGeneral ? (
        <span className="flex min-w-0 items-center gap-2 font-mono text-micro text-muted-foreground">
          {mark ? <span className="shrink-0 rounded-sm px-1.5 py-0.5 font-sans text-xs">{mark}</span> : null}
          <span className="truncate" title={path || undefined}>
            {isGeneral ? 'On the whole artifact' : path}
          </span>
        </span>
      ) : null}
    </>
  )
  const text = 'flex w-full min-w-0 flex-col gap-2 text-left'
  // only a stored comment takes the focus: it holds the id, and the server's own replaces a `pending:` one when read back
  const clickable = onFocus && stored && item.anchored && !isGeneral

  return (
    <li ref={card} className={surface} aria-current={active ? 'true' : undefined} data-annotation={item.id}>
      {clickable ? (
        <Pressable type="button" className="w-full" onClick={() => onFocus(item)}>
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
        <div
          data-shown={active ? '' : undefined}
          className="absolute top-2.5 right-2 flex opacity-0 transition-opacity group-hover/item:opacity-100 group-focus-within/item:opacity-100 pointer-coarse:opacity-100 data-shown:opacity-100"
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
    </li>
  )
}

function Group({
  title,
  items,
  heading,
  focus,
  review,
  drafts,
  now,
  names,
  marks,
  sources,
  onFocus,
}: {
  title: string
  items: readonly ReviewItem[]
  /** the group's heading shows only where there is more than one group to tell apart */
  heading: boolean
  focus: Focus | null
  review: Review
  drafts: Drafts
  now: number
  names: readonly string[]
  marks?: boolean
  sources: ReadonlyMap<string, string>
  onFocus?: (item: ReviewItem) => void
}) {
  if (items.length === 0) return null
  const list = (
    <ul className="flex flex-col gap-2">
      {items.map((item) => (
        <AnnotationItem
          key={item.id}
          item={item}
          active={focus?.id === item.id}
          focus={focus}
          review={review}
          drafts={drafts}
          now={now}
          names={names}
          mark={marks ? (item.anchored || item.path === GLOBAL_PATH ? 'carried' : 'resolved by revision') : undefined}
          thumbnail={item.image ? sources.get(item.image.srcHash) : undefined}
          onFocus={onFocus}
        />
      ))}
    </ul>
  )
  // a lone group needs no title on screen: its region keeps the name
  return heading ? (
    <Section title={title} headingLevel={3}>
      {list}
    </Section>
  ) : (
    <section aria-label={title} className="flex flex-col gap-2">
      {list}
    </section>
  )
}

/** A comment on the artifact as a whole: the API wants a quote, so it hangs on the title with the path `global`. */
function GeneralComment({ detail, review, drafts }: { detail: ArtifactDetail; review: Review; drafts: Drafts }) {
  const [draft, setComment] = useDraft(drafts, 'general')
  const comment = draft ?? ''
  return (
    <form
      aria-label="General comment"
      className="flex flex-col gap-2 pb-3"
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
        rows={2}
      />
      <Button type="submit" variant="primary" size="sm" className="self-end" disabled={comment.trim() === ''}>
        Add general comment
      </Button>
    </form>
  )
}

/**
 * The comments column: the revision shown's comments in their groups, scrolling on their own, the comments of other
 * revisions folded away below (each says whether its passage is still in the text), the general comment at the foot.
 */
export function Annotations({
  detail,
  items,
  review,
  drafts,
  focus,
  now,
  sources,
  onFocus,
  scrollId,
  action,
}: {
  detail: ArtifactDetail
  items: readonly ReviewItem[]
  review: Review
  /** the words still being written (an edit, the general comment), kept when the pane is built anew */
  drafts: Drafts
  focus: Focus | null
  now: number
  /** the artifact's pictures by hash, for the thumbnail of a comment on a picture */
  sources: ReadonlyMap<string, string>
  onFocus: (item: ReviewItem) => void
  /** names the pane's scroller for `scroll-keep.ts` and the router; only the page's own pane has one (a peek stacks) */
  scrollId?: string
  /** the pane's own control (fold it away), at the end of its header */
  action?: ReactNode
}) {
  const { current, previous, later } = splitByRevision(items, detail.revision)
  const general = current.filter((i) => i.path === GLOBAL_PATH)
  const onText = current.filter((i) => i.path !== GLOBAL_PATH)
  const several = general.length > 0 && onText.length > 0
  const names = [
    detail.artifact.title,
    ...(detail.artifact.format === 'markdown' ? [firstH1(detail.content) ?? ''] : []),
  ]
  const shared = { focus, review, drafts, now, names, sources }
  const [opened, setOpened] = useState({ previous: false, later: false })
  const [seen, setSeen] = useState<string | null>(null)
  // a click on the passage of a carried comment opens its card, so the fold it is in opens with it
  const focusedIn =
    focus === null
      ? null
      : previous.some((i) => i.id === focus.id)
        ? 'previous'
        : later.some((i) => i.id === focus.id)
          ? 'later'
          : null
  // set while rendering, not in an effect: the fold is open in the same paint that brings the card into view
  const arrived = focusedIn === null ? null : `${focusedIn}:${focus?.tick}`
  if (arrived !== seen) {
    setSeen(arrived)
    if (focusedIn) setOpened((was) => ({ ...was, [focusedIn]: true }))
  }
  const folded = (which: 'previous' | 'later', title: string, list: readonly ReviewItem[]) =>
    list.length === 0 ? null : (
      <Fold
        key={which}
        title={title}
        count={list.length}
        open={opened[which]}
        onOpenChange={(open) => setOpened((was) => ({ ...was, [which]: open }))}
      >
        <Group title={title} items={list} heading={false} marks onFocus={onFocus} {...shared} />
      </Fold>
    )
  const body = (
    <div className="flex flex-col gap-5 pb-4">
      {current.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg bg-background px-4 py-8 text-center text-sm text-muted-foreground">
          <ChatCircleTextIcon aria-hidden="true" className="size-6" />
          <p>No comments yet.</p>
        </div>
      ) : null}
      <Group title="General" items={general} heading={several} {...shared} />
      <Group title="On the text" items={onText} heading={several} onFocus={onFocus} {...shared} />
      {folded('previous', 'Previous revision', previous)}
      {folded('later', 'Later revision', later)}
    </div>
  )
  return (
    // a grid of one row stretches the Section to the pane's height, so the list scrolls between the title and the box
    <div className="grid min-h-0 flex-1 grid-rows-1 px-4 pt-4">
      <Section title="Comments" summary={String(current.length)} controls={paneControls(action)}>
        <p className="text-xs text-muted-foreground">Select text in the artifact to comment on it.</p>
        {scrollId === undefined ? (
          body
        ) : (
          <div className="min-h-0 flex-1">
            <ScrollArea
              aria-label="Comments of this revision"
              data-scroll-restoration-id={scrollId}
              className="max-h-full"
            >
              {body}
            </ScrollArea>
          </div>
        )}
        <GeneralComment detail={detail} review={review} drafts={drafts} />
      </Section>
    </div>
  )
}
