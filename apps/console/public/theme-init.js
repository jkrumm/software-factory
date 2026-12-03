// Sets data-theme before first paint from the scheme the user stored (src/lib/theme.ts, key console-theme).
// Classic and synchronous, same origin: the Console's script-src 'self' allows it, no inline script or hash needed.
;(function () {
  let stored = null
  try {
    stored = localStorage.getItem('console-theme')
  } catch {
    // storage unavailable: the system decides
  }
  const dark = stored === 'dark' || (stored !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
})()
