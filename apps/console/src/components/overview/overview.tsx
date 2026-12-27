import { use } from 'react'
import { useIsRestoring } from '@tanstack/react-query'
import { useControl } from 'basalt-ui'
import { XIcon } from '@phosphor-icons/react'
import { filters, filter } from 'basalt-ui/controls'
import { Button } from 'basalt-ui/ui/button'
import { Belt } from '@/components/overview/belt'
import { Clock } from '@/components/overview/clock'
import { Counts } from '@/components/overview/counts'
import { CureLine } from '@/components/overview/cure-line'
import { FaultCards, WentWrong } from '@/components/overview/faults'
import { useHours } from '@/components/overview/hours'
import { StretchColumn } from '@/components/overview/stretch'
import { Loads } from '@/components/overview/loads'
import { PageStamp } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Sentence } from '@/components/overview/sentence'
import { type SlotNodes, Slots } from '@/components/overview/slots'
import { useChatsOn } from '@/components/talk/ask-about'
import { OverviewBox } from '@/components/talk/overview-box'
import { Week } from '@/components/overview/week'
import { LookAtBlock } from '@/components/yours/look-at'
import { Page, PageHeader } from '@/components/page'
import { ChangePanel } from '@/components/overview/change'
import { YoursBlock } from '@/components/yours/block'
import { SettledBlock } from '@/components/yours/settled-block'
import { PaneContext, useRoomPhone, useRoomSize } from '@/lib/pane'
import { useConnection } from '@/lib/connection'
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
const CHANGES_DAYS = { '24h': 2, '7d': 8, '30d': 32 } as const satisfies Record<NowWindow, number>

/**
 * The first screen (`docs/design/overview.md`): what holds the factory back, three counts, the load of the machines and one
 * clock, with what is his beside them. Two columns on the desk; one on a tablet and a phone, where the phone puts what is
 * his before the figures. Every part reads and grows old on its own.
 */
export function Overview() {
  const [window] = useControl(overviewFilters.field.window)
  const [hours, setHours] = useHours()
  // the read behind what is on the screen, as a chip carries it
  const readArgs = hours ? ['--from', hours.from, '--to', hours.to] : ['--window', window]
  const { now, belt, note } = useNowReadings(window, hours)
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
  const { label } = useConnection()
  const size = useRoomSize()
  const phone = useRoomPhone()
  const chatsOn = useChatsOn()
  // while the snapshot is restored no query has run
  const restoring = useIsRestoring()

  const header = (
    <PageHeader
      title={ROOM.name}
      {...(note ? { note } : {})}
      controls={filters([filter(overviewFilters.field.window, 'Window', { as: 'segmented' })])}
    />
  )
  if (restoring) return <Page fluid>{header}</Page>

  const top = (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
      <RoomsEdge here={ROOM} />
      <PageStamp reading={now.page} way={label} />
    </div>
  )
  // the way out stands with the head, where a touch finds it without scrolling
  const sentence = (
    <div className="flex min-w-0 flex-col gap-2">
      <Sentence reading={now.headline} readArgs={readArgs} />
      {/* what is being done about the limit is of now */}
      {hours ? null : <CureLine reading={cure} />}
      {hours ? (
        <Button variant="secondary" size="sm" className="self-start" onClick={() => setHours(null)}>
          <XIcon aria-hidden="true" />
          Back to now
        </Button>
      ) : null}
    </div>
  )
  const counts = <Counts now={now} window={window} hours={hours} />
  // the stations and the loads are only known of now: under a head of past hours they would read as its figures
  const stations = hours ? null : <Belt reading={belt} />
  const meters = hours ? null : <Loads loads={loads} />
  const chart = (
    <>
      {/* the week is told up to now */}
      {week.shown && !hours ? <Week reading={week.reading} /> : null}
      <Clock
        readArgs={readArgs}
        reading={now.clock}
        limits={limits}
        changes={changes}
        products={now.products}
        plans={plans}
      />
      <ChangePanel />
    </>
  )
  const broken = <FaultCards reading={faults.cards} />
  // a stretch takes the column of now: what is his, and what went wrong lately, are not of those hours
  const stretch = now.stretch && <StretchColumn stretch={now.stretch} />
  // they leave as the address changes, with the belt: one move of the page, which the clock answers.
  // Writing is of any hour: the box stays
  // beside a chat its own box stands at the left: no second one
  const beside = use(PaneContext) !== null
  const ask: SlotNodes = chatsOn && !beside ? { ask: <OverviewBox /> } : {}
  const slots: SlotNodes = hours
    ? ask
    : {
        look: <LookAtBlock reading={look} />,
        yours: <YoursBlock reading={yours} />,
        settled: <SettledBlock reading={settled} />,
        ...ask,
        ...(faults.any ? { broken: <WentWrong reading={faults.wrong} /> } : {}),
      }

  if (size === 'expanded')
    return (
      <Page fluid>
        {header}
        <div className="flex min-w-0 flex-col gap-4">
          {top}
          <div className="grid grid-cols-12 items-start gap-8">
            <div data-testid="overview-main" className="col-span-8 flex min-w-0 flex-col gap-4">
              {broken}
              {sentence}
              {stations}
              {meters}
              {chart}
            </div>
            <div data-testid="overview-side" className="col-span-4 flex min-w-0 flex-col gap-8">
              {counts}
              {stretch}
              <Slots nodes={slots} stuck />
            </div>
          </div>
        </div>
      </Page>
    )

  return (
    <Page fluid>
      {header}
      <div data-testid="overview-column" className="flex min-w-0 flex-col gap-6">
        {top}
        {broken}
        {sentence}
        {phone ? (
          <>
            <Slots nodes={slots} only={['yours', 'look']} />
            {counts}
            {stations}
            {meters}
            {chart}
            {stretch}
            <Slots nodes={slots} only={['settled', 'broken', 'ask']} />
          </>
        ) : (
          <>
            {counts}
            <Slots nodes={slots} only={['yours', 'look']} />
            {stations}
            {meters}
            {chart}
            {stretch}
            <Slots nodes={slots} only={['settled', 'broken', 'ask']} />
          </>
        )}
      </div>
    </Page>
  )
}
