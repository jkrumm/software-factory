import { useState } from 'react'

/** The list as it was while a mouse is over it (`under`), so that no row moves under the pointer. */
export function useKept<T>(value: T, under: boolean): T {
  const [kept, setKept] = useState(value)
  if (!under && kept !== value) setKept(value)
  return under ? kept : value
}
