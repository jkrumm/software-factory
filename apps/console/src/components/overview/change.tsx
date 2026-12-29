import { Link } from '@tanstack/react-router'
import { CHANGE_DAYS_MAX, type ChangeView } from '@software-factory/contract'
import { useControl, useNow } from 'basalt-ui'
import { Facts, Section } from 'basalt-ui/page'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { ArrowUUpLeftIcon } from '@phosphor-icons/react'
import { ClockChart } from '@/components/overview/clock'
import { HeadPart, Part } from '@/components/overview/part'
import {
  changeId,
  byWords,
  changeById,
  changeDays,
  figureWords,
  undoOf,
  valueWords,
  VERDICT_WORDS,
  whenWords,
  windowAround,
} from '@/lib/changes'
import { overviewFilters } from '@/lib/filters'
import { aroundClock } from '@/lib/now'
import type { Reading } from '@/lib/sealed'
import { bandHoursOf, useChangesReading, useClockAround, useLimitsReading, useUndoOrder } from '@/queries/now'

/** The clock from six hours before a change to twelve after, with the other changes of that time. */
function Around({ change }: { change: ChangeView }) {
  const now = useNow(60_000)
  const window = windowAround(change.at, now)
  const clock = useClockAround(window === '30d' ? null : window)
  const limits = useLimitsReading(bandHoursOf(window ?? '30d'))
  const changes = useChangesReading(changeDays(Date.parse(change.at), now))
  if (window !== '24h' && window !== '7d')
    return <p className="text-sm text-muted-foreground">The clock by the hour is kept for 7 days.</p>
  return (
    <Part name="around" reading={clock} height={320} stamp={false}>
      {(model, { old }) => {
        const around = aroundClock(model, change.at)
        return around ? (
          <ClockChart
            clock={around}
            old={old}
            limits={limits}
            changes={changes}
            mark={{ id: changeId(change), at: change.at }}
          />
        ) : (
          <p className="text-sm text-muted-foreground">No reading of that time is kept.</p>
        )
      }}
    </Part>
  )
}

/** What the change was, its verdict under it, and the act that takes an order back. */
export function ChangeAnswer({ reading, id }: { reading: Reading<ChangeView[]>; id: string }) {
  const undo = useUndoOrder()
  return (
    <HeadPart name="change-head" reading={reading}>
      {(changes, { old }) => {
        const change = changeById(changes, id)
        if (!change) return { sentence: `No change ${id} in the last ${CHANGE_DAYS_MAX} days` }
        // nothing is offered on an old reading: the order on screen may have been replaced since
        const order = old ? null : undoOf(change)
        return {
          sentence: change.what,
          facts: [
            <span key="verdict" data-testid="change-verdict" className="font-semibold text-foreground">
              {VERDICT_WORDS[change.verdict]}
            </span>,
            whenWords(change.at),
          ],
          actions: order
            ? [
                {
                  id: 'undo',
                  label: order.label,
                  icon: ArrowUUpLeftIcon,
                  loading: () => undo.busy,
                  run: () => undo.take(order),
                },
              ]
            : undefined,
        }
      }}
    </HeadPart>
  )
}

/** One change: the figure before and after, and the clock around it. */
function ChangeDetail({ change }: { change: ChangeView }) {
  return (
    <div data-testid="change-detail" className="flex min-w-0 flex-col gap-4">
      <Facts
        rows={[
          { label: 'By', value: byWords(change.by) },
          { label: 'Meant to move', value: figureWords(change) },
          ...(change.figure === ''
            ? []
            : // one row, so the two stay beside each other at every width
              [{ label: 'Before → after', value: `${valueWords(change.before)} → ${valueWords(change.after)}` }]),
          ...(change.project ? [{ label: 'Project', value: change.project }] : []),
          ...(change.limit ? [{ label: 'Limit', value: change.limit }] : []),
          ...(change.ref ? [{ label: 'Reference', value: change.ref }] : []),
        ]}
      />
      <Section title="Around it">
        <Around change={change} />
      </Section>
    </div>
  )
}

/** The change an id names, out of the reading; the `ChangeAnswer` over it says its absence. */
export function ChangeById({ reading, id }: { reading: Reading<ChangeView[]>; id: string }) {
  return (
    <Part name="change" reading={reading} height={320}>
      {(changes) => {
        const change = changeById(changes, id)
        return change ? <ChangeDetail change={change} /> : null
      }}
    </Part>
  )
}

/** The panel beside the clock of the change the address names. */
export function ChangePanel() {
  const [id] = useControl(overviewFilters.field.change)
  return (
    <Sheet state={overviewFilters.field.change}>
      <SheetContent title="Changed on the machine">{id === '' ? null : <PanelBody id={id} />}</SheetContent>
    </Sheet>
  )
}

function PanelBody({ id }: { id: string }) {
  const reading = useChangesReading(CHANGE_DAYS_MAX)
  return (
    <div className="flex flex-col gap-4">
      <ChangeAnswer reading={reading} id={id} />
      <ChangeById reading={reading} id={id} />
      <Link
        to="/results/changes/$id"
        params={{ id }}
        className="rounded-sm text-sm text-muted-foreground focus-ring underline pointer-coarse:min-h-11"
      >
        Open its page
      </Link>
    </div>
  )
}
