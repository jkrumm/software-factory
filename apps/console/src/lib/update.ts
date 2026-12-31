import { useSyncExternalStore } from 'react'
import { registerSW } from 'virtual:pwa-register'
import { wordsHeld } from './drafts.ts'
import { updatePhase, UPDATE_STUCK_MS, type UpdatePhase } from './freshness.ts'
import { LATE_TICK_MS, reloadNow, untouchedReload, type ReloadMoment } from './policy.ts'
import { getFailingSince } from './restart.ts'
import { anyShown } from './shortcuts.ts'
import { keepScroll } from './scroll-keep.ts'

/** One small request for `sw.js` a minute: a deploy reaches an open window within about a minute even when its stream never dropped. */
const UPDATE_CHECK_MS = 60_000

let registration: ServiceWorkerRegistration | undefined
/** A new worker has taken over: the next page load runs the new bundle. */
let reloadWaiting = false
/** When this window first knew of a new build that it has not loaded yet; null while it runs the newest one. */
let updatingSince: number | null = null
const updateListeners = new Set<() => void>()

function setUpdatingSince(value: number | null): void {
  if (value === updatingSince) return
  updatingSince = value
  for (const listener of updateListeners) listener()
}

const subscribeUpdate = (listener: () => void) => {
  updateListeners.add(listener)
  return () => updateListeners.delete(listener)
}

/** The shell's word for the update: `updating` while a new build is on its way in, `stuck` after `UPDATE_STUCK_MS` of it not taking. */
export function useUpdatePhase(): UpdatePhase {
  return useSyncExternalStore(subscribeUpdatePhase, () => updatePhase(updatingSince, Date.now()))
}

/** Wakes the shell when the phase can change: a new build is known or loaded, or has been on its way for `UPDATE_STUCK_MS`. */
function subscribeUpdatePhase(notify: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    clearTimeout(timer)
    if (updatingSince === null) return
    const remaining = updatingSince + UPDATE_STUCK_MS - Date.now()
    if (remaining > 0) timer = setTimeout(notify, remaining + 1)
  }
  const off = subscribeUpdate(() => {
    arm()
    notify()
  })
  arm()
  return () => {
    off()
    clearTimeout(timer)
  }
}

/**
 * The button of the stuck notice: forgets the worker and its caches, which is what a hard reload does by hand, and loads the
 * page from the network. It ignores the idle rule on purpose: the owner pressed it.
 */
export async function updateNow(): Promise<void> {
  try {
    const registrations = await navigator.serviceWorker.getRegistrations()
    await Promise.all(registrations.map((registered) => registered.unregister()))
    await Promise.all((await caches.keys()).map((name) => caches.delete(name)))
  } finally {
    reloadPage()
  }
}

/** The page loads again, and the screen comes back where the owner was reading (`scroll-keep.ts`). */
function reloadPage(): void {
  keepScroll()
  location.reload()
}
/** A screen has no data because this bundle is older than the server: it shows its skeleton and has nothing to lose. */
let blocked = false

/** Every answer from a newer server asks for the new bundle: one request a half minute is enough. */
const CHECK_THROTTLE_MS = 30_000
let lastCheckAt = 0

/** Asks the browser for a newer service worker now; a failure (offline) is the next check's business. */
export function checkForUpdate(): void {
  const now = Date.now()
  if (now - lastCheckAt < CHECK_THROTTLE_MS) return
  lastCheckAt = now
  askWaitingWorker()
  void registration?.update().catch(() => undefined)
}

/**
 * Chromium activates a new worker when the old one reports no work. A worker that called `skipWaiting` as its script loaded
 * and missed that report stays installed: asked again once installed, it takes over (Issue 7555). Only the first such ask
 * counts. If the old worker is started again by a read while it stops, the takeover waits for Chromium's 5 minute timer
 * (Issue 12820).
 */
function askWaitingWorker(): void {
  registration?.waiting?.postMessage({ type: 'SKIP_WAITING' })
}

const hasValue = (field: Element): boolean => (field as HTMLTextAreaElement).value !== ''

/** Words in a field on screen, or in a store whose panel is closed. A control's hidden form field holds no words. */
const hasDraft = (): boolean =>
  wordsHeld() || [...document.querySelectorAll('textarea:not([aria-hidden="true"])')].some(hasValue)

/** Fields that hold typed words besides a textarea; a checkbox or a range has a value of its own at rest. */
const TEXT_INPUTS = ['text', 'search', 'email', 'url', 'tel', 'password', 'number']
  .map((type) => `input[type="${type}"]`)
  .concat('input:not([type])')
  .join(', ')

const hasWords = (): boolean =>
  hasDraft() ||
  [...document.querySelectorAll<HTMLInputElement>(TEXT_INPUTS)].some((field) => field.value !== '') ||
  [...document.querySelectorAll('[contenteditable]:not([contenteditable="false"])')].some(
    (field) => (field.textContent ?? '').trim() !== '',
  )

