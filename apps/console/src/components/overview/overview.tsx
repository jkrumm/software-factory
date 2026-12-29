import { use } from 'react'
import { cn } from 'basalt-ui/core/cn'
import { useIsRestoring } from '@tanstack/react-query'
import { useControl } from 'basalt-ui'
import { filters, filter } from 'basalt-ui/controls'
import { Belt } from '@/components/overview/belt'
import { Clock } from '@/components/overview/clock'
import { Counts } from '@/components/overview/counts'
import { CureLine } from '@/components/overview/cure-line'
import { FaultCards, WentWrong } from '@/components/overview/faults'
import { useHours } from '@/components/overview/hours'
import { StretchColumn } from '@/components/overview/stretch'
import { Loads } from '@/components/overview/loads'
import { StuckLine } from '@/components/overview/stuck'
import { RoomHead } from '@/components/overview/rooms'
import { Sentence } from '@/components/overview/sentence'
import { type SlotNodes, Slots } from '@/components/overview/slots'
import { useChatsOn } from '@/components/talk/ask-about'
import { OverviewBox } from '@/components/talk/overview-box'
import { Week } from '@/components/overview/week'
import { LookAtBlock } from '@/components/yours/look-at'
import { Answer, Page } from '@/components/page'
import { ChangePanel } from '@/components/overview/change'
import { YoursBlock } from '@/components/yours/block'
import { PaneContext, useRoomSize } from '@/lib/pane'
import { overviewFilters } from '@/lib/filters'
import { ROOMS } from '@/lib/rooms'
import {
  bandHoursOf,
  useChangesReading,
  useCureReading,
  useFaultReadings,
  useLimitsReading,
  useLoadReadings,
  useLookAtReading,
  useNowReadings,
  usePlansReading,
  useSettledReading,
  useWeekReading,
  useYoursReading,
} from '@/queries/now'
import type { NowWindow } from '@software-factory/contract'

const [ROOM] = ROOMS

/** The changes a window of the clock shows, with a day to spare. */
const CHANGES_DAYS = { '24h': 2, '7d': 8, '14d': 15, '30d': 32 } as const satisfies Record<NowWindow, number>

/**
 * The first screen (`docs/design/overview.md`): the verdict, what is broken, what is his beside what is worth a look, the
 * one stuck change and the load of the machines, the belt, the clock. A stretch of hours shows its figures in place of
 * what is only known of now. Every part reads and grows old on its own.
 */
export function Overview() {
  const [window] = useControl(overviewFilters.field.window)
  const [hours, setHours] = useHours()
  // the read behind what is on the screen, as a chip carries it
  const readArgs = hours ? ['--from', hours.from, '--to', hours.to] : ['--window', window]
  const { now, belt, stuck, note } = useNowReadings(window, hours)
  const loads = useLoadReadings()
  const limits = useLimitsReading(bandHoursOf(window))
  const changes = useChangesReading(CHANGES_DAYS[window])
  const yours = useYoursReading()
  const look = useLookAtReading()
  const settled = useSettledReading()
  const plans = usePlansReading()
  const faults = useFaultReadings()
  const week = useWeekReading(window)
  const cure = useCureReading()
  const size = useRoomSize()
  const chatsOn = useChatsOn()
  // while the snapshot is restored no query has run
  const restoring = useIsRestoring()

  const head = {
    here: ROOM,
    reading: now.page,
    ...(note ? { note } : {}),
    controls: filters([filter(overviewFilters.field.window, 'Window', { as: 'segmented' })]),
  }
  const answer = (
    <Sentence reading={now.headline} readArgs={readArgs} {...(hours ? { onNow: () => setHours(null) } : {})} />
  )
  if (restoring)
    return (
      <Page>
        <RoomHead {...head} answer={<Answer loading />} />
      </Page>
    )

  // what is only known of now (his, the stuck change, the stations, the loads) would read as figures of past hours
  const his = hours ? null : (
    <div
      data-testid="overview-his"
      className={cn('grid min-w-0 items-start gap-8', size === 'expanded' && 'grid-cols-5')}
    >
      <div data-slot-id="yours" className={cn('min-w-0', size === 'expanded' && 'col-span-2')}>
        <YoursBlock reading={yours} settled={settled} />
      </div>
      <div className={cn('min-w-0', size === 'expanded' && 'col-span-3')}>
        <LookAtBlock reading={look} />
      </div>
    </div>
  )
  const factory = hours ? null : (
    <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <StuckLine reading={stuck} />
        <Loads loads={loads} />
      </div>
      <div className="min-w-0">
        <CureLine reading={cure} />
        <Belt reading={belt} />
      </div>
    </>
  )
  // beside a chat its own box stands at the left: no second one. Writing is of any hour: the box stays
  const beside = use(PaneContext) !== null
  const slots: SlotNodes = {
    ...(chatsOn && !beside ? { ask: <OverviewBox /> } : {}),
    ...(!hours && faults.any ? { broken: <WentWrong reading={faults.wrong} /> } : {}),
  }

  return (
    <Page>
      <RoomHead {...head} answer={answer}>
        <div data-testid="overview-main" className="flex min-w-0 flex-col gap-4">
          <FaultCards reading={faults.cards} openOnly />
          {his}
          {factory}
          {/* the week is told up to now */}
          {week.shown && !hours ? <Week reading={week.reading} /> : null}
          {hours ? <Counts now={now} window={window} hours={hours} /> : null}
          <Clock
            readArgs={readArgs}
            reading={now.clock}
            limits={limits}
            changes={changes}
            products={now.products}
            plans={plans}
          />
          <ChangePanel />
          {now.stretch ? <StretchColumn stretch={now.stretch} /> : null}
          <Slots nodes={slots} stuck={size === 'expanded'} />
        </div>
      </RoomHead>
    </Page>
  )
}
