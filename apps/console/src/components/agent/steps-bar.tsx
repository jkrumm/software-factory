import { cn, vars } from 'basalt-ui/core/cn'
import { lengthWords } from '@/lib/work-lines'
import type { Phase, Segment } from '@/lib/agent'

const KIND_FILL: Record<Segment['kind'], string> = {
  reading: 'kind-reading',
  changing: 'kind-changing',
  checking: 'kind-checking',
  reviewing: 'kind-reviewing',
  landing: 'kind-landing',
  waiting: 'hatch-wait',
}

const markOf = (phase: Phase, waiting: boolean): string => {
  if (phase.state === 'done') return 'bg-muted-foreground'
  if (phase.state === 'ahead') return 'border border-border'
  return waiting ? 'hatch-run border border-brand' : 'bg-brand'
}

/** The five phases of an agent at work: solid is done, blue runs, hatched waits, outline is still to come. */
export function PhaseBar({ phases, waiting }: { phases: readonly Phase[]; waiting: boolean }) {
  return (
    <ol aria-label="Steps" className="flex gap-1">
      {phases.map((phase) => (
        <li
          key={phase.work}
          data-state={phase.state === 'current' && waiting ? 'waiting' : phase.state}
          aria-current={phase.state === 'current' ? 'step' : undefined}
          className="flex min-w-14 shrink basis-0 grow-(--share) flex-col gap-1.5"
          style={vars({ '--share': phase.share })}
        >
          <span aria-hidden="true" className={cn('h-2 rounded-full', markOf(phase, waiting))} />
          <span
            className={cn(
              'flex flex-wrap gap-x-1 text-xs tabular-nums',
              phase.state === 'current' ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            <span>{phase.label}</span>
            {phase.ms >= 60_000 ? <span className="whitespace-nowrap">{lengthWords(phase.ms)}</span> : null}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** The whole of an ended agent's time as one bar in order, with what each kind took. */
export function TimeBar({ segments }: { segments: readonly Segment[] }) {
  const sums = new Map<Segment['kind'], number>()
  for (const segment of segments) sums.set(segment.kind, (sums.get(segment.kind) ?? 0) + segment.ms)
  return (
    <figure aria-label="Time by kind" className="flex flex-col gap-2">
      <div aria-hidden="true" className="flex h-5 gap-px">
        {segments.map((segment) => (
          <span
            key={`${segment.kind}|${segment.from}`}
            className={cn('shrink basis-0 grow-(--share)', KIND_FILL[segment.kind])}
            style={vars({ '--share': segment.share })}
          />
        ))}
      </div>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {[...sums].map(([kind, ms]) => (
          <span key={kind} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('size-2.5 rounded-chip', KIND_FILL[kind])} />
            {kind} {lengthWords(ms)}
          </span>
        ))}
      </figcaption>
    </figure>
  )
}
