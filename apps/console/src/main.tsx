// Sets zod's jitless mode before any schema parses (the CSP reports its probe)
import '@/lib/zod-csp'
import { RouterProvider } from '@tanstack/react-router'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { defaultShouldDehydrateQuery } from '@tanstack/react-query'
import { ToastHost } from 'basalt-ui/page'
import { BasaltProvider, routerDefaults } from 'basalt-ui/router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { fetchMachine } from '@/lib/api'
import { createLive } from '@/lib/live'
import { startMarksSwitch } from '@/lib/marks-switch'
import { markRecovered } from '@/lib/restart'
import { bootImpactWindow } from '@/lib/impact'
import { leadsTo } from '@/lib/old-addresses'
import { impactShippedQuery } from '@/queries/impact'
import { needsQuery } from '@/queries/needs'
import { yoursQuery } from '@/queries/yours'
import { nowQuery } from '@/queries/now'
import { pulseQuery } from '@/queries/pulse'
import { planRoadmapQuery } from '@/queries/roadmap'
import { persister, queryClient, SNAPSHOT_MAX_AGE_MS } from '@/queries/client'
import { bootWindow } from '@/lib/now'
import { initTheme } from '@/lib/theme'
import { restoreKeptScroll } from '@/lib/scroll-keep'
import { checkForUpdate, reloadOnNavigation, startUpdates } from '@/lib/update'
import { router } from './router'
// CSS side effect: the app stylesheet must load
import './styles/index.css'

initTheme()
restoreKeptScroll()
startUpdates()
startMarksSwitch()

// the change stream, opened before the boot's reads so that its first greeting joins them: started by `BasaltProvider`
// (its `live` prop) it would open after they landed and read them all again
createLive(queryClient, {
  greeted: () => {
    markRecovered()
    checkForUpdate()
  },
  // a drop is a restart only if the server does not answer either: the probe's network error marks it, an answer clears it
  dropped: () => void fetchMachine().catch(() => undefined),
}).start()

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')

// a new bundle waiting is loaded by the next navigation to another screen, never in the middle of reading one
router.subscribe('onBeforeLoad', ({ fromLocation, toLocation, pathChanged }) => {
  if (fromLocation && pathChanged) reloadOnNavigation(toLocation.href)
})

// the first screen's data is requested now, in parallel with the rest of the boot
// Impact's head before the shell's own reads: behind them it waited for one of the browser's six connections to this host,
// and the server answered it last
// an old address leads on, and its page reads as early
const opened = leadsTo(location.pathname, {})?.to ?? location.pathname
if (opened === '/results/impact') {
  void queryClient.infiniteQuery(impactShippedQuery(bootImpactWindow(location.search), '')).catch(() => undefined)
}
void queryClient.query(needsQuery).catch(() => undefined)
void queryClient.query(yoursQuery).catch(() => undefined)
if (location.pathname === '/') void queryClient.query(nowQuery(bootWindow(location.search))).catch(() => undefined)
if (location.pathname === '/results/fast') {
  void queryClient.query(pulseQuery).catch(() => undefined)
  void queryClient.query(planRoadmapQuery).catch(() => undefined)
}

// Work's code, not its data, waits until the page is idle: a `g c` or a tap finds the graph loaded, and no read is asked for it
const whenIdle = (run: () => void) =>
  'requestIdleCallback' in window ? window.requestIdleCallback(run, { timeout: 4000 }) : setTimeout(run, 1500)
whenIdle(() => {
  void router.loadRouteChunk(router.routesById['/work/'])
  void import('@/components/chain/graph')
})

const SNAPSHOT_EXCLUDED = new Set([
  'artifact',
  'issue',
  'story',
  'screen',
  'tree',
  'spans',
  'chat',
  'thread',
  'ship-picture',
])

createRoot(root).render(
  <StrictMode>
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: SNAPSHOT_MAX_AGE_MS,
        buster: __BUILD_ID__,
        // an artifact's text can be a megabyte and an Issue's detail carries its whole timeline, notes and signal text: both stay out of the snapshot, and so does the since read (a restored count would be of an older visit)
        dehydrateOptions: {
          shouldDehydrateQuery: (query) =>
            defaultShouldDehydrateQuery(query) &&
            !SNAPSHOT_EXCLUDED.has(String(query.queryKey[0])) &&
            // every older artifact would not fit localStorage beside the rest
            query.queryKey[1] !== 'older',
        },
      }}
      // the snapshot is a first paint, not an answer: restoring refetches everything, and hydrate keeps the newer dataUpdatedAt, so an answer already fetched is never replaced by it
      onSuccess={() => void queryClient.invalidateQueries(undefined, { cancelRefetch: false })}
    >
      {/* the link basalt-ui's `href` props render through, so a card opens its route without a document load */}
      <BasaltProvider
        link={routerDefaults().link}
        locale="en-GB"
        timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone}
      >
        <RouterProvider router={router} />
        {/* above the writing box of a chat, never over one of its buttons */}
        <ToastHost position="bottom-center" />
      </BasaltProvider>
    </PersistQueryClientProvider>
  </StrictMode>,
)