/** A panel, dialog or menu on screen: a reload would close it under whoever opened it. */
const LAYERS = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
/**
 * The minute's tick: asks for a newer worker, and loads a waiting one under a page nobody has touched
 * (`untouchedReload`). Scrolling is no input: an update reload keeps the place. A `pointermove` counts only when the
 * pointer itself moved, since a browser sends one when the page moves under a still mouse.
 */
function watchUntouched(): void {
  let lastInputAt = Date.now()
  let lastTickAt = lastInputAt
  let pointer: string | null = null
  const touched = () => {
    lastInputAt = Date.now()
  }
  const options = { capture: true, passive: true }
  for (const type of ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart']) {
    window.addEventListener(type, touched, options)
  }
  window.addEventListener(
    'pointermove',
    (event) => {
      const at = `${event.screenX},${event.screenY}`
      if (pointer !== null && at !== pointer) touched()
      pointer = at
    },
    options,
  )
  // an HTML artifact's frame has events of its own (`public/frame/frame.js`)
  window.addEventListener('message', (event: MessageEvent<{ type?: unknown } | null>) => {
    if (event.data?.type === 'factory.input') touched()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') touched()
  })
  setInterval(() => {
    const now = Date.now()
    const sinceTickMs = now - lastTickAt
    lastTickAt = now
    if (sinceTickMs > LATE_TICK_MS) lastInputAt = now
    const reload = untouchedReload({
      waiting: reloadWaiting,
      visible: document.visibilityState === 'visible',
      online: navigator.onLine && getFailingSince() === null,
      idleMs: now - lastInputAt,
      sinceTickMs,
      words: hasWords(),
      layer: anyShown(LAYERS),
    })
    if (reload) reloadPage()
    else checkForUpdate()
  }, UPDATE_CHECK_MS)
}

function reloadAt(moment: ReloadMoment): boolean {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
  if (!reloadNow(moment, { waiting: reloadWaiting, blocked, focused, hasDraft: hasDraft() })) return false
  reloadPage()
  return true
}

/** A screen reports that it waits for the new bundle (`true`) or that it no longer does; the reload then comes as soon as the new worker is in. */
export function awaitUpdate(waiting: boolean): void {
  blocked = waiting
  if (waiting) {
    checkForUpdate()
    reloadAt('activated')
  }
}

/**
 * The page is about to navigate within the app: a new bundle waiting is loaded by the navigation itself (a full load of the
 * target), so the owner never sees a reload in the middle of reading. True when it took the navigation over.
 */
export function reloadOnNavigation(href: string): boolean {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
  if (!reloadNow('navigation', { waiting: reloadWaiting, blocked, focused, hasDraft: hasDraft() })) return false
  location.assign(href)
  return true
}

/** The new worker is in control (`skipWaiting` and `clientsClaim` make it so at once): the page loads its bundle at the next quiet moment. */
function activated(): void {
  reloadWaiting = true
  setUpdatingSince(updatingSince ?? Date.now())
  if (!reloadAt('activated') && document.visibilityState === 'hidden') reloadAt('hidden')
}

/**
 * Registers the service worker and keeps a long-lived tab or installed app from running an old bundle against a newer
 * server. A new worker takes over by itself (`skipWaiting`, `clientsClaim` in `vite.config.ts`). It never blocks a screen:
 * the page loads the new bundle at the next navigation, when the tab is hidden, or after 30 minutes without any input
 * (`untouchedReload`), and at once only for a screen that has nothing to show until it does; the reload keeps the reading
 * position. A reload never eats what the owner is typing
 * (`safeToReload`); while the new build waits for such a moment the rail says `updating`, and after `UPDATE_STUCK_MS`
 * it offers the button.
 */
export function startUpdates(): void {
  let controlled = navigator.serviceWorker?.controller != null
  registerSW({
    immediate: true,
    onRegisteredSW: (_url, registered) => {
      registration = registered
      if (!registered) return
      // a first install is no update: the window has no older worker to replace
      if (registered.waiting) setUpdatingSince(Date.now())
      registered.addEventListener('updatefound', () => {
        const worker = registered.installing
        if (!worker || !navigator.serviceWorker.controller) return
        setUpdatingSince(updatingSince ?? Date.now())
        worker.addEventListener('statechange', () => {
          if (worker.state === 'redundant' && !reloadWaiting) setUpdatingSince(null)
        })
      })
    },
    onNeedReload: activated,
  })
  // the plugin's `activated` event is the main path; the controller changing is the same fact seen from the page
  navigator.serviceWorker?.addEventListener('controllerchange', () => {
    // the first claim of a first install is no update
    if (controlled) activated()
    controlled = true
  })
  // a lazy chunk of the old build is gone from the server once the new one is live: its load fails, and only a reload cures it.
  // The event is not cancelled: a cancelled one makes `import()` resolve to nothing, which `React.lazy` cannot render.
  window.addEventListener('vite:preloadError', () => {
    if (!reloadAt('broken')) checkForUpdate()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate()
    else reloadAt('hidden')
  })
  window.addEventListener('online', checkForUpdate)
  watchUntouched()
}
