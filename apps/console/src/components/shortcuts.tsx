import { useHotkey } from 'basalt-ui/shell'
import { KEYNAV_SELECTOR, stepChoice, stepIndex } from '@/lib/shortcuts'

/** Moves the focus to the next (`J`) or previous (`K`) row a page marked with `data-keynav`; Enter then opens it. */
export function useListKeys(): void {
  const step = (by: 1 | -1) => {
    // a dialog over the page (the shortcut list, the palette) has the keys: nothing moves behind it
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
    const rows = [...document.querySelectorAll<HTMLElement>(KEYNAV_SELECTOR)].filter(
      (row) => row.offsetParent !== null || row.getClientRects().length > 0,
    )
    const active = document.activeElement
    const current = rows.findIndex((row) => row === active || row.contains(active))
    const next = rows[stepIndex(current, rows.length, by)]
    if (!next) return
    next.focus({ preventScroll: true })
    next.scrollIntoView({ block: 'nearest' })
  }
  useHotkey('J', () => step(1))
  useHotkey('K', () => step(-1))
}

/** `[` and `]` step a chart's window through its ordered choices (shorter, longer); the ends hold. */
export function useWindowKeys<T>(choices: readonly T[], value: T, onChange: (next: T) => void): void {
  useHotkey('[', () => onChange(stepChoice(choices, value, -1)))
  useHotkey(']', () => onChange(stepChoice(choices, value, 1)))
}
