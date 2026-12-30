import { Loading } from '@/components/loading'
import { DotsThreeIcon } from '@phosphor-icons/react'
import { useRouter, useRouterState } from '@tanstack/react-router'
import { Peek, usePhone } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Alert } from 'basalt-ui/ui/alert'
import { useLayoutEffect, useRef } from 'react'
import { useActs } from '@/components/acts/context'
import { MatterView } from '@/components/yours/matter'
import { useOpenMatter } from '@/components/yours/open'
import { useScreen, useScreenNote } from '@/lib/screen'
import { isField, popupOpen } from '@/lib/shortcuts'
import { yoursOpen } from '@/lib/yours'

/** The matter the address names: `?item=` on Yours, `?yours=` over any other page. */
const openOf = (pathname: string, search: Record<string, unknown>): string | null =>
  pathname === '/yours'
    ? typeof search.item === 'string' && search.item !== ''
      ? search.item
      : null
    : yoursOpen(search)

/**
 * One matter of his in a panel over whatever page is open, so a link and a reload open it. Up and down step through the
 * list, Escape and Back close it. The page under it stays mounted and clickable.
 */
export function YoursPanel() {
  const router = useRouter()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const id = useRouterState({ select: (state) => openOf(state.location.pathname, state.location.search) })
  const index = useRouterState({ select: (state) => state.location.state.__TSR_index })
  const onPage = pathname === '/yours'

  const show = (value: string | undefined, replace: boolean) =>
    void router.navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, [onPage ? 'item' : 'yours']: value }),
      replace,
      resetScroll: false,
    } as never)

  /** The history step the panel was opened with, so closing it there is a step back. */
  const openedAt = useRef<number | null>(null)
  const was = useRef(id !== null)
  useLayoutEffect(() => {
    if (id === null) openedAt.current = null
    else if (!was.current) openedAt.current = index
    was.current = id !== null
  }, [id, index])
  const close = () => {
    if (openedAt.current === index) router.history.back()
    else show(undefined, true)
  }

  useHotkey(
    'Escape',
    (event) => {
      if (event.defaultPrevented || popupOpen()) return
      // in a field the first Escape leaves the field: a draft is not thrown away with the panel
      if (isField(event.target)) event.target.blur()
      else close()
      event.preventDefault()
      event.stopPropagation()
    },
    {
      enabled: id !== null,
      target: window,
      capture: true,
      ignoreInputs: false,
      preventDefault: false,
      stopPropagation: false,
    },
  )

  if (id === null) return null
  return <Panel id={id} close={close} show={(next) => show(next, true)} />
}

function Panel({ id, close, show }: { id: string; close: () => void; show: (id: string | undefined) => void }) {
  const { yours, matter, items, unknown } = useOpenMatter(id)
  const screen = useScreen(yours)
  const note = useScreenNote(screen, yours.error)
  const phone = usePhone()
  const acts = useActs()
  const ids = yours.data?.matters.map((one) => one.id) ?? []
  const at = matter ? ids.indexOf(matter.id) : -1
  // where it stood: the read may have dropped it by the time the answer comes back
  const stood = useRef(0)
  useLayoutEffect(() => {
    if (at >= 0) stood.current = at
  }, [at])
  /** On a phone the next one opens, so he answers one after the other; beside the list the panel closes. */
  const done = () => {
    const rest = ids.filter((one) => one !== matter?.id && one !== id)
    const next = phone ? (rest[stood.current] ?? rest.at(-1)) : undefined
    if (next === undefined) close()
    else show(next)
  }
  return (
    // over the page as the panel of a change is (`components/peek/host.tsx`): 560 px at the right edge, nothing reflows
    <div className="@container pointer-events-none absolute inset-0 z-panel flex justify-end">
      <div className="pointer-events-auto relative h-full w-full max-w-140 overflow-hidden shadow-overlay @regular:rounded-l-xl">
        <Peek
          title={matter?.product ? `Yours / ${matter.product}` : 'Yours'}
          onClose={close}
          {...(matter && at >= 0
            ? {
                records: { ids, id: matter.id, onStep: show },
                actions: [
                  {
                    id: 'more',
                    label: 'More for this matter',
                    icon: DotsThreeIcon,
                    onClick: () => {
                      const rect = document.activeElement?.getBoundingClientRect()
                      acts.open({ kind: 'matter', id: matter.id }, { x: rect?.left ?? 0, y: rect?.bottom ?? 0 })
                    },
                  },
                ] as const,
              }
            : {})}
        >
          <div data-yours-panel="" className="flex min-h-full min-w-0 flex-col gap-4">
            {matter ? (
              <MatterView key={matter.id} matter={matter} items={items} foot onDone={done} />
            ) : unknown ? (
              <Alert tone="neutral">That one is already answered.</Alert>
            ) : yours.data === undefined && screen !== 'loading' ? (
              <Alert tone="bad">Could not load Yours. {note}</Alert>
            ) : (
              <Loading what="what needs you" size={48} rows={6} />
            )}
          </div>
        </Peek>
      </div>
    </div>
  )
}
