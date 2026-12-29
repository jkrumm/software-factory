import {
  ArrowsClockwiseIcon,
  ChatCircleIcon,
  PencilSimpleIcon,
  type Icon,
  MonitorIcon,
  MoonIcon,
  SunIcon,
} from '@phosphor-icons/react'
import type { QueryClient } from '@tanstack/react-query'
import type { AnyRouter } from '@tanstack/react-router'
import { defineCommands } from 'basalt-ui/shell'
import { SCREEN_LIST } from './nav.ts'
import { peekOf } from './peek.ts'
import { parentOf, popupOpen } from './shortcuts.ts'
import { addToDraft, draftStore } from './talk.ts'
import { setThemePreference, type ThemePreference } from './theme.ts'

const THEMES: ReadonlyArray<{ preference: ThemePreference; label: string; icon: Icon }> = [
  { preference: 'light', label: 'Switch theme: light', icon: SunIcon },
  { preference: 'dark', label: 'Switch theme: dark', icon: MoonIcon },
  { preference: 'system', label: 'Switch theme: system', icon: MonitorIcon },
]

type Command = ReturnType<typeof defineCommands>['commands'][string]

/** The page bar's first control, search or filter; a page with none has no filter, and `/` searches instead. */
const PAGE_FILTER = '[data-slot="page-bar-search"] input, [data-slot="page-bar-controls"] button'

function focusPageFilter(): boolean {
  const target = document.querySelector<HTMLElement>(PAGE_FILTER)
  if (!target || target.getClientRects().length === 0) return false
  target.focus()
  return true
}

const listed = (label: string, icon: Icon, run: () => void): Command => ({
  label,
  icon,
  group: 'Commands',
  kind: 'Command',
  run,
})

/**
 * The Console's commands: what the palette lists under Commands, and every chord of its own that `?` shows (basalt adds
 * Mod+K, Mod+B, `?` and the places' Mod+1..9). `/` and Escape are keys, not rows.
 */
export function consoleCommands({
  router,
  queryClient,
  openPalette,
}: {
  router: AnyRouter
  queryClient: QueryClient
  openPalette: () => void
}) {
  const leaves = (): string | null => {
    const { pathname, search } = router.state.location
    return peekOf(search) === null ? parentOf(pathname) : null
  }
  return defineCommands({
    ...Object.fromEntries(
      SCREEN_LIST.map(({ to, label, icon, key }) => [
        `go.${to}`,
        {
          ...listed(`Go to ${label}`, icon, () => void router.navigate({ to })),
          chord: `g ${key.toLowerCase()}`,
        },
      ]),
    ),
    ...Object.fromEntries(
      THEMES.map(({ preference, label, icon }) => [
        `theme.${preference}`,
        { ...listed(label, icon, () => setThemePreference(preference)), keywords: ['appearance'] },
      ]),
    ),
    'chat.new': {
      // oxlint-disable-next-line basalt/router-search -- `new` is that route's own validated param, no store field holds it; no basalt-ui gap
      ...listed('New chat', ChatCircleIcon, () => void router.navigate({ to: '/chats', search: { new: true } })),
      chord: 'n',
    },
    'chat.change': {
      ...listed('Change something', PencilSimpleIcon, () => {
        // his words are never written over: the start is put into an empty box only
        if (draftStore('new').get().trim() === '') addToDraft('new', 'Change this: ')
        // oxlint-disable-next-line basalt/router-search -- `new` is that route's own validated param, no store field holds it; no basalt-ui gap
        void router.navigate({ to: '/chats', search: { new: true } })
      }),
      keywords: ['new chat'],
    },
    reload: {
      ...listed('Reload data', ArrowsClockwiseIcon, () => void queryClient.invalidateQueries()),
      keywords: ['refresh'],
    },
    'page.filter': {
      label: 'Focus search or filter',
      chord: '/',
      group: 'Anywhere',
      listed: false,
      run: () => {
        if (!focusPageFilter()) openPalette()
      },
    },
    // on a page of one thing; an open panel, popup or field keeps its own Escape
    'page.back': {
      label: 'Go back',
      chord: 'Escape',
      group: 'Anywhere',
      listed: false,
      enabled: () => leaves() !== null && !popupOpen(),
      run: () => {
        const parent = leaves()
        if (parent === null) return
        if (router.history.canGoBack()) router.history.back()
        else void router.navigate({ to: parent })
      },
    },
  })
}
