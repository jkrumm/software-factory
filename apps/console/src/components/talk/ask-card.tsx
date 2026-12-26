import type { ThreadView } from '@software-factory/contract'
import { Markdown } from 'basalt-ui/content'
import { cn } from 'basalt-ui/core/cn'
import { Prose } from 'basalt-ui/page'
import { Pressable } from 'basalt-ui/ui/button'
import { useEffect, useRef } from 'react'
import type { Asked } from '@/lib/talk'

type Message = ThreadView['messages'][number]

/** What the page does with a question: answers it, and hears whether the newest open one is in sight. */
export interface Asking {
  asked: ReadonlyMap<number, Asked>
  /** the newest open question's number; null with none */
  newest: number | null
  onPick: (question: number, answer: string) => void
  onInSight: (question: number, inSight: boolean) => void
}

/** Reports whether the element is in sight; gone from the page is out of sight. */
function useInSight(watch: boolean, report: (inSight: boolean) => void) {
  const element = useRef<HTMLDivElement>(null)
  const teller = useRef(report)
  useEffect(() => {
    teller.current = report
  })
  useEffect(() => {
    const node = element.current
    if (!watch || !node) return
    const seen = new IntersectionObserver(([entry]) => teller.current(entry?.isIntersecting ?? false))
    seen.observe(node)
    return () => {
      seen.disconnect()
      teller.current(false)
    }
  }, [watch])
  return element
}

/** A question of the agent with its answers to tap, each with its number and what it means. */
export function AskCard({ message, asking }: { message: Message; asking: Asking }) {
  const state = asking.asked.get(message.n)
  const open = state?.open ?? false
  const element = useInSight(asking.newest === message.n, (inSight) => asking.onInSight(message.n, inSight))
  return (
    <div
      ref={element}
      // oxlint-disable-next-line basalt/tw-off-law -- the drawing's card with a ring while the question is open, which Card cannot wear; no basalt-ui gap
      className={cn('flex w-full min-w-0 flex-col gap-1.5 rounded-card bg-muted p-3', open && 'ring-1 ring-ring')}
      data-testid="talk-ask"
      data-open={open}
    >
      <div className="min-w-0 pb-1 font-semibold wrap-anywhere">
        <Prose density="chat" measure={false}>
          <Markdown contentTrust="untrusted">{message.text}</Markdown>
        </Prose>
      </div>
      {message.options?.map((option, index) => {
        const picked = state?.picked === option.answer
        return (
          <Pressable
            key={option.answer}
            className="w-full rounded-ctrl"
            disabled={!open}
            aria-pressed={picked}
            onClick={() => asking.onPick(message.n, option.answer)}
          >
            <span
              className={cn(
                'flex min-h-11 w-full min-w-0 items-start gap-3 rounded-ctrl bg-popover px-3 py-2.5 text-left',
                // oxlint-disable-next-line basalt/tw-off-law -- the answer he tapped wears the drawing's ring; no basalt-ui gap
                picked && 'ring-1 ring-ring',
              )}
            >
              <span
                className={cn(
                  'grid size-5 shrink-0 place-items-center rounded-chip bg-muted font-mono text-xs',
                  !open && !picked && 'opacity-50',
                )}
              >
                {index + 1}
              </span>
              <span className={cn('min-w-0 wrap-anywhere', !open && !picked && 'opacity-50')}>
                <span className="block font-medium">{option.answer}</span>
                <span className="block text-sm text-muted-foreground">{option.means}</span>
              </span>
            </span>
          </Pressable>
        )
      })}
    </div>
  )
}
