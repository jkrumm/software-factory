import type { ReactNode } from 'react'
import { paneControls } from '@/components/artifact-panes'
import { Fold } from '@/components/kit/fold'
import type { TocItem } from '@/lib/artifact'
import { Section } from 'basalt-ui/page'
import { Pressable } from 'basalt-ui/ui/button'
import { cn } from 'basalt-ui/core/cn'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'

const INDENT = ['ps-0', 'ps-4', 'ps-8', 'ps-12', 'ps-16', 'ps-20']

/**
 * The headings as a list that jumps to each; the section the reader is in is marked. Each level steps in by a fixed
 * indent, the shallowest flush. An entry never breaks inside a word, runs over two lines at most and carries its full
 * title on hover.
 */
function TocList({
  items,
  section,
  onJump,
}: {
  items: readonly TocItem[]
  section: string | null
  onJump: (id: string) => void
}) {
  const top = Math.min(...items.map((item) => item.level))
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map((item) => (
        <li
          key={item.id}
          className={cn(
            'rounded-md transition-colors hover:bg-accent',
            INDENT[Math.min(item.level - top, INDENT.length - 1)],
            item.id === section && 'bg-accent',
          )}
        >
          <Pressable
            type="button"
            title={item.text}
            aria-current={item.id === section ? 'location' : undefined}
            onClick={() => onJump(item.id)}
            className="group w-full"
          >
            <span
              className={cn(
                'line-clamp-2 px-2 py-1 text-left text-sm leading-5 wrap-normal break-normal text-muted-foreground transition-colors group-hover:text-foreground',
                item.id === section && 'font-semibold text-foreground',
              )}
            >
              {item.text}
            </span>
          </Pressable>
        </li>
      ))}
    </ul>
  )
}

/** The table of contents as a pane of its own, on a wide screen: it scrolls apart from the document and the comments. */
export function TocColumn({
  action,
  ...props
}: {
  items: readonly TocItem[]
  section: string | null
  onJump: (id: string) => void
  /** the pane's own control (fold it away), at the end of its header */
  action?: ReactNode
}) {
  return (
    // a grid of one row stretches the Section to the pane's height, so the list below its title scrolls on its own
    <nav aria-label="Contents" className="grid min-h-0 min-w-0 flex-1 grid-rows-1 bg-muted/40 px-4 pt-4">
      <Section title="Contents" controls={paneControls(action)}>
        <div className="min-h-0 flex-1">
          <ScrollArea aria-label="Artifact headings" className="max-h-full">
            <div className="pb-4">
              {props.items.length === 0 ? (
                <p className="text-xs text-muted-foreground">This artifact has no headings.</p>
              ) : (
                <TocList {...props} />
              )}
            </div>
          </ScrollArea>
        </div>
      </Section>
    </nav>
  )
}

/** The table of contents on a narrower screen: a collapsible bar under the header, closed until it is wanted. */
export function TocBar(props: { items: readonly TocItem[]; section: string | null; onJump: (id: string) => void }) {
  if (props.items.length === 0) return null
  return (
    <nav aria-label="Contents" className="px-4 pt-1 pb-2 @regular:px-8">
      <Fold title="Contents" count={props.items.length}>
        <ScrollArea aria-label="Artifact headings" className="max-h-72">
          <TocList {...props} />
        </ScrollArea>
      </Fold>
    </nav>
  )
}
