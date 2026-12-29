// Sets data-theme before first paint from the scheme the user stored (src/lib/theme.ts: persisted('console-theme'), kept as
// basalt:console-theme; a browser that has not opened the Console since still holds it under console-theme).
// Classic and synchronous, same origin: the Console's script-src 'self' allows it, no inline script or hash needed.
;(function () {
  let stored = null
  try {
    const kept = JSON.parse(localStorage.getItem('basalt:console-theme') || 'null')
    stored = kept?.v === 1 ? kept.value : localStorage.getItem('console-theme')
  } catch {
    // storage unavailable or unreadable: the system decides
  }
  const dark = stored === 'dark' || (stored !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
})()

// A full load can lose a script of the app (Chromium has cancelled some that the service worker served), and then the app
// never starts: the page loads once more by itself, and says so if that loses one too. Here, because this file is the one
// that blocks the parser: it listens before any module is asked for.
;(function () {
  const reloaded = 'console-boot-reload'
  let failed = false
  function say() {
    const note = document.createElement('div')
    note.setAttribute('role', 'alert')
    note.style.cssText = 'padding:24px;font:16px/1.5 system-ui,sans-serif'
    const text = document.createElement('p')
    text.textContent = 'The Console did not load completely, even after one automatic reload.'
    const again = document.createElement('button')
    again.textContent = 'Reload Console'
    again.style.cssText =
      'min-height:44px;padding:0 16px;font:inherit;margin-top:12px;border:1px solid;border-radius:8px'
    again.addEventListener('click', () => location.reload())
    note.append(text, again)
    document.getElementById('root').replaceChildren(note)
  }
  // a resource's error does not bubble: heard on the way down
  addEventListener(
    'error',
    (event) => {
      const script = event.target
      if (failed || !(script instanceof HTMLScriptElement) || script.type !== 'module') return
      failed = true
      try {
        if (!sessionStorage.getItem(reloaded)) {
          sessionStorage.setItem(reloaded, '1')
          location.reload()
          return
        }
      } catch {
        // no storage, so no way to count the reloads: say it instead
      }
      if (document.readyState === 'loading') addEventListener('DOMContentLoaded', say)
      else say()
    },
    true,
  )
  addEventListener('load', () => {
    try {
      if (!failed) sessionStorage.removeItem(reloaded)
    } catch {
      // nothing was stored
    }
  })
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
