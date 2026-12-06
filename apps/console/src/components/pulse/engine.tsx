// fallow-ignore-file unused-file -- mounted by row wv-pulse-compose, which places it on the Pulse
import type { AccountsView, MachinesModel, PulseModel } from '@software-factory/contract'
import type { QueryStateLike } from 'basalt-ui/cards'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { Meter } from 'basalt-ui/ui/meter'
import { Status } from 'basalt-ui/ui/status'
import { meterTone } from '@/components/kit/tone'
import { type EngineHost, engineLine } from '@/lib/pulse-page'

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)

/** One of the four readings: its name over its words. */
function Reading({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <section aria-label={name} className="flex min-w-0 flex-col gap-1.5">
      <p className="text-xs text-muted-foreground">{name}</p>
      {children}
    </section>
  )
}

/** A share as a bar with its percent beside it; a figure nobody read is a dash. */
function Share({ label, percent, tone }: { label: string; percent: number | null; tone?: 'neutral' | 'warn' | 'bad' }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      <span className="w-9 shrink-0 text-muted-foreground">{label}</span>
      <div className="min-w-0 flex-1">
        {percent === null ? (
          <span className="text-muted-foreground">–</span>
        ) : (
          <Meter
            bare
            sentence={`${label} ${Math.round(percent)} %`}
            value={percent}
            max={100}
            tone={tone ?? meterTone(percent / 100)}
          />
        )}
      </div>
      <span className="w-10 shrink-0 text-right tabular-nums">
        {percent === null ? '' : `${Math.round(percent)} %`}
      </span>
    </div>
  )
}

const PRESSURE_TONE = { normal: 'neutral', warning: 'warn', critical: 'bad' } as const

function Host({ host }: { host: EngineHost | null }) {
  if (!host) return <span className="text-sm text-muted-foreground">Not read</span>
  return (
    <div className="flex flex-col gap-1.5">
      <Share label="CPU" percent={host.cpu} />
      <Share label="Mem" percent={host.memory} tone={host.pressure ? PRESSURE_TONE[host.pressure] : 'neutral'} />
    </div>
  )
}

/**
 * The engine in one card: the pace against the median hour, what limits the ready work, the host's CPU and memory and
 * where each login ends. Desk only; the tablet keeps the pace and the limit in the header's flow line. The detail of
 * each reading is on Capacity.
 */
export function EngineCard({
  pulse,
  machines,
  accounts,
  query,
  now,
}: {
  pulse?: PulseModel
  machines?: MachinesModel
  accounts?: AccountsView
  query: QueryStateLike
  now: Date
}) {
  const words = pulse ? engineLine({ pulse, machines, accounts, now }) : null
  return (
    <Card flush data-testid="pulse-engine" className="min-w-0">
      <CardBand
        title="Engine"
        headingLevel={2}
        wrap
        info="The pace of shipping against the median hour of the last 7 days (the tick on the bar), the resource that holds the most ready Issues (the test line is the steps that stand in line for a test slot, the lead aim how many leads the host takes now), the CPU and memory of the host, and when each login ends, marked under 14 days. Capacity has the detail."
      />
      <CardPhase phase={query} className="flex flex-col" skeleton={{ height: 122 }}>
        <Inset className="grow">
          {words ? (
            <div className="@container">
              <div className="grid gap-x-6 gap-y-4 py-3 pr-3 @regular:grid-cols-2 @wide:grid-cols-4">
                <Reading name="Pace">
                  <Status tone={words.pace.tone}>{words.pace.word}</Status>
                  <Meter
                    bare
                    sentence={words.pace.line}
                    value={words.pace.hour}
                    max={Math.max(words.pace.hour, words.pace.median * 2, 1)}
                    target={words.pace.median}
                    tone={words.pace.tone}
                  />
                  <p className="text-sm text-muted-foreground">{words.pace.line}</p>
                </Reading>
                <Reading name="Limit">
                  <p className="text-sm font-medium">{capital(words.limit.word)}</p>
                  <p className="text-sm text-muted-foreground">{words.limit.holds}</p>
                </Reading>
                <Reading name={words.host ? `Host: ${words.host.name}` : 'Host'}>
                  <Host host={words.host} />
                </Reading>
                <Reading name="Logins">
                  {words.logins.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{words.loginNote}</p>
                  ) : (
                    <ul className="flex flex-col gap-1 text-sm">
                      {words.logins.map((login) => (
                        <li key={login.id} className="flex min-w-0 items-center gap-2">
                          <span className="w-16 shrink-0 truncate">{login.id}</span>
                          <span className="min-w-0 flex-1 truncate text-muted-foreground">{login.text}</span>
                          {/* one cell width, so every lamp sits on one line */}
                          <span className="w-16 shrink-0 tabular-nums">
                            <Status tone={login.tone}>{login.status}</Status>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Reading>
              </div>
            </div>
          ) : null}
        </Inset>
      </CardPhase>
    </Card>
  )
}
