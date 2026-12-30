import { CircleIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { changeMarkVariants, type ChangeState } from 'basalt-ui/ui/change-mark'
import type { Station } from '@/lib/work-list'

/** The one mark of a change as a row's sign, by where the change stands. */
const mark = (state: ChangeState) =>
  function Mark({ className }: { className?: string }) {
    return <span aria-hidden data-state={state} className={cn(changeMarkVariants({ state }), className)} />
  }

const WORKING = mark('working')

/** `asks` is a plain dot, inked by the row's `info` tone: a matter is no change. */
const Asks = ({ className }: { className?: string }) => (
  <CircleIcon aria-hidden weight="fill" className={cn('p-1', className)} />
)

export const SIGNS: Record<Station, ReturnType<typeof mark>> = {
  stuck: mark('stuck'),
  asks: Asks,
  building: WORKING,
  checking: WORKING,
  reviewing: WORKING,
  landing: WORKING,
  going_live: WORKING,
  unknown: WORKING,
  proving: WORKING,
  can_start: mark('ready'),
  cannot: mark('blocked'),
  aside: mark('blocked'),
}

/** A change that shipped: the grey square, on the Ended page. */
export const SHIPPED_SIGN = mark('shipped')
