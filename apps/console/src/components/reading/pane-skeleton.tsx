import { Skeleton } from '@/components/kit/skeleton'

/** An artifact on its way into Reading's pane: its header and its first lines, one column at any width. */
export function PaneSkeleton() {
  return (
    <div aria-busy aria-label="Loading the artifact" className="flex flex-col gap-4 p-4 @regular:px-8">
      <Skeleton height={18} width={260} />
      <Skeleton height={28} width="55%" />
      <Skeleton height={20} width={320} />
      <Skeleton height={32} width="70%" />
      <Skeleton height={16} />
      <Skeleton height={16} />
      <Skeleton height={16} width="85%" />
      <Skeleton height={180} />
    </div>
  )
}
