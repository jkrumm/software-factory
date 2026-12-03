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

// iOS and iPadOS zoom on focus of a field under 16px: maximum-scale=1 stops it (the clause basalt's themeScript carried).
;(function () {
  const ua = navigator.userAgent
  if (!(/iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1))) return
  function lockZoom() {
    const viewport = document.querySelector('meta[name="viewport"]')
    if (viewport && !/maximum-scale/.test(viewport.content)) viewport.content += ', maximum-scale=1'
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', lockZoom)
  else lockZoom()
})()
