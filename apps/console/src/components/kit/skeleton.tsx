import { cn } from 'basalt-ui/core/cn'
import { Skeleton as Placeholder } from 'basalt-ui/ui/skeleton'
import type { CSSProperties } from 'react'

export interface SkeletonProps {
  /** The final height, so nothing jumps when the content arrives. A number is px. */
  height?: number | string
  width?: number | string
  className?: string
}

const length = (size: number | string): string => (typeof size === 'number' ? `${size}px` : size)

/** basalt's placeholder at the final size of the block it stands for; `data-skeleton` holds the scroll place. */
export function Skeleton({ height = 16, width = '100%', className }: SkeletonProps) {
  const px = typeof height === 'number'
  return (
    <Placeholder
      data-skeleton=""
      {...(px ? { height } : {})}
      // oxlint-disable-next-line shadcn/no-restyle -- a caller may ask for a share of its box ("100%"), which the px height prop cannot say; upstream:5804
      className={cn(className, 'w-(--skeleton-w)', !px && 'h-(--skeleton-h)')}
      style={{ '--skeleton-h': length(height), '--skeleton-w': length(width) } as CSSProperties}
    />
  )
}
