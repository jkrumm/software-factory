import { RowList, type RowSize } from 'basalt-ui/cards'

/**
 * The one loading state of the Console: hairline rows at the height of the loaded ones, shown after 300 ms
 * (`data-loading`, styles/index.css), never a slab. `rows` is how many; `height` is the px of the block it
 * stands for, from which the rows follow. `data-skeleton` holds the scroll place (lib/scroll-keep.ts).
 */
export function Loading({
  what = 'this part',
  rows,
  height,
  size = 32,
  className,
}: {
  what?: string
  rows?: number
  height?: number
  size?: RowSize
  className?: string
}) {
  const label = `Loading ${what}`
  return (
    <div aria-busy="true" aria-label={label} data-skeleton="" data-loading="" className={className ?? 'min-w-0'}>
      <RowList
        size={size}
        label={label}
        items={[]}
        phase="loading"
        bodyRows={rows ?? Math.max(1, Math.round((height ?? 96) / size))}
      />
    </div>
  )
}
