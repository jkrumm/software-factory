import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { Meter } from 'basalt-ui/ui/meter'
import { Mark } from '@/components/mark'
import { Part } from '@/components/overview/part'
import type { stuckOf } from '@/lib/at-work'
import { changeId } from '@/lib/mark'
import type { Reading } from '@/lib/sealed'
import { workAt } from '@/lib/work-url'

const LINK =
  'inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 focus-ring pointer-coarse:min-h-11'

/**
 * The one change longest past what its station takes. It never says "stuck": time at a station is no sign that nothing
 * moves. One that needs no eye (a build whose agent is at work) is a quiet line; a loud one has its meter.
 */
export function StuckLine({ reading }: { reading: Reading<{ stuck: ReturnType<typeof stuckOf> }> }) {
  return (
    <section
      aria-label="Long at its station"
      data-testid="overview-stuck"
      data-shot="overview-stuck"
      className="min-w-0"
    >
      <Part name="stuck" reading={reading} height={28}>
        {({ stuck }) =>
          stuck === null ? (
            <p className="text-muted-foreground">Nothing is long at its station.</p>
          ) : (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <Mark
                change={changeId(stuck.lead.number)}
                issue={stuck.lead.number}
                label={`${stuck.lead.short} · ${stuck.lead.words}`}
                state={stuck.lead.loud ? 'stuck' : 'working'}
              />
              <Link
                to="/issues/$id"
                params={{ id: String(stuck.lead.number) }}
                className={cn(
                  'inline-flex min-h-6 items-center rounded-sm focus-ring hover:underline pointer-coarse:min-h-11',
                  stuck.lead.loud ? 'text-lg font-semibold' : 'text-sm font-medium',
                )}
              >
                {stuck.lead.short}
              </Link>
              <p className="min-w-0 text-sm text-muted-foreground tabular-nums">
                {stuck.lead.words}. {stuck.lead.say}
              </p>
              {stuck.lead.loud ? (
                <span className="w-20 shrink-0">
                  <Meter
                    bare
                    sentence={`${stuck.lead.short}: ${stuck.lead.words}`}
                    value={stuck.lead.here}
                    max={Math.max(stuck.lead.here, stuck.lead.usual) * 1.1}
                    target={stuck.lead.usual}
                    tone="warn"
                  />
                </span>
              ) : null}
              {stuck.more > 0 ? (
                <Link {...workAt('stuck')} className={`${LINK} justify-center text-sm pointer-coarse:min-w-11`}>
                  {stuck.more} more
                </Link>
              ) : null}
            </div>
          )
        }
      </Part>
    </section>
  )
}
