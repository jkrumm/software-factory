import { Skeleton as Placeholder } from 'basalt-ui/ui/skeleton'

export interface SkeletonProps {
  /** The final height, so nothing jumps when the content arrives. A number is px. */
  height?: number | string
  width?: number | string
  className?: string
}

/** basalt's placeholder at the final size of the block it stands for; `data-skeleton` holds the scroll place. */
export function Skeleton({ height = 16, width = '100%', className }: SkeletonProps) {
  return <Placeholder data-skeleton="" className={className} style={{ height, width }} />
}
