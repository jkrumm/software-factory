import type { ArtifactChanges } from '@software-factory/contract'
import { CaretLeftIcon, CaretRightIcon } from '@phosphor-icons/react'
import { useHotkey } from 'basalt-ui/shell'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { beforeLine } from '@/lib/document-changes'
import { format as formats } from '@/lib/format'
import type { ReviewItem } from '@/lib/review'

const counted = (n: number): string => `${formats.number(n)} ${n === 1 ? 'change' : 'changes'}`

const BAR = 'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-background px-4 py-2 text-sm'

/** "A newer version, 3 changes", above a text that stays as he is reading it. */
export function NewerVersion({ changes, onShow }: { changes: ArtifactChanges | undefined; onShow: () => void }) {
  const what = changes?.rewritten
    ? ', rewritten'
    : changes && changes.changes.length > 0
      ? `, ${counted(changes.changes.length)}`
      : ''
  return (
    <output data-shot="newer-version" className={BAR}>
      <span>A newer version{what}</span>
      <Button type="button" variant="secondary" size="sm" onClick={onShow}>
        Show
      </Button>
    </output>
  )
}

/** "1 of 8 changes" with arrows (N and P), and the old words of the step where the text does not hold them. */
export function ChangeSteps({
  changes,
  format,
  at,
  onStep,
  plain,
  onPlain,
}: {
  changes: ArtifactChanges
  format: string
  /** the change stepped to, 0-based; null before the first step */
  at: number | null
  onStep: (next: number) => void
  plain: boolean
  onPlain: (plain: boolean) => void
}) {
  const total = changes.changes.length
  // the first step goes to the change the count already names
  const next = () => {
    if (!plain) onStep(at === null ? 0 : (at + 1) % total)
  }
  const previous = () => {
    if (!plain) onStep(at === null ? total - 1 : (at + total - 1) % total)
  }
  // before the shell's `n` (New chat), which the same press must not reach while there is a change to step to
  useHotkey('N', next, { capture: true, enabled: !plain })
  useHotkey('P', previous, { enabled: !plain })
  const current = changes.changes[at ?? 0]
  const before = current ? beforeLine(current, format) : null
  return (
    <div data-shot="change-steps" className={BAR}>
      {plain ? (
        <span className="text-muted-foreground">{counted(total)} since you last had this open</span>
      ) : (
        <nav aria-label="Changes" className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="sm" shape="icon" aria-label="Previous change" onClick={previous}>
            <CaretLeftIcon aria-hidden="true" className="size-4" />
          </Button>
          <span aria-live="polite" className="tabular-nums">
            {formats.number((at ?? 0) + 1)} of {counted(total)}
          </span>
          <Button type="button" variant="ghost" size="sm" shape="icon" aria-label="Next change" onClick={next}>
            <CaretRightIcon aria-hidden="true" className="size-4" />
          </Button>
        </nav>
      )}
      <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => onPlain(!plain)}>
        {plain ? 'Show the changes' : 'Show it plain'}
      </Button>
      {before && !plain ? (
        <p data-shot="change-before" className="line-clamp-3 w-full text-muted-foreground" aria-live="polite">
          {before}
        </p>
      ) : null}
    </div>
  )
}

/** One heading to a line: a heading holds its own commas. */
function Headings({ title, headings, className }: { title: string; headings: readonly string[]; className?: string }) {
  return (
    <div className={className}>
      <p>{title}:</p>
      <ul aria-label={title} className="list-disc pl-5">
        {headings.map((heading, at) => (
          // by place: two headings may read the same
          <li key={at}>{heading}</li>
        ))}
      </ul>
    </div>
  )
}

/** More than half is new: no marks, the headings that are new or gone, and where each of his comments is answered. */
export function Rewritten({
  changes,
  since,
  comments,
  onShow,
}: {
  changes: ArtifactChanges
  /** when the revision he had open was written */
  since: string | undefined
  comments: readonly ReviewItem[]
  onShow: (item: ReviewItem) => void
}) {
  const { added, removed } = changes.headings
  return (
    <div data-shot="rewritten" className="shrink-0 border-b text-sm">
      <ScrollArea aria-label="What the rewrite changed" className="max-h-56">
        <div className="grid gap-2 px-4 py-3">
          <p className="font-semibold">Rewritten{since ? ` since ${formats.date(Date.parse(since), 'day')}` : ''}</p>
          {added.length > 0 ? <Headings title="New headings" headings={added} /> : null}
          {removed.length > 0 ? <Headings title="Gone" headings={removed} className="text-muted-foreground" /> : null}
          {comments.length > 0 ? (
            <ul aria-label="Your comments" className="grid gap-1">
              {comments.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate">{item.comment}</span>
                  {item.anchored ? (
                    <Button type="button" variant="ghost" size="sm" onClick={() => onShow(item)}>
                      {item.disposition ? 'See the answer' : 'Show where'}
                    </Button>
                  ) : (
                    <span className="text-muted-foreground">Its passage is gone</span>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </ScrollArea>
    </div>
  )
}
