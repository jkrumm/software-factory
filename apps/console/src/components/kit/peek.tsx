import { ArrowSquareOutIcon, XIcon } from '@phosphor-icons/react'
import { type CSSProperties, type ReactElement, type ReactNode, useEffect, useRef } from 'react'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Tooltip } from 'basalt-ui/ui/tooltip'
import { cn } from 'basalt-ui/core/cn'

/** How the peek renders its "Open full page" link: pass a router link (`(p) => <Link to="/issues/$id" {...p} />`). */
export type PeekPageLink = (props: { className: string; children: ReactNode; 'data-peek': 'off' }) => ReactElement

export interface PeekProps {
  /** The panel's accessible name: what is shown ("Issue 12"). */
  label: string
  /** A short mono tag in the header ("Issue 12"). */
  tag: string
  /** The full page of what is shown. */
  page: PeekPageLink
  /** Escape, the close button, and back: the caller decides how the address changes. */
  onClose: () => void
  children: ReactNode
  className?: string
}

/** The panel's width where its place is wide: 60 % of it between 38 and 52 rem, with at least 3 rem of the page left beside it. */
const PANEL_WIDTH = 'min(52rem, calc(100% - 3rem), max(38rem, 60%))'

/** The overlay shadow plus two more, to the left and upward: on a light canvas (and under the header on a phone) the panel's edge would otherwise be only its fill. */
const PANEL_SHADOW =
  'var(--basalt-shadow-overlay), -12px 0 32px -12px color-mix(in oklab, var(--color-foreground) 24%, transparent), 0 -12px 24px -12px color-mix(in oklab, var(--color-foreground) 18%, transparent)'

/** The classes of every link and button that leave the peek for the full page: the host's click handler skips `data-peek="off"`. */
const HEADER_BUTTON =
  'inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * A right-side panel over the page it was opened from: the page underneath stays mounted, so its scroll, filters and
 * selection are where they were when the panel closes. It is not modal (nothing behind it is inert and there is no scrim),
 * so another card can be clicked to swap what the panel shows. It fills its positioned parent where that is narrow (a
 * phone) and takes the right part of it from the `wide` container tier. It is a surface step with the overlay shadow, never a border. Focus moves in when it opens
 * and back to what opened it when it closes; Escape is the caller's (it must know about popovers and fields).
 */
export function Peek({ label, tag, page, onClose, children, className }: PeekProps) {
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    const opener = document.activeElement
    panel.current?.focus({ preventScroll: true })
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  return (
    // the place the panel's width follows; the page under it keeps every click outside the panel
    <div className="@container pointer-events-none absolute inset-0 z-panel flex justify-end">
      <aside
        ref={panel}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a raw <dialog> is refused (basalt/primitive-bypass) in favour of ui/dialog, which is modal, and this panel is not
        role="dialog"
        aria-modal="false"
        aria-label={label}
        tabIndex={-1}
        data-peek-panel=""
        className={cn(
          'pointer-events-auto relative flex h-full w-full min-w-0 flex-col bg-popover text-popover-foreground outline-none',
          'duration-fast animate-in fade-in-0 slide-in-from-right-8 motion-reduce:animate-none @wide:w-(--peek-width) @wide:rounded-l-xl',
          className,
        )}
        // oxlint-disable-next-line shadcn/no-inline-styles -- the overlay shadow plus a leftward and an upward one (no token holds them: the panel's edge on a light canvas), and the width its class reads
        style={{ '--peek-width': PANEL_WIDTH, boxShadow: PANEL_SHADOW } as CSSProperties}
      >
        <header className="flex shrink-0 items-center gap-2 px-4 pt-3 pb-2">
          <span className="font-mono text-xs text-muted-foreground">{tag}</span>
          <div className="ml-auto flex items-center gap-1">
            {page({
              'data-peek': 'off',
              className: HEADER_BUTTON,
              children: (
                <>
                  <ArrowSquareOutIcon aria-hidden="true" className="size-3.5" />
                  Open full page
                </>
              ),
            })}
            <Tooltip label="Close (Esc)">
              <Button variant="ghost" shape="icon" size="sm" aria-label="Close" onClick={onClose}>
                <XIcon aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>
        </header>
        {/* a flex child that may shrink: as tall as what it holds, at most the room under the header */}
        <ScrollArea className="overscroll-contain" data-peek-body="" data-scroll-restoration-id="peek">
          {children}
        </ScrollArea>
      </aside>
    </div>
  )
}
