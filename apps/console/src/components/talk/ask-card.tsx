import type { ThreadView } from '@software-factory/contract'
import { Markdown } from 'basalt-ui/content'
import { cn } from 'basalt-ui/core/cn'
import { Prose } from 'basalt-ui/page'
import { Pressable } from 'basalt-ui/ui/button'
import { useEffect, useRef, type ReactNode, type Ref } from 'react'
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
  const element = useInSight(asking.newest === message.n, (inSight) => asking.onInSight(message.n, inSight))
  return (
    <AskBox
      ref={element}
      open={state?.open ?? false}
      title={
        <Prose density="chat" measure={false}>
          <Markdown contentTrust="untrusted">{message.text}</Markdown>
        </Prose>
      }
      options={message.options ?? []}
      picked={state?.picked ?? null}
      onPick={(answer) => asking.onPick(message.n, answer)}
    />
  )
}

/** The card of a question: what is asked, its answers to tap, and what stands under them. */
export function AskBox({
  ref,
  open,
  title,
  options,
  picked,
  onPick,
  children,
}: {
  ref?: Ref<HTMLDivElement>
  open: boolean
  title: ReactNode
  options: readonly { answer: string; means: string }[]
  picked: string | null
  onPick: (answer: string) => void
  children?: ReactNode
}) {
  return (
    <div
      ref={ref}
      // oxlint-disable-next-line basalt/tw-off-law -- the drawing's card with a ring while the question is open, which Card cannot wear; no basalt-ui gap
      className={cn('flex w-full min-w-0 flex-col gap-1.5 rounded-card bg-muted p-3', open && 'ring-1 ring-ring')}
      data-testid="talk-ask"
      data-open={open}
    >
      <div className="min-w-0 pb-1 font-semibold wrap-anywhere">{title}</div>
      {options.map((option, index) => {
        const chosen = picked === option.answer
        return (
          <Pressable
            key={option.answer}
            className="w-full rounded-ctrl"
            disabled={!open}
            aria-pressed={chosen}
            onClick={() => onPick(option.answer)}
          >
            <span
              className={cn(
                'flex min-h-11 w-full min-w-0 items-start gap-3 rounded-ctrl bg-popover px-3 py-2.5 text-left',
                // oxlint-disable-next-line basalt/tw-off-law -- the answer he tapped wears the drawing's ring; no basalt-ui gap
                chosen && 'ring-1 ring-ring',
              )}
            >
              <span
                className={cn(
                  'grid size-5 shrink-0 place-items-center rounded-chip bg-muted font-mono text-xs',
                  !open && !chosen && 'opacity-50',
                )}
              >
                {index + 1}
              </span>
              <span className={cn('min-w-0 wrap-anywhere', !open && !chosen && 'opacity-50')}>
                <span className="block font-medium">{option.answer}</span>
                <span className="block text-sm text-muted-foreground">{option.means}</span>
              </span>
            </span>
          </Pressable>
        )
      })}
      {children}
    </div>
  )
}
