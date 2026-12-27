import { Link } from '@tanstack/react-router'
import { useYours } from '@/queries/yours'

/** What is his, in the header, only while something is; the phone has it as the section bar's badge. */
export function YoursCount() {
  const count = useYours().data?.head.count
  if (!count) return null
  return (
    <Link
      to="/yours"
      data-testid="header-yours"
      className="whitespace-nowrap rounded-sm px-2 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center pointer-coarse:gap-1 text-sm text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="font-semibold text-foreground">{count}</span> yours
    </Link>
  )
}
