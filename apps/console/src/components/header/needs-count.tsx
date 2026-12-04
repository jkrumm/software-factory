import { Link } from '@tanstack/react-router'
import { useNeeds } from '@/queries/needs'

/** What waits on the owner, in the header; the phone has it as the section bar's badge. */
export function NeedsCount() {
  const count = useNeeds().data?.counts.yours
  if (count === undefined) return null
  return (
    <Link
      to="/needs-you"
      data-testid="header-needs"
      className="whitespace-nowrap rounded-sm px-2 text-sm text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className={count > 0 ? 'font-semibold text-foreground' : undefined}>{count}</span>{' '}
      {count === 1 ? 'needs you' : 'need you'}
    </Link>
  )
}
