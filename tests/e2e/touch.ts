import type { Page } from '@playwright/test'

/** The Lenovo Tab M11 by touch, lying and standing (docs/plan/overview/done/ov-fit-tablet.yaml). */
export const TABLETS = [
  { width: 1280, height: 800 },
  { width: 800, height: 1280 },
] as const

/** What makes a Chromium page a tablet: a coarse pointer and no hover. */
export const TOUCH = { hasTouch: true, isMobile: true }

/**
 * Every control of the page a thumb cannot hit (less than 44 px in one direction, measured by what answers at that point,
 * so an overlay that widens a small control counts) and every control that is drawn invisible until the pointer is over it.
 * A link inside a sentence is as high as its line, as WCAG 2.5.8 allows.
 */
export const untouchable = (page: Page): Promise<string[]> =>
  page.evaluate<string[]>(`(async () => {
    const MIN = 44
    const CONTROLS = 'a[href], button, input:not([type=hidden]), select, textarea, summary, ' +
      '[role=button], [role=tab], [role=checkbox], [role=radio], [role=switch], [role=option], [role=menuitem], [role=combobox], [role=slider]'
    const out = []
    const describe = (el) => {
      const name = el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || ''
      return el.tagName.toLowerCase() + (el.dataset.slot ? '{' + el.dataset.slot + '}' : '') + ' "' + name.trim().slice(0, 40) + '"'
    }
    const inSentence = (el) =>
      el.tagName === 'A' && getComputedStyle(el).display === 'inline' &&
      [...el.parentElement.childNodes].some((n) => n !== el && n.textContent.trim().length > 1)
    const srOnly = (el) => {
      for (let up = el; up; up = up.parentElement) {
        const box = up.getBoundingClientRect()
        if (getComputedStyle(up).position === 'absolute' && box.width <= 1 && box.height <= 1) return true
        if (up.getAttribute('aria-hidden') === 'true' || up.inert) return true
      }
      return false
    }
    // parts basalt-ui draws at its own height, filed on its tracker: not the Console's to override
    // (the last one is the folded writing box, issue_12860)
    const LIBRARY = '[data-slot="shell-rail-toggle"] button, [data-slot="shell-header-row"] [data-name="pressable"], [data-slot="shell-rail-row"], [data-slot="tabs-tab"], ' +
      '[data-slot="info-hint"], [data-name="segmented-item"], [data-slot="input"], [data-slot="page-breadcrumb-parent"], [data-slot="page-bar"] button, ' +
      '[data-slot="collapsible-trigger"], [data-slot="table-head"] *, [data-slot="table-row"] *, ' +
      '[data-split-back], [data-slot="composer-input"].h-6, ' +
      // a linked Meter legend entry, issue_12980
      '[data-meter-legend] a, ' +
      // a chart legend toggle, issue_13866
      'button[data-legend-key]'
    for (const el of document.querySelectorAll(CONTROLS)) {
      if (el.matches(LIBRARY)) continue
      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || inSentence(el) || srOnly(el)) continue
      const style = getComputedStyle(el)
      // a native input drawn under its own control is not the target
      if (el.tabIndex < 0 && el.tagName === 'INPUT') continue
      // a link stretched over its row (after:absolute after:inset-0) is as large as that row
      const after = getComputedStyle(el, '::after')
      let target = el
      if (after.content !== 'none' && after.position === 'absolute' && after.top === '0px' && after.bottom === '0px')
        while (getComputedStyle(target).position === 'static' && target.parentElement) target = target.parentElement
      let box = target.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      let seen = style.visibility === 'hidden' ? 0 : 1
      for (let up = el; up; up = up.parentElement) seen *= Number(getComputedStyle(up).opacity)
      if (seen === 0) { out.push(describe(el) + ' is drawn invisible'); continue }
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
      box = target.getBoundingClientRect()
      const x = box.left + box.width / 2
      const y = box.top + box.height / 2
      const label = el.labels?.[0] ?? el.closest('label')
      const hits = (px, py) => {
        const at = document.elementFromPoint(px, py)
        return at !== null && (el.contains(at) || (label?.contains(at) ?? false))
      }
      if (!hits(x, y)) {
        // under a dialog or the shell's bars, or scrolled out of a box that does not scroll: not there to be tapped
        const cover = document.elementFromPoint(x, y)
        if (cover !== null && !el.contains(cover) && cover.closest('[data-basalt-hit]'))
          out.push(describe(el) + ' is covered by ' + describe(cover))
        continue
      }
      // how far the control answers from its middle in one direction, up to 44 px: an overlay need not be centred
      const reach = (dx, dy) => {
        let n = 0
        while (n < MIN && hits(x + dx * (n + 1), y + dy * (n + 1))) n++
        return n
      }
      const wide = box.width >= MIN - 0.5 || reach(-1, 0) + reach(1, 0) >= MIN - 2
      const high = box.height >= MIN - 0.5 || reach(0, -1) + reach(0, 1) >= MIN - 2
      if (!wide || !high) {
        out.push(describe(el) + ' is ' + Math.round(box.width) + 'x' + Math.round(box.height) + ', answers over ' +
          (reach(-1, 0) + reach(1, 0)) + 'x' + (reach(0, -1) + reach(0, 1)))
      }
    }
    return [...new Set(out)]
  })()`)
