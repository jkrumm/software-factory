import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useMemo } from 'react'
import { type Hours, hoursOfAddress } from '@/lib/hours'

/** The stretch the address keeps, and the one write of both its ends: one step of history, so Back ends it. */
export function useHours(): [Hours | null, (hours: Hours | null) => void] {
  const from = useRouterState({ select: (state) => (state.location.search as { from?: unknown }).from })
  const to = useRouterState({ select: (state) => (state.location.search as { to?: unknown }).to })
  const hours = useMemo(() => hoursOfAddress({ from, to }), [from, to])
  const navigate = useNavigate()
  const set = (next: Hours | null) => {
    void navigate({
      to: '.',
      // the page is the same one: the router putting the old scroll position back would move it off what was pressed
      resetScroll: false,
      search: ((prev: Record<string, unknown>) => ({
        ...prev,
        from: next?.from,
        to: next?.to,
        at: undefined,
      })) as never,
    })
  }
  return [hours, set]
}
