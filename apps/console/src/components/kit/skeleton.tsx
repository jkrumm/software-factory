import { cn } from 'basalt-ui/core/cn'
import { Skeleton as Placeholder } from 'basalt-ui/ui/skeleton'
import type { CSSProperties } from 'react'

export interface SkeletonProps {
  /** The final height, so nothing jumps when the content arrives. A number is px. */
  height?: number | `${number}%`
  width?: number | string
  className?: string
}

const length = (size: number | string): string => (typeof size === 'number' ? `${size}px` : size)

/** basalt's placeholder at the final size of the block it stands for; `data-skeleton` holds the scroll place. */
export function Skeleton({ height = 16, width = '100%', className }: SkeletonProps) {
  return (
    <Placeholder
      data-skeleton=""
      height={height}
      className={cn(className, 'w-(--skeleton-w)')}
      style={{ '--skeleton-w': length(width) } as CSSProperties}
    />
  )
}
