import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ArtifactDetail } from '@software-factory/contract'
import { Ago } from '@/components/issue/ago'
import { Lozenge } from '@/components/kit/lozenge'
import { TONE_TINT, type Tone } from '@/components/kit/tone'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { Textarea } from 'basalt-ui/ui/textarea'
import { VerdictButton } from '@/components/verdict-button'
import { postVerdict } from '@/lib/api'
import { refreshOwnerReads } from '@/lib/needs'
import { type Drafts, useDraft } from '@/lib/drafts'
import { VERDICT_CHOICES, VERDICT_CONSEQUENCES, VERDICT_WORDS } from '@/lib/artifact'
import type { Review } from '@/lib/review'
import { cn } from 'basalt-ui/core/cn'
import type { Selected } from '@/components/artifact-content'

/** Refetches the artifact's queries after a write; the stream does the same for every other screen. */
function useWrite<V>(id: string, send: (value: V) => Promise<unknown>, done?: () => void) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: send,
    onSuccess: async () => {
      // a verdict settles what waits on him
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['artifact', id] }), refreshOwnerReads(queryClient)])
      done?.()
    },
  })
}

function Failure({ error, what = 'save' }: { error: Error | null; what?: string }) {
  if (!error) return null
  return (
    <Alert tone="bad">
      Could not {what}: {error.message}
    </Alert>
  )
}

/** A selection as the place a popover hangs from: a Markdown passage's live range, or the rect a frame reported. */
function anchorOf(selected: Selected) {
  const { range, rect } = selected
  if (range)
    return {
      getBoundingClientRect: () => range.getBoundingClientRect(),
      contextElement: range.startContainer.parentElement ?? undefined,
    }
  return { getBoundingClientRect: () => new DOMRect(rect.left, rect.top, 0, rect.bottom - rect.top) }
}

/**
 * The comment box for a selection, a popover anchored to the passage: just below it (above when there is no room), on
 * its left edge, kept inside the viewport and following the passage when its column scrolls, on a phone too. Escape
 * closes it; a press outside keeps it, so the reader can look up the comments while writing.
 */
