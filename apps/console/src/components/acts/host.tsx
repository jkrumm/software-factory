import { actionMenuItems } from 'basalt-ui/core/action-menu-items'
import { bindContextTrigger, contextHandlers } from 'basalt-ui/core/context-trigger'
import { notify } from 'basalt-ui'
import { Menu, MenuContent, MenuGroup, MenuItem, MenuSeparator, MenuSub } from 'basalt-ui/ui/menu'
import { type ReactNode, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { ChatDialog } from '@/components/talk/chat-menu'
import type { Act } from '@/lib/acts'
import { isField, popupOpen } from '@/lib/shortcuts'
import { type ThingRef, thingOfElement } from '@/lib/thing'
import { asActions } from './as-actions'
import { ActsContext } from './context'
import { type OpenDialog, useRunAct } from './use-run-act'

type Run = ReturnType<typeof useRunAct>
import { useThingActs } from './use-thing-acts'

interface Opened {
  ref: ThingRef
  at: { x: number; y: number }
  /** what had the focus, to give it back */
  from: HTMLElement | null
}

/** A key that names an act on the focused row. */
const ACT_KEYS = new Set(['a', 'u', 's', 'n', 'b'])
/** `g` then a letter goes to a place: the letter after it is not an act. */
const CHORD_MS = 1_500

/** The handlers' event, whichever of the three. */
type Handlers = ReturnType<typeof contextHandlers>
type ThingPress = Parameters<Handlers['contextmenu']>[0] &
  Parameters<Handlers['keydown']>[0] &
  Parameters<Handlers['touchstart']>[0]

/**
 * A press as the body's handlers read it, standing for the row menu it lands in: they yield to a nearer trigger, and a
 * row of a list is one (`data-context-trigger`).
 */
function asBodyPress(event: Event): ThingPress {
  const host = (event.target as Element).closest('[data-context-trigger]') ?? document.body
  return new Proxy(event, {
    get(target, key) {
      if (key === 'currentTarget') return host
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  }) as unknown as ThingPress
}

/** A rail row's menu, which holds its thing's acts already. A product's head has none of its own, so the press is ours. */
const inRailMenu = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest('[data-slot="shell-rail"] [data-context-trigger]') !== null &&
  target.closest('[data-slot="shell-rail-list-head"]') === null

/** The "..." beside a product's head, which the shell would fill with the ways to the page alone; else null. */
const headMore = (target: EventTarget | null): { button: Element; head: Element } | null => {
  const button = target instanceof Element ? target.closest('[data-slot="shell-rail"] button') : null
  const head = button?.parentElement?.querySelector(':scope > [data-slot="shell-rail-list-head"]')
  return button && head ? { button, head } : null
}

/** What a press is on: the head's "..." stands for its head, whichever way it is pressed. */
const pressed = (target: EventTarget | null) => headMore(target)?.head ?? target

/** Opening and copying stand under a rule, apart from what changes the thing. */
const isWay = (act: Act) => act.id === 'open' || act.id === 'copy-link'

function ThingMenu({ opened, close, run }: { opened: Opened; close: () => void; run: Run }) {
  const { name, acts, failed } = useThingActs(opened.ref)
  const pick = (act: Act) => run(act, opened.ref)
  const draw = (list: readonly Act[]) =>
    actionMenuItems(
      asActions(list, (action) => pick(action), true),
      undefined,
      { after: close, chords: true },
    )
  const more = acts?.filter((act) => act.more) ?? []
  const anchor = { getBoundingClientRect: () => new DOMRect(opened.at.x, opened.at.y, 0, 0) }
  return (
    <Menu open onOpenChange={(next) => (next ? undefined : close())}>
      <MenuContent
        anchor={anchor}
        finalFocus={opened.from ? { current: opened.from } : false}
        onKeyDownCapture={(event) => {
          const act = acts?.find((one) => one.key === event.key)
          if (!act || event.metaKey || event.ctrlKey || event.altKey) return
          event.preventDefault()
          event.stopPropagation()
          close()
          pick(act)
        }}
      >
        {acts === null ? (
          <MenuItem disabled>{failed ? 'It could not be read' : 'Reading…'}</MenuItem>
        ) : (
          <>
            {/* what it does, then the ways to it: open, copy, and the rest under More */}
            <MenuGroup label={name ?? ''}>{draw(acts.filter((act) => !act.more && !isWay(act)))}</MenuGroup>
            <MenuSeparator />
            {draw(acts.filter((act) => !act.more && isWay(act)))}
            {more.length > 0 ? <MenuSub label="More">{draw(more)}</MenuSub> : null}
          </>
        )}
      </MenuContent>
    </Menu>
  )
}

/** A key on a focused row: the facts are read, then the act of that key runs, or says why it cannot. */
function KeyRun({ on, run, done }: { on: { ref: ThingRef; key: string }; run: Run; done: () => void }) {
  const { acts, failed } = useThingActs(on.ref)
  const finish = useEffectEvent(() => {
    const act = acts?.find((one) => one.key === on.key)
    if (act) run(act, on.ref)
    else if (failed) notify('error', { message: 'It could not be read' })
    done()
  })
  useEffect(() => {
    if (acts !== null || failed) finish()
  }, [acts, failed])
  return null
}

/**
 * One menu for every change, chat and product on the screen: a right click, a long press, Shift+F10 or the menu key on a
 * link to one opens its acts (`lib/acts.ts`), and "..." buttons, a panel's foot and Find take the same list from here. A
 * press on anything else keeps the browser's menu, and so does Shift with a right click.
 */
export function ActsHost({ children }: { children: ReactNode }) {
  const [opened, setOpened] = useState<Opened | null>(null)
  const [keyed, setKeyed] = useState<{ ref: ThingRef; key: string } | null>(null)
  const [dialog, setDialog] = useState<{ go: 'rename' | 'join' | 'move'; thread: number } | null>(null)
  const openDialog: OpenDialog = (go, thread) => setDialog({ go, thread })
  const run = useRunAct(openDialog)
  const open = useRef((ref: ThingRef, at: { x: number; y: number }) => {
    const from = document.activeElement
    setOpened({ ref, at, from: from instanceof HTMLElement && from !== document.body ? from : null })
  })

  useEffect(() => {
    const handlers = contextHandlers(() => ({
      disabled: false,
      onOpen: (at, hit) => {
        const ref = thingOfElement(pressed(hit.target))
        if (ref) open.current(ref, at)
      },
    }))
    // only a press on a thing is ours: any other keeps the browser's menu. It is taken on the way down, before a list's
    // or a table's own row menu, which would otherwise answer with nothing but the ways to the thing
    // a rail row is the exception: its own menu already holds the thing's acts (`components/rail.tsx`); a product's
    // head is not one, so its menu is this one, as at any other link to it
    const onThing = (handle: (press: ThingPress, event: Event) => void) => (event: Event) => {
      const on = pressed(event.target)
      if (!thingOfElement(on) || inRailMenu(on)) return
      handle(asBodyPress(event), event)
    }
    const unbind = bindContextTrigger(document.body, {
      ...handlers,
      contextmenu: () => {},
      keydown: () => {},
      touchstart: () => {},
    })
    const taken: [keyof HTMLElementEventMap, (event: Event) => void][] = [
      ['contextmenu', onThing((event) => handlers.contextmenu(event))],
      ['keydown', onThing((event) => handlers.keydown(event))],
      [
        'touchstart',
        onThing((press, event) => {
          // the row's own long press must not start beside ours
          event.stopPropagation()
          handlers.touchstart(press)
        }),
      ],
    ]
    taken.push([
      'click',
      (event) => {
        const more = headMore(event.target)
        const ref = more ? thingOfElement(more.head) : null
        if (!more || !ref) return
        event.preventDefault()
        event.stopPropagation()
        const box = more.button.getBoundingClientRect()
        open.current(ref, { x: box.left, y: box.bottom })
      },
    ])
    for (const [type, listener] of taken)
      document.body.addEventListener(type, listener, { capture: true, passive: type === 'touchstart' })
    let chord = 0
    const onKey = (event: KeyboardEvent) => {
      const before = chord
      chord = event.key === 'g' ? event.timeStamp : 0
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      if (!ACT_KEYS.has(event.key) || (before > 0 && event.timeStamp - before < CHORD_MS)) return
      if (isField(event.target) || popupOpen()) return
      const ref = thingOfElement(pressed(event.target))
      // `n` is New chat everywhere but on a product's row, where it is a chat for that product; `b` is a room's
      // "Beside a chat" everywhere but on a change
      if (!ref || (event.key === 'n' && ref.kind !== 'product') || (event.key === 'b' && ref.kind !== 'change')) return
      event.preventDefault()
      event.stopPropagation()
      setKeyed({ ref, key: event.key })
    }
    document.body.addEventListener('keydown', onKey)
    return () => {
      unbind()
      for (const [type, listener] of taken) document.body.removeEventListener(type, listener, { capture: true })
      document.body.removeEventListener('keydown', onKey)
    }
  }, [])

  const acts = useMemo(
    () => ({ open: (ref: ThingRef, at: { x: number; y: number }) => open.current(ref, at), run }),
    [run],
  )

  return (
    <ActsContext value={acts}>
      {children}
      {opened ? (
        <ThingMenu
          key={`${JSON.stringify(opened.ref)}:${opened.at.x}:${opened.at.y}`}
          opened={opened}
          close={() => setOpened(null)}
          run={run}
        />
      ) : null}
      {keyed ? <KeyRun on={keyed} run={run} done={() => setKeyed(null)} /> : null}
      <ChatDialog open={dialog} close={() => setDialog(null)} />
    </ActsContext>
  )
}
