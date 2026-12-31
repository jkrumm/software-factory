import { CaretRightIcon } from '@phosphor-icons/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { DividedItem, DividedList, Prose } from 'basalt-ui/page'
import { Markdown } from 'basalt-ui/content'
import { clockTime } from '@/lib/agent'
import { lengthWords, type WorkLine } from '@/lib/work-lines'

/**
 * An agent's sentences with one grey line for what lay between, which opens its names. The page of an agent and the talk
 * of a chat draw it; the order is the caller's.
 */
export function WorkLines({
  lines,
  timed = true,
  named,
}: {
  lines: readonly WorkLine[]
  timed?: boolean
  /** given, one switch outside opens every grey line's names at once, and no line is a button */
  named?: boolean
}) {
  const box = useKeptPlace(lines)
  return (
    <div ref={box}>
      <DividedList label="Sentences and steps">
        {lines.map((line) => (
          <DividedItem key={line.key}>
            <div data-line={line.kind} data-key={line.key} className="flex gap-3">
              {timed ? (
                <time dateTime={line.at} className="w-12 shrink-0 pt-px text-xs text-muted-foreground tabular-nums">
                  {clockTime(line.at)}
                </time>
              ) : null}
              {line.kind === 'sentence' ? (
                <div className="flush-ends max-w-3xl min-w-0 wrap-anywhere">
                  <Prose density="chat" measure={false}>
                    <Markdown contentTrust="untrusted">{line.text}</Markdown>
                  </Prose>
                </div>
              ) : (
                <Between line={line} named={named} />
              )}
            </div>
          </DividedItem>
        ))}
      </DividedList>
    </div>
  )
}

/** The nearest box around `element` that scrolls. */
function scrollerOf(element: Element): Element | null {
  for (let up = element.parentElement; up; up = up.parentElement)
    if (up.scrollHeight > up.clientHeight && /auto|scroll/.test(getComputedStyle(up).overflowY)) return up
  return document.scrollingElement
}

/**
 * Keeps the reader where they are while lines arrive above: once the newest lines are scrolled away, the first line in
 * view stays where it was. Where the browser's own scroll anchoring already held it, nothing moves; Safari has none.
 */
function useKeptPlace(lines: readonly WorkLine[]) {
  const box = useRef<HTMLDivElement>(null)
  const kept = useRef<{ key: string; top: number } | null>(null)
  const note = useRef(() => {
    const list = box.current
    const scroller = list && scrollerOf(list)
    kept.current = null
    if (!list || !scroller) return
    const edge = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top
    if (list.getBoundingClientRect().top >= edge) return
    for (const line of list.querySelectorAll<HTMLElement>('[data-key]')) {
      const { top, bottom } = line.getBoundingClientRect()
      if (bottom <= edge) continue
      kept.current = { key: line.dataset.key ?? '', top }
      return
    }
  })
  useEffect(() => {
    const onScroll = note.current
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', onScroll, { capture: true })
  }, [])
  useLayoutEffect(() => {
    const list = box.current
    const held = kept.current
    const line = held && list?.querySelector<HTMLElement>(`[data-key="${held.key}"]`)
    const scroller = list && scrollerOf(list)
    if (held && line && scroller) scroller.scrollTop += line.getBoundingClientRect().top - held.top
    note.current()
  }, [lines])
  return box
}

const Names = ({ line }: { line: Extract<WorkLine, { kind: 'between' }> }) => (
  <ul className="flex flex-col gap-0.5 pt-2 pl-5 font-mono text-xs wrap-anywhere">
    {line.names.map((name) => (
      <li key={name}>{name}</li>
    ))}
    {line.namesCut ? <li>and more</li> : null}
  </ul>
)

function Between({ line, named }: { line: Extract<WorkLine, { kind: 'between' }>; named: boolean | undefined }) {
  const words = (
    <>
      <span className="min-w-0 flex-1 text-left wrap-anywhere">{line.words}</span>
      {line.seconds > 0 ? <span className="shrink-0 tabular-nums">{lengthWords(line.seconds * 1000)}</span> : null}
    </>
  )
  if (line.names.length === 0 || named !== undefined)
    return (
      <div className="min-w-0 flex-1 text-sm text-muted-foreground">
        <p className="flex min-w-0 gap-3 pl-5">{words}</p>
        {named && line.names.length > 0 ? <Names line={line} /> : null}
      </div>
    )
  return (
    <div className="min-w-0 flex-1 text-sm text-muted-foreground">
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full">
          <span className="flex w-full items-center gap-2 pointer-coarse:min-h-11">
            <CaretRightIcon aria-hidden="true" className="size-3 shrink-0 group-data-open:rotate-90" />
            {words}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Names line={line} />
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
