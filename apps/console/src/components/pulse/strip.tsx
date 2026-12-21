import { shotState } from 'basalt-ui/data'
import { StatCell, StatGroup } from 'basalt-ui/cards'
import { Sparkline } from 'basalt-ui/charts'
import { format } from '@/lib/format'
import { LANGUAGE } from '@/lib/language.gen'
import { meanOfFullDays, percentAgainst } from '@/lib/pulse-page'
import { dryWords, planNext, runwayWords } from '@/lib/runway'
import { usePulse } from '@/queries/pulse'
import { useFlowTrend } from '@/queries/work'

const dayLabel = (day: string): string => format.date(Date.parse(day), 'day', { timeZone: 'UTC' })
const timeLabel = (at: string): string => format.time(Date.parse(at), { hour: '2-digit', minute: '2-digit' })

/**
 * The factory at a glance, four figures each against its base: how long the queued work lasts, how many leads work now,
 * what shipped in 24 hours and what is queued to start. The figures are the pulse read's, so the strip, the runway table and
 * the activity chart never name two different numbers; the trend under Leads at work is the last 24 hours in 20 minutes.
 */
export function StatusStrip({ now }: { now: number }) {
  const query = shotState(usePulse())
  const trend = useFlowTrend('24h', '20m')
  const pulse = query.data
  const runway = pulse?.runway
  const all = runway?.all
  const atWork = pulse?.states.running.count ?? null
  const day = trend.data?.buckets.map((b) => ({ value: b.withLead.avg, label: timeLabel(b.at) })) ?? []
  const dayMean = day.length === 0 ? 0 : day.reduce((sum, p) => sum + p.value, 0) / day.length
  const shippedMean = all ? meanOfFullDays(all.shipped) : 0
  const shippedChange = runway ? percentAgainst(runway.shipped24h, shippedMean) : null
  const toStart = all ? all.ready + all.blocked : null
  const dry = all ? dryWords(all, now) : null
  const atWorkChange = atWork === null || dayMean === 0 ? null : atWork - dayMean
  return (
    <div data-testid="pulse-strip" data-shot="pulse-strip" className="min-w-0">
      <StatGroup variant="strip" label="The factory now">
        <StatCell
          title="Runway"
          info={`${LANGUAGE.runway}. Every lead's pace together over the work filed now; dated checks and what waits on you are not in it.`}
          phase={query}
          value={all ? runwayWords(all) : null}
          status={
            all
              ? planNext(all)
                ? { tone: 'warn', label: 'Under a day' }
                : { tone: 'good', label: 'Supplied' }
              : undefined
          }
          sub={dry ?? undefined}
        />
        <StatCell
          title="Leads at work"
          info="Issues a lead works on now, the watch after a deploy included. The line is the last 24 hours in 20 minutes."
          phase={query}
          value={atWork}
          delta={
            atWorkChange === null
              ? undefined
              : {
                  value: `${Math.abs(atWorkChange) < 0.05 ? '±' : atWorkChange > 0 ? '+' : '−'}${format.number(Math.abs(atWorkChange), { maximumFractionDigits: 1 })}`,
                  polarity: 'neutral',
                  label: 'vs 24 h mean',
                }
          }
          chart={(box) => (
            <Sparkline
              points={day}
              height={box.height}
              form="area"
              format={(v) => format.number(v, { maximumFractionDigits: 1 })}
              sentence={`Leads at work over the last 24 hours, ${format.number(dayMean, { maximumFractionDigits: 1 })} on average`}
            />
          )}
        />
        <StatCell
          title="Shipped in 24 h"
          info="Issues closed done or healed in 24 hours, against the mean of the full days before today. The line is 14 days."
          phase={query}
          value={runway ? runway.shipped24h : null}
          delta={
            shippedChange === null
              ? undefined
              : {
                  value: shippedChange,
                  polarity: 'up-good',
                  label: `vs ${format.number(shippedMean, { maximumFractionDigits: shippedMean < 10 ? 1 : 0 })} a day`,
                }
          }
          chart={(box) => (
            <Sparkline
              points={(all?.shipped ?? []).map((d) => ({ value: d.count, label: dayLabel(d.day) }))}
              height={box.height}
              sentence="Issues shipped per day over the last 14 days, the last day so far"
            />
          )}
        />
        <StatCell
          title="Up next"
          info="Issues a lead can take next: free to start, or behind another Issue. The chart's Not started also holds dated checks and held Issues."
          phase={query}
          value={toStart}
          status={
            toStart === null
              ? undefined
              : toStart === 0
                ? { tone: 'warn', label: 'Empty' }
                : { tone: 'neutral', label: `${all?.ready ?? 0} free to start` }
          }
        />
      </StatGroup>
    </div>
  )
}
