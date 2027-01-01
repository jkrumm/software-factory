import { Loading } from '@/components/loading'
import { useRouter, useRouterState } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { Peek as PeekPanel } from 'basalt-ui/page'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { ThingFoot } from '@/components/acts/thing-foot'
import { placeWords } from '@/lib/change-entry'
import {
  isPlainClick,
  listAround,
  type Peek,
  peekList,
  peekOf,
  peekPage,
  peekSearch,
  peekTarget,
  setPeekList,
  setPeekOpener,
} from '@/lib/peek'
import { isField, popupOpen } from '@/lib/shortcuts'
import { useChangeEntry } from './use-change-entry'

// the Issue and artifact views (markdown, the annotation panel) are a chunk of their own, fetched when the first peek opens
const PeekContent = lazy(() => import('./content'))

// an Issue's page, an artifact's and Reading, where a document opens beside the list
/** The shell's dock width: beside a chat the panel is this wide even where the shell cannot dock it, so the chat stays readable. */
const BESIDE_WIDTH = 416

/** What the panel itself renders, marked by us: a phone draws it as a sheet, which carries none of the desktop frame's marks. */
const IN_PANEL = '[data-peek-own]'

const PAGE_OF_A_THING = /^\/(issues\/|artifacts\/)/

const labelOf = (peek: Peek): string => {
  if (peek.kind === 'plan') return `Plan of ${peek.id.replaceAll(',', ', ')}`
  return peek.kind === 'issue' ? `Change ${peek.id}` : 'Artifact'
}

/** The path of a change's panel: where it was opened from and where the change stands, "Work / Building". */
function useTitle(peek: Peek | null): string {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { entry } = useChangeEntry(peek?.kind === 'issue' ? peek.id : null)
  if (!peek) return ''
  if (!entry) return labelOf(peek)
  return `${placeWords(pathname)} / ${entry.word}`
}

/**
 * Opens a change or an artifact in a right-side panel (`?peek=`, `lib/peek.ts`) over the page it was clicked on, which stays
 * mounted so its scroll, filters and selection are where they were when the panel closes.
 *
 * One click handler serves every link in the Console: a plain click on any link to `/issues/<n>` or `/artifacts/<id>` opens
 * the peek instead; a modifier click, a middle click, a `target`, or a link marked `data-peek="off"` keeps the full page, and
 * so does every link on the Issue's and the artifact's own page.
 * Opening from a closed panel pushes one history entry and closing it goes back, so Escape and the browser's back are
 * the same step; swapping what the panel shows replaces the entry, so a whole peek session is one step back.
 *
 * The frame is basalt's `Peek`. Outside the shell it lies over the right edge of the page at 560 px and nothing reflows;
 * `beside` (under the shell) it takes the shell's dock, so a chat stays readable next to the change.
 */
export function PeekHost({ beside = false }: { beside?: boolean }) {
  const router = useRouter()
  const search = useRouterState({ select: (state) => state.location.search })
  const peek = peekOf(search)
  const open = peek !== null
  const latest = useRef(peek)
  /** The panel was opened by a push from this page, so closing it is a step back. */
  const pushed = useRef(false)
  // both are read by handlers only, and are written before anything can fire after a commit
  useLayoutEffect(() => {
    latest.current = peek
  })
  useLayoutEffect(() => {
    if (open) return
    pushed.current = false
    // the next opening names its own list; one that names none (Find) steps nowhere
    setPeekList([])
  }, [open])

  const go = useCallback(
    (next: Peek | null, replace: boolean) =>
      void router.navigate({
        to: '.',
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          ...peekSearch(next),
          // a panel docked beside a chat stays docked when what it shows is swapped
          ...(next && prev.peekBeside === 'yes' ? { peekBeside: 'yes' } : {}),
        }),
        replace,
        // a panel over the page leaves the page where it was read
        resetScroll: false,
      } as never),
    [router],
  )

  const close = useCallback(() => {
    if (pushed.current) {
      pushed.current = false
      router.history.back()
      return
    }
    go(null, true)
  }, [router, go])

  const show = useCallback(
    (target: Peek, from?: Element) => {
      const showing = latest.current !== null
      if (!showing) pushed.current = true
      // what was pressed says which list it came from (a row or a chain node has no link); the panel keeps its own
      const origin = from ?? document.activeElement
      if (origin && origin !== document.body && !origin.closest(IN_PANEL)) setPeekList(listAround(origin))
      go(target, showing)
    },
    [go],
  )

  useEffect(() => {
    setPeekOpener(show)
    return () => setPeekOpener(null)
  }, [show])

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!isPlainClick(event)) return
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target || anchor.hasAttribute('download')) return
      if (anchor.closest('[data-peek="off"]')) return
      const url = new URL(anchor.href)
      if (url.origin !== window.location.origin) return
      // the Issue's and the artifact's own pages are the full view: a link on them goes there (the peek opens over lists)
      if (latest.current === null && PAGE_OF_A_THING.test(window.location.pathname)) return
      const target = peekTarget(url.pathname, url.searchParams)
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      show(target, anchor)
    }
    document.addEventListener('click', onClick, true)
    return () => document.removeEventListener('click', onClick, true)
  }, [show])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // in a field the first Escape leaves the field (a draft is not thrown away with the panel)
      if (isField(event.target)) {
        event.target.blur()
        return
      }
      if (popupOpen()) return
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  const title = useTitle(peek)
  if (peek === null) return null
  const page = peekPage(peek)
  const list = peekList()
  const steps = peek.kind === 'issue' && list.includes(peek.id) && list.length > 1
  const panel = (
    <PeekPanel
      defaultWidth={beside ? BESIDE_WIDTH : undefined}
      title={title}
      fullPage={navTarget({ to: page.to, params: page.params, search: page.search } as never)}
      onClose={close}
      {...(steps
        ? { records: { ids: [...list], id: peek.id, onStep: (id: string) => go({ ...peek, id }, true) } }
        : {})}
      footer={
        peek.kind === 'issue' ? (
          <div data-peek-own="" className="contents">
            <ThingFoot thing={{ kind: 'change', number: Number(peek.id) }} />
          </div>
        ) : undefined
      }
    >
      <div data-peek-own="">
        <Suspense fallback={<Loading height={320} />}>
          <PeekContent peek={peek} onChange={(next) => go(next, true)} />
        </Suspense>
      </div>
    </PeekPanel>
  )
  if (beside) return panel
  return (
    <div className="@container pointer-events-none absolute inset-0 z-panel flex justify-end">
      <div className="pointer-events-auto relative h-full w-full max-w-140 overflow-hidden shadow-overlay @regular:rounded-l-xl">
        {panel}
      </div>
    </div>
  )
}
