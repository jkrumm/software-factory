import { Skeleton } from '@/components/kit/skeleton'
import { cn } from 'basalt-ui/core/cn'

/** The page at its final size: the header and its facts, then the tabs and the main column beside the aside. `narrow`: a panel's column, one column wide. */
export function IssueSkeleton({ narrow }: { narrow?: boolean }) {
  return (
    <div aria-busy="true" aria-label="Loading the Issue" className="@container flex flex-col gap-8">
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-3">
          <Skeleton height={20} width={280} />
          <Skeleton height={28} width="60%" />
          <Skeleton height={20} width="40%" />
          <Skeleton height={20} width={200} />
        </div>
        <div
          className={cn('grid grid-cols-2 gap-x-6 gap-y-4 pt-2 @regular:grid-cols-3', !narrow && '@wide:grid-cols-4')}
        >
          {Array.from({ length: 7 }, (_, cell) => (
            <div key={cell} className="grid gap-2">
              <Skeleton height={12} width="40%" />
              <Skeleton height={16} width="70%" />
            </div>
          ))}
        </div>
      </div>
      <div className={cn('grid gap-8', !narrow && '@wide:grid-cols-[minmax(0,1fr)_auto]')}>
        <div className="flex flex-col gap-6">
          <Skeleton height={32} width={380} className="max-w-full" />
          <Skeleton height={20} width="30%" />
          <Skeleton height={30} />
          <div className="grid gap-4 @regular:grid-cols-2">
            {Array.from({ length: 4 }, (_, card) => (
              <div key={card} className={card > 1 ? 'hidden @regular:block' : undefined}>
                <Skeleton height={244} />
              </div>
            ))}
          </div>
          <Skeleton height={160} />
        </div>
        <div className={cn('flex flex-col gap-12', !narrow && '@wide:w-88')}>
          <Skeleton height={432} />
          <Skeleton height={90} />
        </div>
      </div>
    </div>
  )
}
