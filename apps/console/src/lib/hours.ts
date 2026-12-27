// A stretch of hours of the Overview's clock as the address keeps it, `?from=&to=`, as pure functions.

export interface Hours {
  from: string
  to: string
}

/** null: the address names none, or no stretch that ends after it begins. */
export function hoursOfAddress({ from, to }: Partial<Record<'from' | 'to', unknown>>): Hours | null {
  if (typeof from !== 'string' || typeof to !== 'string') return null
  return Date.parse(from) < Date.parse(to) ? { from, to } : null
}
