// Imported by the generated service worker (vite.config.ts). The worker calls skipWaiting() by itself; this lets the page
// ask again when it is still waiting (lib/update.ts).
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
})
