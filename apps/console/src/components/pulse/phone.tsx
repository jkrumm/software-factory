// fallow-ignore-file unused-file -- unmounted from the Pulse; row wv-pulse-clean deletes it
import type { AccountsView, FlowModel, MachinesModel, PulseModel } from '@software-factory/contract'
import { createFormat } from 'basalt-ui'
import type { QueryStateLike } from 'basalt-ui/cards'
import { MiniBars } from 'basalt-ui/charts'
import { Pressable } from 'basalt-ui/ui/button'
import { Card } from 'basalt-ui/ui/card'
import { Sheet, SheetContent, SheetTrigger } from 'basalt-ui/ui/sheet'
import type { ReactNode } from 'react'
import {
  limitWords,
  machinesLine,
  openTotal,
  runwayWords,
  shippedWords,
  statesLine,
  subscriptions,
} from '@/lib/pulse-page'
import { LimitCard } from './limit'
import { MachinesCard, SubscriptionsCard } from './capacity'
import { OldestCard } from './oldest'
import { RunwayCard } from './runway'
import { ShippedCard } from './shipped'
import { WorkBar, WorkCard } from './work'

const figure = createFormat({ locale: 'en-GB' })
const GROUPED = { useGrouping: true } as const

/** One answer on the phone: a sentence and at most one mark; a tap opens the detail in a sheet. */
function Answer({
  id,
  title,
  sheet,
  mark,
  sentence,
  detail,
}: {
  id: string
  title: string
  /** the sheet's own name: the card under it already says its title */
  sheet: string
  mark?: ReactNode
  sentence: string
  detail: ReactNode
}) {
  return (
    <Sheet>
      <SheetTrigger render={<Card render={<Pressable data-testid={`answer-${id}`} />} />}>
        <span className="flex min-w-0 flex-col gap-1.5 text-left">
          <span className="font-semibold">{title}</span>
          {mark}
          <span className="line-clamp-2 text-sm text-muted-foreground">{sentence}</span>
        </span>
      </SheetTrigger>
      <SheetContent title={sheet}>
        <div className="@container flex flex-col gap-3">{detail}</div>
      </SheetContent>
    </Sheet>
  )
}

export interface PhoneData {
  pulse?: PulseModel
  flow?: FlowModel
  accounts?: AccountsView
  machines?: MachinesModel
  pulseQuery: QueryStateLike
  flowQuery: QueryStateLike
  accountsQuery: QueryStateLike
  machinesQuery: QueryStateLike
  now: number
}

/** The six answers on one screen. */
export function PhoneAnswers(data: PhoneData) {
  const { pulse, flow, now } = data
  if (!pulse) return null
  const limit = limitWords(pulse)
  const runway = runwayWords(pulse)
  const shipped = flow ? shippedWords(pulse, flow) : null
  const subs = data.accounts ? subscriptions(data.accounts, new Date(now)) : null
  const capacity = [subs ? `Subscriptions: ${subs.state}` : null, data.machines ? machinesLine(data.machines) : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <div data-testid="pulse-phone" className="flex flex-col gap-2">
      <Answer
        id="work"
        sheet="Work"
        title={`${openTotal(pulse)} open Issues`}
        mark={<WorkBar pulse={pulse} />}
        sentence={statesLine(pulse)}
        detail={
          <>
            <WorkCard pulse={pulse} query={data.pulseQuery} />
            <OldestCard pulse={pulse} flow={flow} query={data.flowQuery} now={now} />
          </>
        }
      />
      <Answer
        id="limit"
        sheet="Limit"
        title={limit.title}
        sentence={limit.sentence}
        detail={<LimitCard pulse={pulse} query={data.pulseQuery} />}
      />
      <Answer
        id="runway"
        sheet="Planning"
        title={runway.value ? `${runway.value} ${runway.unit} of ready work` : 'Runway'}
        sentence={runway.sentence}
        detail={<RunwayCard pulse={pulse} query={data.pulseQuery} />}
      />
      <Answer
        id="shipped"
        sheet="Shipping"
        title={`${pulse.flow.shippedLast24h} shipped in 24 h`}
        {...(shipped
          ? {
              mark: (
                <MiniBars
                  sentence={`Shipped per day over 7 days, ${shipped.week} in all`}
                  height={32}
                  points={shipped.days}
                />
              ),
            }
          : {})}
        sentence={
          shipped
            ? `${figure.number(shipped.week, GROUPED)} in 7 days against ${figure.number(shipped.before, GROUPED)} before.`
            : 'Reading the week.'
        }
        detail={<ShippedCard pulse={pulse} flow={flow} query={data.flowQuery} />}
      />
      <Answer
        id="capacity"
        sheet="Capacity"
        title="Capacity"
        sentence={capacity || 'Reading the subscriptions and machines.'}
        detail={
          <>
            <SubscriptionsCard view={data.accounts} query={data.accountsQuery} now={new Date(now)} />
            <MachinesCard view={data.machines} query={data.machinesQuery} />
          </>
        }
      />
    </div>
  )
}
