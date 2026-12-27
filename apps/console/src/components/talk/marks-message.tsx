import type { MarkView, ThreadState } from '@software-factory/contract'
import { ImageIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { Badge } from 'basalt-ui/ui/badge'
import { Button } from 'basalt-ui/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { Status } from 'basalt-ui/ui/status'
import { useState, type ReactNode } from 'react'
import { CropFigure } from '@/components/marks/marks-list'
import { cropsOf } from '@/lib/marks'
import { inSentOrder, markStand, MARKS_IN_TALK, openFirst } from '@/lib/result'
import { useTalkMarks } from '@/queries/threads'

/**
 * His marks as the chat draws them, in the talk and on the Result tab: the crop before, his comment and where it stands;
 * answered, the note and the crop after beside the one before.
 */

export interface Numbered {
  mark: MarkView
  n: number
}

type MessageState = ThreadState | null | undefined

/** The answer's words and the crops, before then after. */
function Body({ mark }: { mark: MarkView }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {mark.disposition !== null && mark.note ? (
        <p className="text-sm wrap-anywhere text-muted-foreground" data-testid="mark-note">
          {mark.note}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap gap-3">
        {cropsOf(mark).map((crop) => (
          <CropFigure key={crop.side} crop={crop} plain />
        ))}
      </div>
    </div>
  )
}

function Words({ item: { mark, n }, message }: { item: Numbered; message: MessageState }) {
  const stand = <Status tone={mark.disposition === 'applied' ? 'good' : 'neutral'}>{markStand(mark, message)}</Status>
  return (
    <span className="flex w-full min-w-0 flex-1 flex-wrap items-baseline gap-x-2 text-left">
      {/* too narrow for his words beside the state: the state takes its own line */}
      <span className="flex min-w-0 flex-1 basis-72 items-baseline gap-2">
        <Badge tone="accent">{`${n}`}</Badge>
        <span className="min-w-0 text-sm font-medium wrap-anywhere">{mark.comment}</span>
      </span>
      <span className="shrink-0 text-xs" data-testid="mark-stand">
        {mark.issue !== null && mark.disposition === null && !mark.lost ? (
          <Link
            to="/issues/$id"
            params={{ id: String(mark.issue) }}
            className="inline-flex min-h-6 items-center underline underline-offset-2"
          >
            {stand}
          </Link>
        ) : (
          stand
        )}
      </span>
    </span>
  )
}

/** One mark. An answered one folds to its comment and state where `folds`. */
function Mark({ item, message, folds }: { item: Numbered; message: MessageState; folds: boolean }) {
  const { mark } = item
  return (
    <li className="flex min-w-0 flex-col gap-2" data-testid="talk-mark" data-mark={mark.id}>
      {folds && mark.disposition !== null ? (
        <Collapsible>
          {/* the label takes the whole row, so every state stands in one column at the right */}
          <CollapsibleTrigger variant="row" className="[&>span:first-child]:grow">
            <Words item={item} message={message} />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Body mark={mark} />
          </CollapsibleContent>
        </Collapsible>
      ) : (
        // the inset of the folding row above and below, so the numbers stand in one column
        <div className="flex min-w-0 flex-col gap-2 px-2">
          <Words item={item} message={message} />
          <Body mark={mark} />
        </div>
      )}
    </li>
  )
}

/** A list of marks; `limit` draws that many, then "n more". */
export function MarkList({
  items,
  messageState,
  folds = false,
  limit,
}: {
  items: readonly Numbered[]
  /** where a mark's message stands */
  messageState: (mark: MarkView) => MessageState
  folds?: boolean
  limit?: number
}) {
  const [all, setAll] = useState(false)
  const shown = limit === undefined || all ? items : items.slice(0, limit)
  const more = items.length - shown.length
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ul className="flex min-w-0 flex-col gap-4">
        {shown.map((item) => (
          <Mark key={item.mark.id} item={item} message={messageState(item.mark)} folds={folds} />
        ))}
      </ul>
      {more > 0 ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll(true)}>
          {more} more
        </Button>
      ) : null}
    </div>
  )
}

/** A marks message of the talk; `fallback` is its words, drawn while its record is not at hand. */
export function MarksMessage({
  message,
  state,
  fallback,
  subject,
}: {
  /** the number of the chat message: a passed or split copy carries its marks under its own */
  message: number
  state: ThreadState | null
  fallback: ReactNode
  /** the shipped result these marks are on, and what opens it; null: none of the chat's */
  subject: (marks: readonly MarkView[]) => { title: string; open: () => void } | null
}) {
  const query = useTalkMarks({ message })
  const marks = inSentOrder(query.data?.marks ?? [])
  if (marks.length === 0)
    return (
      <>
        {fallback}
        {query.isError ? <p className="text-sm text-muted-foreground">The marks could not be read.</p> : null}
      </>
    )
  const items = openFirst(marks.map((mark, index) => ({ mark, n: index + 1 })))
  const on = subject(marks)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {on ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={on.open}>
          <ImageIcon />
          {on.title}
        </Button>
      ) : null}
      <MarkList items={items} messageState={() => state} limit={MARKS_IN_TALK} />
    </div>
  )
}
