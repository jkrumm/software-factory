import { useHotkey } from 'basalt-ui/shell'
import { KEYNAV_SELECTOR, stepChoice, stepIndex } from '@/lib/shortcuts'

/** Moves the focus to the next (`J`) or previous (`K`) row of `KEYNAV_SELECTOR`; Enter then opens it. */
export function useListKeys(): void {
  const step = (by: 1 | -1, event: KeyboardEvent) => {
    // the palette and the shortcut list have the keys: nothing moves behind them. By name, as a row's own preview is a dialog too
    if (document.querySelector('[data-slot="command-palette"], [data-slot="shortcut-overlay"]')) return
    const rows = [...document.querySelectorAll<HTMLElement>(KEYNAV_SELECTOR)].filter(
      (row) => row.offsetParent !== null || row.getClientRects().length > 0,
    )
    // the row the key left: a flat list has moved its own focus by now, and stops at its last row
    const active = event.target === document.body ? document.activeElement : event.target
    const current = rows.findIndex((row) => row === active || row.contains(active as Node | null))
    const next = rows[stepIndex(current, rows.length, by)]
    if (!next) return
    next.focus({ preventScroll: true })
    // a writing box stuck to the foot lies over the scroll area, which `nearest` counts as in view. A margin on the row
    // and not a padding on the area: that would move the page while he types in the box itself
    // the whole row, which a row's link is smaller than
    const row = next.closest<HTMLElement>('li, tr') ?? next
    row.style.scrollMarginBottom = `${document.querySelector<HTMLElement>('main [data-foot-box]')?.offsetHeight ?? 0}px`
    row.scrollIntoView({ block: 'nearest' })
  }
  useHotkey('J', (event) => step(1, event))
  useHotkey('K', (event) => step(-1, event))
}

/** `[` and `]` step a chart's window through its ordered choices (shorter, longer); the ends hold. */
export function useWindowKeys<T>(choices: readonly T[], value: T, onChange: (next: T) => void): void {
  useHotkey('[', () => onChange(stepChoice(choices, value, -1)))
  useHotkey(']', () => onChange(stepChoice(choices, value, 1)))
}
