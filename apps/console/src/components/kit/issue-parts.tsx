import { useFormat } from 'basalt-ui'
import { CheckCircleIcon, ClockIcon, HourglassIcon, type Icon, QueueIcon } from '@phosphor-icons/react'
import { ageWords } from '@/lib/age'
import { cn } from 'basalt-ui/core/cn'
import type { LozengeState } from './lozenge'

const REASON_ICON: Record<LozengeState, Icon> = {
  running: ClockIcon,
  inWork: HourglassIcon,
  notStarted: QueueIcon,
  checking: ClockIcon,
  planned: QueueIcon,
  closed: CheckCircleIcon,
  done: CheckCircleIcon,
  dropped: CheckCircleIcon,
  healed: CheckCircleIcon,
  cancelled: CheckCircleIcon,
}

export function ReasonLine({
  state,
  reason,
  icon,
  title,
  className,
}: {
  state: LozengeState
  reason: string
  icon?: Icon
  title?: string
  className?: string
}) {
  const ReasonIcon = icon ?? REASON_ICON[state]
  return (
    <p className={cn('flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground', className)}>
      <ReasonIcon className="relative top-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere" title={title ?? reason}>
        {reason}
      </span>
    </p>
  )
}

/** The age as a mono `<time>`; the absolute time is its title. */
export function Age({ since, now, className }: { since: string; now: number; className?: string }) {
  const f = useFormat()
  return (
    <time
      dateTime={since}
      title={f.dateTime(new Date(since), 'long')}
      className={cn('font-mono text-xs tabular-nums text-muted-foreground', className)}
    >
      {ageWords(Math.max(0, now - Date.parse(since)))}
    </time>
  )
}

/** The Issue number in mono. */
export function IssueNumber({ number, className }: { number: number; className?: string }) {
  return <span className={cn('font-mono text-xs tabular-nums text-foreground', className)}>#{number}</span>
}