export function Composer({
  review,
  revision,
  selected,
  thumbnail,
  onDone,
}: {
  review: Review
  revision: number
  selected: Selected
  /** the picture a comment on a picture is about, where the page can load it */
  thumbnail?: string
  onDone: () => void
}) {
  const [comment, setComment] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  // open from its first render, the popover looks for `initialFocus` before it is shown: the box takes the focus a frame on
  useEffect(() => {
    const frame = requestAnimationFrame(() => box.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [])
  // a new selection of the same words elsewhere keeps the box (its key) but moves it to the new place
  const anchor = useMemo(() => anchorOf(selected), [selected])
  const label = selected.image ? 'Comment on the picture' : 'Comment on the selection'
  return (
    <Popover
      open
      present="popup"
      onOpenChange={(open, details) => {
        if (!open && details.reason !== 'outside-press' && details.reason !== 'focus-out') onDone()
      }}
    >
      <PopoverContent
        aria-label={label}
        anchor={anchor}
        side="bottom"
        align="start"
        sideOffset={8}
        initialFocus={box}
        className="w-88"
      >
        <form
          aria-label={label}
          className="flex flex-col gap-2.5"
          onSubmit={(event) => {
            event.preventDefault()
            if (comment.trim() === '') return
            // the comment is in the list and painted in the document at once; the write goes on in the background
            review.create({
              revision,
              quote: selected.quote,
              ...(selected.path ? { path: selected.path } : {}),
              ...(selected.image ? { image: selected.image } : {}),
              ...(selected.occurrence === undefined
                ? {}
                : { occurrence: selected.occurrence, prefix: selected.prefix, suffix: selected.suffix }),
              comment,
            })
            onDone()
          }}
        >
          <p
            className={cn(
              'flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground',
              TONE_TINT.neutral,
            )}
          >
            {thumbnail ? (
              <img
                src={thumbnail}
                alt=""
                referrerPolicy="no-referrer"
                className="h-10 w-14 shrink-0 rounded-sm border border-border bg-background object-cover"
              />
            ) : null}
            <span className="line-clamp-2">{selected.image ? selected.quote : `“${selected.quote}”`}</span>
          </p>
          <Textarea
            ref={box}
            aria-label="Comment"
            rows={3}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            placeholder="Your comment"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onDone}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={comment.trim() === ''}>
              Add comment
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

const VERDICT_TONE: Record<keyof typeof VERDICT_WORDS, Tone> = {
  looks_good: 'good',
  with_notes: 'good',
  changes: 'warn',
  no_longer_applies: 'neutral',
}

const verdictOwnerWords = (by: 'owner' | 'factory' | 'orchestrator'): string =>
  by === 'factory' ? "The factory's verdict" : by === 'orchestrator' ? "Your delegate's verdict" : 'Your verdict'

/**
 * The owner's verdict on the revision shown, in the page header: the three words and an optional note behind one button;
 * once given, the verdict as a Lozenge with its note and time behind it.
 */
export function VerdictControl({ detail, now, drafts }: { detail: ArtifactDetail; now: number; drafts: Drafts }) {
  const given = detail.verdicts.find((verdict) => verdict.revision === detail.revision)
  // the form is kept above the pane that holds it: a layout switch builds the pane anew, and the form stays open as it was
  const [chosen, setChoice] = useDraft(drafts, `verdict-choice:${detail.revision}`)
  const choice = VERDICT_CHOICES.find((verdict) => verdict === chosen) ?? null
  const [written, setNote] = useDraft(drafts, `verdict-note:${detail.revision}`)
  const note = written ?? ''
  const [shown, setShown] = useDraft(drafts, `verdict-open:${detail.revision}`)
  const write = useWrite(detail.artifact.id, (verdict: keyof typeof VERDICT_WORDS) =>
    postVerdict(detail.artifact.id, {
      verdict,
      revision: detail.revision,
      ...(note.trim() ? { note: note.trim() } : {}),
    }),
  )

  const verdictForm = (label: string) => (
    <Popover
      open={shown !== undefined}
      onOpenChange={(open, details) => {
        // a layout switch focuses the edit it builds anew, out of nowhere: he has not left the form
        if (!open && details.reason === 'focus-out' && !(details.event as FocusEvent).relatedTarget) return
        setShown(open ? '' : undefined)
      }}
    >
      <PopoverTrigger render={<Button type="button" variant="primary" size="sm" />}>{label}</PopoverTrigger>
      <PopoverContent aria-label={label} align="end" className="w-96">
        <div className="flex flex-col gap-3">
          <fieldset aria-label="Verdict" className="flex flex-col gap-2.5">
            {VERDICT_CHOICES.map((verdict) => (
              <VerdictButton
                key={verdict}
                id={`verdict-${verdict}`}
                consequence={VERDICT_CONSEQUENCES[verdict]}
                type="button"
                size="sm"
                variant={choice === verdict ? 'primary' : 'secondary'}
                aria-pressed={choice === verdict}
                onClick={() => setChoice(verdict)}
              >
                {VERDICT_WORDS[verdict]}
              </VerdictButton>
            ))}
          </fieldset>
          <Textarea
            aria-label="Verdict note"
            rows={3}
            value={note}
            onChange={(event) => setNote(event.target.value === '' ? undefined : event.target.value)}
            placeholder="A note for the lead (needed for Changes)"
          />
          <Failure error={write.error} />
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={choice === null || write.isPending || (choice === 'changes' && !note.trim())}
            onClick={() => choice && write.mutate(choice)}
          >
            Send verdict
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )

  if (given) {
    return (
      <div className="inline-flex flex-wrap items-center gap-3">
        <Popover>
          <PopoverTrigger
            aria-label={verdictOwnerWords(given.by)}
            render={<Button type="button" variant="ghost" size="sm" />}
          >
            <Lozenge tone={VERDICT_TONE[given.verdict]}>{VERDICT_WORDS[given.verdict]}</Lozenge>
            {given.by === 'factory' ? <Lozenge tone="neutral">By the factory</Lozenge> : null}
            {given.by === 'orchestrator' ? <Lozenge tone="neutral">By your delegate</Lozenge> : null}
            {given.relayedBy ? <Lozenge tone="neutral">Relayed by your delegate</Lozenge> : null}
            <Ago iso={given.at} now={now} className="font-mono" />
          </PopoverTrigger>
          <PopoverContent aria-label={verdictOwnerWords(given.by)} align="end">
            <div className="flex flex-col gap-1">
              <p className="font-heading font-semibold">{verdictOwnerWords(given.by)}</p>
              <p>{VERDICT_WORDS[given.verdict]}</p>
              {given.by === 'factory' ? (
                <p className="text-xs text-muted-foreground">
                  The factory gave this for you (no answer in time, a settle by rule or a withdrawal). It is not your
                  verdict.
                </p>
              ) : null}
              {given.by === 'orchestrator' ? (
                <p className="text-xs text-muted-foreground">
                  Your delegate gave this for you. Reopen it with your own verdict, and the lead hears so.
                </p>
              ) : null}
              {given.relayedBy ? (
                <p className="text-xs text-muted-foreground">
                  Your delegate recorded this on your word. Reopen it if it is not what you said.
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">{VERDICT_CONSEQUENCES[given.verdict]}</p>
              <p className="text-muted-foreground">{given.note ?? 'No note.'}</p>
            </div>
          </PopoverContent>
        </Popover>
        {given.by === 'orchestrator' || given.relayedBy ? verdictForm('Reopen') : null}{' '}
      </div>
    )
  }
  const latest = detail.artifact.revisions.at(-1)?.n
  if (latest !== undefined && detail.revision !== latest) {
    return <span className="text-xs text-muted-foreground">A verdict is given on the latest revision ({latest}).</span>
  }
  return verdictForm('Give your verdict')
}
