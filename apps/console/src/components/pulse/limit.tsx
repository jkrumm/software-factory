// fallow-ignore-file unused-file -- unmounted from the Pulse; row wv-pulse-clean deletes it
import type { PulseModel } from '@software-factory/contract'
import type { QueryStateLike } from 'basalt-ui/cards'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { Meter } from 'basalt-ui/ui/meter'
import { meterTone } from '@/components/kit/tone'
import { type LimitFigure, limitWords } from '@/lib/pulse-page'

/** One reading with its bar where there is a ceiling. */
function Reading({ figure, quiet }: { figure: LimitFigure; quiet?: boolean }) {
  return (
    // the reading over its bar: every track is the card's width, so they compare
    <div className="flex flex-col gap-0.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">{figure.label}</span>
        <span className="text-right tabular-nums">{figure.text}</span>
      </div>
      {figure.meter ? (
        <Meter
          bare
          sentence={`${figure.label}: ${figure.text}`}
          value={figure.meter.value}
          max={figure.meter.max}
          // what is not the limit is graphite: a full test line the rules call clear is no warning
          tone={quiet ? 'neutral' : meterTone(figure.meter.max > 0 ? figure.meter.value / figure.meter.max : 0)}
        />
      ) : null}
    </div>
  )
}

/** The likely limit: the resource that holds the most ready Issues, its figures, what is not it and what would help. */
export function LimitCard({ pulse, query }: { pulse?: PulseModel; query: QueryStateLike }) {
  const words = pulse ? limitWords(pulse) : null
  return (
    <Card flush data-testid="pulse-limit" className="min-w-0">
      <CardBand
        title={words?.title ?? 'Likely limit'}
        headingLevel={2}
        wrap
        subtitle={words?.holds ?? undefined}
        info="The queue reason that keeps the most ready Issues from starting, with its own figures. Held Issues are never a limit. The lead aim is how many leads the host takes now; the test line is the steps for a test slot, long when more stand in it than run, for longer than a step takes."
      />
      <CardPhase phase={query} className="flex flex-col" skeleton={{ height: 196 }}>
        <Inset className="grow">
          {words ? (
            <div className="flex flex-col gap-2.5 py-3 pr-3 text-sm">
              {words.evidence.length === 0 ? <p>{words.sentence}</p> : null}
              {words.evidence.map((evidence) => (
                <div key={evidence.reason} className="flex flex-col gap-1.5">
                  {evidence.figures.length === 0 || evidence.reason === 'aim' ? <p>{evidence.words}</p> : null}
                  {evidence.figures.map((figure) => (
                    <Reading key={figure.key} figure={figure} />
                  ))}
                </div>
              ))}
              {words.help ? <p>{words.help}</p> : null}
              {words.clear.length ? (
                <div className="flex flex-col gap-1.5">
                  <p className="text-muted-foreground">Not the limit</p>
                  {words.clear.map((figure) => (
                    <Reading key={figure.key} figure={figure} quiet />
                  ))}
                </div>
              ) : words.not ? (
                <p className="text-muted-foreground">Not the limit: {words.not}.</p>
              ) : null}
            </div>
          ) : null}
        </Inset>
      </CardPhase>
    </Card>
  )
}
