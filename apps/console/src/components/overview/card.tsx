import { MiniBars } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { Status } from 'basalt-ui/ui/status'
import { BandLine } from '@/components/overview/band'
import { Part, ReadAt } from '@/components/overview/part'
import type { Reading } from '@/lib/sealed'
import { useCardReadings } from '@/queries/now'
import { NOW_WORDS } from '@software-factory/contract'

/** The oldest of the old readings: the one time the card names. */
const oldestOf = (readings: readonly Reading<unknown>[]): string | null =>
  readings.flatMap((r) => (r.state === 'old' && r.readAt ? [r.readAt] : [])).toSorted()[0] ?? null

function Count({ word, part, reading }: { word: string; part: string; reading: Reading<string> }) {
  return (
    <div className="flex min-w-0 flex-col">
      <Part name={part} reading={reading} height={24} stamp={false}>
        {(value) => <span className="text-base font-semibold tabular-nums">{value}</span>}
      </Part>
      <span className="text-xs text-muted-foreground">{word}</span>
    </div>
  )
}

/**
 * The factory in the rail of every page: what holds it back, the last day by the hour and three counts. The shell draws it
 * as one link to the Overview, so nothing in here takes focus. It counts nothing itself (`GET /v1/now`).
 */
export function FactoryCard() {
  const { now, band, pool, signal } = useCardReadings()
  const { tone } = signal
  const readAt = oldestOf([now.held, now.hours, band, now.shipped, now.atWork, now.queued, now.faults, pool])
  return (
    <section
      aria-label="The factory now"
      data-testid="factory-card"
      data-tone={tone}
      // framed in the rail only: the collapsed rail's popover has a frame of its own
      className="flex min-w-0 flex-col gap-2 rounded-ctrl p-2.5 text-left in-[nav]:ring-1 in-[nav]:ring-border in-[nav]:ring-inset"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">Factory</span>
        {readAt ? <ReadAt at={readAt} /> : null}
      </div>
      <Part name="card-faults" reading={now.faults} height={0} stamp={false}>
        {({ words }) => (words === '' ? null : <Status tone="bad">{words}</Status>)}
      </Part>
      <Part name="card-limit" reading={now.held} height={36} stamp={false}>
        {({ lead, name, his }, { old }) => (
          <>
            {lead === '' ? null : <p className="text-xs text-muted-foreground">{lead}</p>}
            {name === '' ? null : his && !old ? (
              <Status tone="warn">{name}</Status>
            ) : (
              <p className="text-sm text-balance">{name}</p>
            )}
          </>
        )}
      </Part>
      {pool.state === 'failed' ? <p className="text-xs text-muted-foreground">Subscriptions</p> : null}
      <Part name="card-pool" reading={pool} height={0} stamp={false}>
        {({ words, his }, { old }) =>
          words === '' ? null : his && !old ? (
            <Status tone="warn">{words}</Status>
          ) : (
            <p className="text-xs text-muted-foreground">{words}</p>
          )
        }
      </Part>
      <Part name="card-hours" reading={now.hours} height={54} stamp={false}>
        {(bars) => (
          <div className="flex flex-col gap-0.5">
            <p className="text-xs text-muted-foreground">Shipped by the hour, last 24 h</p>
            <MiniBars
              points={bars}
              height={32}
              highlight={-1}
              tooltip={false}
              sentence="Shipped by the hour, the last 24 hours"
            />
          </div>
        )}
      </Part>
      {/* what held each hour, under its bar */}
      <Part name="card-band" reading={band} height={40} stamp={false}>
        {({ buckets }, { old }) => (
          <div className={cn(old && 'grayscale')}>
            <BandLine buckets={buckets} />
          </div>
        )}
      </Part>
      <div className="flex justify-between gap-2 whitespace-nowrap">
        <Count word="shipped, 24 h" part="card-shipped" reading={now.shipped} />
        <Count word={NOW_WORDS.atWork.word} part="card-at-work" reading={now.atWork} />
        <Count word={NOW_WORDS.queued.word} part="card-queued" reading={now.queued} />
      </div>
    </section>
  )
}
