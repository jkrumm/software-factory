/**
 * The one column track of the lists of Yours, so a matter and a settled line stand in the same columns: the sign, the name,
 * the product, the kind or the time, and at the right end the minutes or the way back. The second and third show where
 * the list's own column is wide enough (`@container` on it).
 */
export const TRACK = {
  row: 'flex min-h-12 min-w-0 items-center gap-3 px-2 py-2',
  sign: 'flex w-4 shrink-0 justify-center',
  name: 'grid min-w-0 flex-1 gap-0.5',
  product: 'hidden w-28 shrink-0 truncate text-sm text-muted-foreground @regular:block',
  kind: 'hidden w-24 shrink-0 text-sm text-muted-foreground @regular:block',
  end: 'flex shrink-0 justify-end text-right text-sm tabular-nums @regular:w-24',
} as const
