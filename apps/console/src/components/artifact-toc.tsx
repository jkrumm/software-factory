import { Pressable } from 'basalt-ui/ui/button'
import { cn } from 'basalt-ui/core/cn'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { tocShown, type TocItem } from '@/lib/artifact'

const INDENT = ['ps-0', 'ps-3', 'ps-6', 'ps-9', 'ps-12', 'ps-15']

/**
 * The contents at the left of a wide document: one line a heading (a long one is cut, the full text on hover), the
 * section he is in marked, a level-3 entry only under the section in view.
 */
export function TocColumn({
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
    <nav aria-label="Contents" className="flex min-h-0 w-52 shrink-0 flex-col pt-5 pl-4">
      <ScrollArea aria-label="Artifact headings" className="max-h-full">
        <ul className="flex flex-col">
          {items
            .filter((item) => shown.has(item.id))
            .map((item) => (
              <li
                key={item.id}
                className={cn(
                  'rounded-sm transition-colors hover:bg-accent',
                  INDENT[Math.min(item.level - top, INDENT.length - 1)],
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
      </ScrollArea>
    </nav>
  )
}
