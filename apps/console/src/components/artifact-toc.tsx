import type { ReactNode } from 'react'
import { paneControls } from '@/components/artifact-panes'
import { Fold } from '@/components/kit/fold'
import { tocShown } from '@/lib/artifact'
import type { TocItem } from '@/lib/artifact'
import { Section } from 'basalt-ui/page'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { Pressable } from 'basalt-ui/ui/button'
import { cn } from 'basalt-ui/core/cn'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'

const INDENT = ['ps-0', 'ps-3', 'ps-6', 'ps-9', 'ps-12', 'ps-15']

/**
 * The headings as a dense list that jumps to each: 13 px entries on 22 px lines, one line each (a long title is cut and
 * carries its full text on hover), the heading's own number kept. The section the reader is in is marked, and a
 * level-3 entry shows only under the section in view. Each level steps in by 12 px, the shallowest flush.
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
  const shown = tocShown(items, section)
  return (
    <ul className="flex flex-col">
      {items
        .filter((item) => shown.has(item.id))
        .map((item) => (
          <li
            key={item.id}
            className={cn(
              'rounded-sm transition-colors hover:bg-accent',
              INDENT[Math.min(item.level - top, INDENT.length - 1)],
              item.id === section && 'bg-accent',
            )}
          >
            <Tooltip label={item.text} side="right">
              <Pressable
                type="button"
                size="fill"
                aria-current={item.id === section ? 'location' : undefined}
                onClick={() => onJump(item.id)}
                className="group"
              >
                <span
                  className={cn(
                    'toc-entry block truncate px-2 text-left text-muted-foreground transition-colors group-hover:text-foreground',
                    item.id === section && 'font-semibold text-foreground',
                  )}
                >
                  {item.text}
                </span>
              </Pressable>
            </Tooltip>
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
    <nav aria-label="Contents" className="grid min-h-0 min-w-0 flex-1 grid-rows-1 px-4 pt-4">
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
