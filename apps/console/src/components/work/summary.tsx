import { Link, linkOptions } from '@tanstack/react-router'
import { StatCell, StatGroup } from 'basalt-ui/cards'
import { cn } from 'basalt-ui/core/cn'
import { navTarget } from 'basalt-ui/router'
import { Skeleton } from '@/components/kit/skeleton'
import { LINK } from '@/components/project/parts'
import { limitHeadline, limitHolds, runwayWords } from '@/lib/capacity'
import { usePulse } from '@/queries/pulse'
import {
  NOTHING_STUCK,
  oldestOf,
  readyBreakdown,
  stateCounts,
  STATE_WORDS,
  stuckOf,
  stuckVerdict,
  type Stuck,
  type WorkRow,
} from '@/lib/work'
import { spanWords } from '@/lib/work-table'

const OPEN = ['running', 'waiting', 'ready', 'held'] as const
/** how many stuck Issues are named before the rest are counted */
const NAMED = 3

/**
 * The count of each state, each a filter of the list, with one verdict: for Waiting and Held how many of them the Pulse
 * calls stuck, for the others the longest time in the state.
 */
function StateCounts({
  rows,
  picked,
  failed,
  stuck,
}: {
  rows: readonly WorkRow[] | undefined
  picked: readonly string[]
  failed: boolean
  /** what the Pulse calls stuck */
  stuck: readonly Stuck[] | undefined
}) {
  const counts = rows ? stateCounts(rows) : null
  const numbers = new Set(stuck?.map((entry) => entry.number))
  const drains = stuck?.filter((entry) => entry.number === null).length ?? 0
  const phase = rows ? 'ready' : failed ? ({ tag: 'error', message: 'Not loaded' } as const) : 'loading'
  return (
    <StatGroup variant="strip" label="Open Issues by state">
      {OPEN.map((state) => {
        const on = picked.length === 1 && picked[0] === state
        const longest = rows ? oldestOf(rows, state) : null
        const named = rows && stuck ? rows.filter((row) => row.state === state && numbers.has(row.number)).length : null
        const age = longest === null ? null : `longest ${longest < 60_000 ? '<1 min' : spanWords(longest)}`
        const verdict =
          stuckVerdict(state, named, drains) ?? (age ? ({ tone: 'neutral', label: age } as const) : undefined)
        return (
          <StatCell
            key={state}
            title={STATE_WORDS[state]}
            value={counts ? counts[state] : null}
            phase={phase}
            href={navTarget(
              linkOptions({
                to: '/work',
                search: ((prev: Record<string, unknown>) => ({
                  ...prev,
                  state: on ? undefined : state,
                  reason: undefined,
                })) as never,
              }),
            )}
            {...(verdict ? { status: verdict } : {})}
          />
        )
      })}
    </StatGroup>
  )
}

/**
 * What the list is for, above it and factory-wide: the count of each state (left out where the view counts them itself),
 * what holds the Ready work and whether it lasts, and the Issues that are stuck. Nothing is said of work not loaded.
 */
export function WorkSummary({
  rows,
  picked,
  figures,
  failed,
}: {
  rows: readonly WorkRow[] | undefined
  picked: readonly string[]
  figures: boolean
  failed: boolean
}) {
  const pulse = usePulse()
  const limit = pulse.data?.limit ?? null
  const stuck = pulse.data ? stuckOf(pulse.data.exceptions) : []
  // a stale reading may not have seen the holds and limits: it gets no all-clear
  const current = pulse.data !== undefined && !pulse.data.stale
  const breakdown = rows ? readyBreakdown(rows) : ''
  return (
    <section
      aria-label="Where the work stands"
      data-testid="work-summary"
      data-shot="work-summary"
      className="flex flex-col gap-2"
    >
      {figures ? <StateCounts rows={rows} picked={picked} failed={failed} stuck={current ? stuck : undefined} /> : null}
      {/* with nothing open there is no limit or runway to speak of */}
      {rows?.length === 0 ? null : rows && pulse.data ? (
        <div className="flex flex-col gap-0.5 text-sm">
          <p>
            {limit ? (
              <>
                Limit:{' '}
                <Link
                  to="/work"
                  search={(prev: Record<string, unknown>) =>
                    ({ ...prev, state: 'ready', reason: limit.reasons.join(',') }) as never
                  }
                  className={cn(LINK, 'font-medium underline underline-offset-4')}
                >
                  {limitHeadline(limit)}
                </Link>
                <span className="text-muted-foreground">
                  . {limitHolds(limit)} {limit.evidence.map((entry) => entry.words).join(' · ')}
                </span>
              </>
            ) : (
              <span className="text-muted-foreground">
                {current ? limitHolds(null) : 'Limit not known: the reading is stale'}
                {current && breakdown ? ` Ready now: ${breakdown}` : ''}
              </span>
            )}
          </p>
          <p className="text-muted-foreground">{runwayWords(pulse.data.runway)}</p>
          <p
            data-testid="work-stuck"
            className={cn(
              stuck.length === 0 && 'text-muted-foreground',
              stuck.length === 0 && (figures || !current) && 'hidden',
            )}
          >
            {stuck.length === 0 ? NOTHING_STUCK : 'Stuck: '}
            {stuck.slice(0, NAMED).map((entry, at) => (
              <span key={entry.number ?? entry.words}>
                {at > 0 ? ', ' : ''}
                {entry.number === null ? null : (
                  <>
                    <Link
                      to="/issues/$id"
                      params={{ id: String(entry.number) }}
                      className={cn(LINK, 'font-medium underline underline-offset-4')}
                    >
                      #{entry.number}
                    </Link>{' '}
                  </>
                )}
                <span className="text-muted-foreground">{entry.words}</span>
              </span>
            ))}
            {stuck.length > NAMED ? `, and ${stuck.length - NAMED} more` : ''}
          </p>
        </div>
      ) : failed || pulse.error ? (
        <p className="text-sm text-muted-foreground">Limit, runway and stuck work not known</p>
      ) : (
        <Skeleton height={42} width={360} />
      )}
    </section>
  )
}
