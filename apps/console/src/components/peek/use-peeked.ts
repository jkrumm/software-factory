import { useRouterState } from '@tanstack/react-router'
import { peekOf } from '@/lib/peek'

/** The number of the Issue open in the peek, or null. */
export function usePeekedIssue(): string | null {
  return useRouterState({
    select: (state) => {
      const peek = peekOf(state.location.search)
      return peek?.kind === 'issue' ? peek.id : null
    },
  })
}
