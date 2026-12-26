import { Link, useRouter, useRouterState } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { Dock, usePhone } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { NeedsSkeleton } from '@/components/skeletons'
import { drawerLink } from '@/components/yours/link'
import { YoursList } from '@/components/yours/list'
import { MatterView } from '@/components/yours/matter'
import { useOpenMatter } from '@/components/yours/open'
import { useScreen, useScreenNote } from '@/lib/screen'
import { isField, OTHER_POPUP, YOURS_DRAWER } from '@/lib/shortcuts'
import { YOURS_LIST, yoursOpen } from '@/lib/yours'

/** `g y` goes to the page: its second key is not the drawer's. As long as a sequence waits for its next step. */
const SEQUENCE_MS = 1000

/**
 * Yours at the right over whatever page is open (`?yours=`, so a link and a reload open it), by the key `y`. The page
 * under it stays mounted. Escape is one step out: the open matter, then the drawer. On a phone and on the page Yours
 * itself there is no drawer: the address leads to `/yours`.
 */
export function YoursDrawer() {
  const router = useRouter()
  const open = useRouterState({ select: (state) => yoursOpen(state.location.search) })
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const index = useRouterState({ select: (state) => state.location.state.__TSR_index })
  const phone = usePhone()
  const onPage = pathname === '/yours'
  const away = open !== null && (phone || onPage)
  const shown = open !== null && !away

  const show = useCallback(
    (value: string | undefined, replace: boolean) =>
      void router.navigate({
        to: '.',
        search: (prev: Record<string, unknown>) => ({ ...prev, yours: value }),
        replace,
        resetScroll: false,
      } as never),
    [router],
  )

  useEffect(() => {
    if (!away) return
    const search = open === YOURS_LIST ? {} : { item: open }
    void router.navigate({ to: '/yours', search, replace: true } as never)
  }, [away, open, router])

  /** The history step the drawer was opened with, so closing it there is a step back. */
  const openedAt = useRef<number | null>(null)
  const was = useRef(open !== null)
  useLayoutEffect(() => {
    if (open === null) openedAt.current = null
    else if (!was.current) openedAt.current = index
    was.current = open !== null
  }, [open, index])

  const close = () => {
    if (openedAt.current === index) router.history.back()
    else show(undefined, true)
  }

  const lastG = useRef<number | null>(null)
  useHotkey('G', (event) => {
    lastG.current = event.timeStamp
  })
  useHotkey(
    'Y',
    (event) => {
      if (lastG.current !== null && event.timeStamp - lastG.current < SEQUENCE_MS) return
      // a comment's card stays open under it, with what is half written: it is no reason not to look
      if (open !== null) close()
      else if (phone) void router.navigate({ to: '/yours' })
      else show(YOURS_LIST, false)
    },
    { enabled: !onPage, meta: { name: 'Yours over this page', group: 'Anywhere' } },
  )

  // taken before every other listener: the drawer is the top layer, so the peek and the page's way back keep theirs
  useHotkey(
    'Escape',
    (event) => {
      if (event.defaultPrevented) return
      const within = event.target instanceof Element && event.target.closest(YOURS_DRAWER) !== null
      if (isField(event.target)) {
        // a field of the page under the drawer keeps its own Escape
        if (!within) return
        event.target.blur()
      } else if (!within && document.querySelector(OTHER_POPUP)) return
      else if (open === YOURS_LIST) close()
      else show(YOURS_LIST, true)
      event.preventDefault()
      event.stopPropagation()
    },
    {
      enabled: shown,
      target: window,
      capture: true,
      ignoreInputs: false,
      preventDefault: false,
      stopPropagation: false,
    },
  )

  if (!shown) return null
  return (
    <Dock title="Yours" onClose={close}>
      <div data-yours-drawer="" className="flex min-w-0 flex-col gap-4 p-4">
        <Content openId={open === YOURS_LIST ? undefined : open} toList={() => show(YOURS_LIST, true)} />
      </div>
    </Dock>
  )
}

/** The list, or the opened matter in the same panel with a way back. */
function Content({ openId, toList }: { openId: string | undefined; toList: () => void }) {
  const { yours, matter, items, unknown } = useOpenMatter(openId)
  const screen = useScreen(yours)
  const note = useScreenNote(screen, yours.error)
  const now = useNow(30_000)
  const { data, error } = yours

  if (!data)
    return screen === 'loading' ? (
      <NeedsSkeleton />
    ) : (
      <Alert tone="bad">
        Could not load Yours. {note}
        <Button variant="link" onClick={() => void yours.refetch()}>
          Try again
        </Button>
      </Alert>
    )

  if (openId === undefined)
    return (
      <YoursList frame="drawer" yours={data} openId={undefined} readAt={error ? yours.dataUpdatedAt : null} now={now} />
    )

  return (
    <>
      <Link
        {...drawerLink(YOURS_LIST)}
        replace
        className="w-fit rounded-sm text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Back to Yours
      </Link>
      {matter ? <MatterView key={matter.id} matter={matter} items={items} onDone={toList} /> : null}
      {unknown ? <p className="text-sm">That one is already answered.</p> : null}
    </>
  )
}
