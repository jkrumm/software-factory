// fallow-ignore-file unused-file -- unmounted from the Pulse; row wv-pulse-clean deletes it
import { PULSE_STATES, type PulseModel, type PulseState } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import type { QueryStateLike } from 'basalt-ui/cards'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { navTarget } from 'basalt-ui/router'
import { Meter } from 'basalt-ui/ui/meter'
import { openTotal, STATE_MEANS, STATE_WORD, stateReasons } from '@/lib/pulse-page'

/** The tone of each state's part: running in the accent (a lead works there now), the rest quieter in turn. */
const PART = {
  running: { tone: 'accent', quiet: false },
  waiting: { tone: 'warn', quiet: true },
  ready: { tone: 'neutral', quiet: false },
  held: { tone: 'neutral', quiet: true },
} as const satisfies Record<PulseState, { tone: 'accent' | 'warn' | 'neutral'; quiet: boolean }>

/**
 * One bar of all open work in the four states, which exclude each other. With `linked` each part and its legend entry opens Work
 * on that state's Issues; without it the bar is a picture, for a place that is itself a button.
 */
export function WorkBar({ pulse, linked }: { pulse: PulseModel; linked?: boolean }) {
  return (
    <Meter
      sentence={`Open work: ${PULSE_STATES.map((state) => `${pulse.states[state].count} ${state}`).join(', ')}`}
      caption=""
      parts={PULSE_STATES.map((state) => ({
        label: STATE_WORD[state],
        value: pulse.states[state].count,
        ...PART[state],
        ...(linked ? { href: navTarget(linkOptions({ to: '/work', search: { state } as never })) } : {}),
      }))}
    />
  )
}

/** Each state with what it waits on; the line opens Work on its Issues, as the bar's part does. */
function StateLinks({ pulse }: { pulse: PulseModel }) {
  return (
    <ul className="grid gap-x-4 @regular:grid-cols-2">
      {PULSE_STATES.map((state) => (
        <li key={state} className="min-w-0">
          <Link
            to="/work"
            search={{ state } as never}
            data-segment={state}
            data-keynav=""
            className="flex min-w-0 items-baseline gap-2 rounded-sm py-1 text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="w-16 shrink-0 font-semibold">{STATE_WORD[state]}</span>
            <span className="min-w-0 text-muted-foreground">
              {state === 'running' ? STATE_MEANS.running : stateReasons(pulse, state) || STATE_MEANS[state]}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

export function WorkCard({ pulse, query }: { pulse?: PulseModel; query: QueryStateLike }) {
  return (
    <Card flush data-testid="pulse-work" className="min-w-0">
      <CardBand
        title="All open work"
        headingLevel={2}
        subtitle={pulse ? `${openTotal(pulse)} Issues, each in one state` : 'Issues, each in one state'}
        info="Running: a lead works on it. Waiting: started, then on a timer, another Issue, you, someone outside or a reviewer. Ready: not started, and only capacity keeps it. Held: not started on purpose (a drain, a date, a chain, a Spec, a paused or shelved plan). The host: memory, load or places keep it. Your switch: a queue you drained or held. Settling: just filed, its triage not done. A line under the bar opens a state's Issues in Work."
      />
      <CardPhase phase={query} className="flex flex-col" skeleton={{ height: 168 }}>
        <Inset className="grow">
          {pulse ? (
            <div className="flex flex-col gap-3 py-3 pr-3">
              <WorkBar pulse={pulse} linked />
              <StateLinks pulse={pulse} />
            </div>
          ) : null}
        </Inset>
      </CardPhase>
    </Card>
  )
}
