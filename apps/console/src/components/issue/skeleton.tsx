import { Skeleton } from '@/components/kit/skeleton'
import { cn } from 'basalt-ui/core/cn'

/** The page at its final size: the head, then what it brings beside what surrounds it. `narrow`: a panel's column, one column wide. */
export function IssueSkeleton({ narrow }: { narrow?: boolean }) {
  return (
    <div aria-busy="true" aria-label="Loading the Issue" className="@container flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <Skeleton height={32} width="60%" />
        <Skeleton height={16} width={260} />
      </div>
      <div className={cn('grid gap-8', !narrow && '@wide:grid-cols-3')}>
        <div className={cn('flex min-w-0 flex-col gap-6', !narrow && '@wide:col-span-2')}>
          <Skeleton height={20} width="70%" />
          <Skeleton height={220} />
          <Skeleton height={30} />
          <Skeleton height={30} />
        </div>
        <div className="flex flex-col gap-8">
          <Skeleton height={90} />
          <Skeleton height={160} />
        </div>
      </div>
    </div>
  )
}
