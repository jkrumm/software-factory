import { NO_LIMIT, type BottleneckModel, type LimitKind, limitNowWords } from '@software-factory/contract'
import { useControl, useNow } from 'basalt-ui'
import { BandStrip } from 'basalt-ui/charts'
import { EmptyState, Section } from 'basalt-ui/page'
import { ControlHome, useLocalControl } from 'basalt-ui/controls'
import { Segmented } from 'basalt-ui/ui/segmented'
import { SERIES } from '@/components/kit/series'
import { Part } from '@/components/overview/part'
import { capital, limitColor, panelAt, runningHour } from '@/lib/limit-room'
import { type Reading, timeWords } from '@/lib/sealed'

const SPANS = [
  { value: '24', label: '24 hours' },
  { value: '72', label: '3 days' },
] as const

type Span = (typeof SPANS)[number]['value']

/** The limit of each past hour, named on its stretch; a click opens that hour's panel. */
export function LimitStrip({ reading, onAt }: { reading: Reading<BottleneckModel>; onAt: (at: string) => void }) {
  const [span, setSpan] = useControl(useLocalControl<Span>('24'))
  return (
    <Section
      title="What held it back"
      end={
        <ControlHome home="view-mode">
          <Segmented size="sm" aria-label="Span" options={SPANS} value={span} onValueChange={setSpan} />
        </ControlHome>
      }
    >
      <Part name="held" reading={reading} height={96}>
        {(model) => <Strip model={model} hours={Number(span)} onAt={onAt} />}
      </Part>
    </Section>
  )
}

function Strip({ model, hours, onAt }: { model: BottleneckModel; hours: number; onAt: (at: string) => void }) {
  const now = useNow(60_000)
  // oldest first, as the server sends them: ended hours only, so the running one is added with this minute's limit
  const running = { hour: runningHour(now), kind: model.kind === 'unknown' ? null : model.kind }
  const shown = [...model.held.hours.slice(1 - hours), running]
  const counts = new Map<LimitKind, number>()
  for (const { kind } of shown) if (kind && !NO_LIMIT.has(kind)) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  const named = new Map(model.held.totals.map((total) => [total.kind, total.words]))
  const words = (kind: LimitKind) => capital(named.get(kind) ?? limitNowWords(kind))
  const totals = [...counts].toSorted((a, b) => b[1] - a[1])
  if (totals.length === 0) return <EmptyState tier="line" cause="No limit in these hours." />
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-sm text-muted-foreground tabular-nums">
        {totals.map(([kind, n]) => `${words(kind)} ${n} h`).join(' · ')}
      </p>
      <BandStrip
        label="The limit of each hour"
        height={56}
        labels
        data={shown}
        x={{ value: (one) => new Date(one.hour), format: (at) => timeWords(new Date(at).toISOString(), now) }}
        states={[
          ...[...new Set(shown.flatMap(({ kind }) => kind ?? []))].map((kind) => ({
            key: kind as string,
            label: words(kind),
            color: limitColor(kind),
          })),
          { key: 'none', label: 'Not judged', color: SERIES.blank },
        ]}
        absentState="none"
        getBand={(one) => ({ state: one.kind ?? 'none' })}
        selection={{
          selected: null,
          onSelect: (stretch) => {
            if (stretch)
              onAt(
                panelAt(stretch.last.hour === running.hour ? stretch.last.hour : stretch.first.hour.slice(0, 13), now),
              )
          },
        }}
      />
    </div>
  )
}
