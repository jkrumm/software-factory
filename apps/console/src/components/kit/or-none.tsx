import type { ReactNode } from 'react'

/** A fact the factory does not hold reads "None", muted. A counted zero is a value. */
export const orNone = (value: ReactNode): ReactNode =>
  value === null || value === undefined || value === '' || value === false ? (
    <span className="text-muted-foreground">None</span>
  ) : (
    value
  )
