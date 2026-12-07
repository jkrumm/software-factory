// fallow-ignore-file unused-file -- unmounted from the Pulse; row wv-pulse-clean deletes it
import type { AccountsView, MachinesModel } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import type { QueryStateLike } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { Card, CardBand, CardLink, CardPhase, Inset } from 'basalt-ui/ui/card'
import { Meter } from 'basalt-ui/ui/meter'
import { Status } from 'basalt-ui/ui/status'
import { meterTone } from '@/components/kit/tone'
import { busyPct, STATE_TONES } from '@/lib/capacity'
import { MACHINE_ROLE, machinesTitle, stepWords, subscriptions } from '@/lib/pulse-page'

/** A share as a bar with its percent beside it; a figure nobody read is a dash. */
function Share({ label, percent, tone }: { label: string; percent: number | null; tone?: 'neutral' | 'warn' | 'bad' }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      {label ? <span className="shrink-0 text-muted-foreground">{label}</span> : null}
      <div className="min-w-0 flex-1">
        {percent === null ? (
          <span className="text-muted-foreground">–</span>
        ) : (
          <Meter
            bare
            sentence={`${label || 'Used'} ${Math.round(percent)} %`}
            value={percent}
            max={100}
            tone={tone ?? meterTone(percent / 100)}
          />
        )}
      </div>
      <span className="w-12 shrink-0 text-right tabular-nums">
        {percent === null ? '' : `${Math.round(percent)} %`}
      </span>
    </div>
  )
}

/** The subscriptions: each account's week used, its reset, the forecast and whether it takes work. */
export function SubscriptionsCard({ view, query, now }: { view?: AccountsView; query: QueryStateLike; now: Date }) {
  const read = view ? subscriptions(view, now) : null
  return (
    <Card flush data-testid="pulse-subscriptions" className="min-w-0">
      <CardLink href={navTarget(linkOptions({ to: '/capacity' }))} label="Open the subscriptions on Capacity" />
      <CardBand
        title={read?.title ?? 'Subscriptions'}
        headingLevel={2}
        wrap
        subtitle="Week used, and where the forecast puts it at the reset"
      />
      <CardPhase phase={query} className="flex flex-col" skeleton={{ height: 132 }}>
        <Inset className="grow">
          <ul className="flex flex-col gap-2.5 py-3 pr-3 text-sm">
            {read?.rows.map((row) => (
              <li key={row.id} className="flex min-w-0 flex-col">
                <div className="flex items-center gap-2">
                  <span className="w-16 shrink-0 truncate">{row.id}</span>
                  <Share
                    label=""
                    percent={row.percent}
                    tone={row.tone === 'bad' || row.tone === 'warn' ? row.tone : 'neutral'}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-x-2 pl-18 text-xs text-muted-foreground">
                  <span>{[row.reset, row.forecast, row.stale ? 'old reading' : null].filter(Boolean).join(' · ')}</span>
                  {row.takes ? null : <Status tone="warn">{row.closed ?? 'takes no work'}</Status>}
                </div>
              </li>
            ))}
          </ul>
        </Inset>
      </CardPhase>
    </Card>
  )
}

/** The machines that run work, the mini first, each with CPU and memory as one pair. */
export function MachinesCard({ view, query }: { view?: MachinesModel; query: QueryStateLike }) {
  return (
    <Card flush data-testid="pulse-machines" className="min-w-0">
      <CardLink href={navTarget(linkOptions({ to: '/capacity' }))} label="Open Capacity" />
      <CardBand
        title={view ? machinesTitle(view) : 'Machines'}
        headingLevel={2}
        wrap
        subtitle="CPU amber from 75 %; memory by pressure"
      />
      <CardPhase phase={query} className="flex flex-col" skeleton={{ height: 132 }}>
        <Inset className="grow">
          <ul className="flex flex-col gap-2.5 py-3 pr-3 text-sm">
            {view?.machines.map((machine) => (
              <li key={machine.name} className="flex min-w-0 flex-col">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="w-16 shrink-0 truncate" title={MACHINE_ROLE[machine.role]}>
                    {machine.name}
                  </span>
                  <div className="flex min-w-48 flex-1 flex-col gap-1 @regular:flex-row @regular:gap-3">
                    <Share label="CPU" percent={busyPct(machine.usage.cpuBusyPct)} />
                    <Share
                      label="Mem"
                      percent={machine.usage.memoryUsedPct}
                      tone={
                        machine.usage.memoryPressure === 'critical'
                          ? 'bad'
                          : machine.usage.memoryPressure === 'warning'
                            ? 'warn'
                            : 'neutral'
                      }
                    />
                  </div>
                </div>
                <div className="flex flex-col pl-19 text-xs text-muted-foreground @regular:flex-row @regular:flex-wrap @regular:items-center @regular:gap-x-2">
                  <Status tone={STATE_TONES[machine.state]}>{machine.state}</Status>
                  <span>
                    {[
                      machine.load === null || machine.loadCeiling === null
                        ? null
                        : `load ${machine.load} of ${machine.loadCeiling}`,
                      stepWords(machine),
                      machine.reason,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Inset>
      </CardPhase>
    </Card>
  )
}
