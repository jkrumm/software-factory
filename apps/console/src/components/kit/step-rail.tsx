import { format } from '@/lib/format'
import { CircleIcon, type Icon, WarningCircleIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { Meter } from 'basalt-ui/ui/meter'
import { TONE_TEXT } from './tone'

export interface Step {
  id: string
  /** Default: a circle, or a warning for a failed step. */
  icon?: Icon
  label: string
  /** The time as the caller words it (History: a day and a minute); shown on the right in mono. */
  at: string
  durationMs?: number
  failed?: boolean
  /** The failure's line, shown beneath a failed step. */
  detail?: string
}

export interface StepRailProps {
  steps: Step[]
  className?: string
  /** What a full bar stands for, so several rails share one scale; by default this rail's longest step. */
  longestMs?: number
  /** Let a step's words run to two lines and give the duration bar less room (a narrow panel), instead of one clamped line. */
  wrap?: boolean
}

/** "850 ms", "4.2 s", "3 min": minutes are floored, so a working time reads the same everywhere. */
export function durationWords(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${format.number(ms / 1000, { digits: 1 })} s`
  return `${Math.floor(ms / 60_000)} min`
}

/** A step's duration: hours from two hours on and days from two days on, so a long wait fits its column. */
export function stepSpanWords(ms: number): string {
  if (ms >= 2 * 86_400_000) return `${Math.floor(ms / 86_400_000)} d`
  if (ms >= 2 * 3_600_000) return `${Math.floor(ms / 3_600_000)} h`
  return durationWords(ms)
}

/**
 * One row per step: icon, words, a duration bar scaled to the longest, time on the right. A failure is in the bad tone with
 * its line. The Console's own: basalt-ui's `StepRail` writes its own time, from a number, and has no shared scale.
 */
export function StepRail({ steps, className, wrap, longestMs }: StepRailProps) {
  const longest = Math.max(1, longestMs ?? 0, ...steps.map((step) => step.durationMs ?? 0))
  return (
    <div className={cn('@container', className)}>
      <DividedList ordered padding="compact">
        {steps.map((step) => {
          const StepIcon = step.icon ?? (step.failed ? WarningCircleIcon : CircleIcon)
          return (
            <DividedItem key={step.id} className="flex flex-col gap-1">
              <div className={cn('flex items-center gap-3 text-sm', step.failed && TONE_TEXT.bad)}>
                <StepIcon className="size-4 shrink-0" aria-hidden="true" />
                <span
                  // a long step is cut: the whole line is its tooltip
                  title={step.label}
                  className={cn('min-w-0 flex-1 font-medium', wrap ? 'line-clamp-2 wrap-anywhere' : 'truncate')}
                >
                  {step.label}
                </span>
                {step.durationMs === undefined ? null : (
                  <span className={cn('hidden shrink-0 items-center gap-2 @regular:flex', wrap ? 'w-36' : 'w-64')}>
                    <span className="min-w-0 flex-1">
                      <Meter
                        bare
                        aria-hidden="true"
                        sentence="Share of the longest step"
                        value={step.durationMs / longest}
                        max={1}
                        tone={step.failed ? 'bad' : 'neutral'}
                      />
                    </span>
                    <span className="w-14 shrink-0 text-right font-mono text-xs tabular-nums">
                      {stepSpanWords(step.durationMs)}
                    </span>
                  </span>
                )}
                <span className="w-22 shrink-0 text-right font-mono text-xs tabular-nums">{step.at}</span>
              </div>
              {step.failed && step.detail ? <p className={cn('pl-7 text-sm', TONE_TEXT.bad)}>{step.detail}</p> : null}
            </DividedItem>
          )
        })}
      </DividedList>
    </div>
  )
}
