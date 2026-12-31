import type { BottleneckModel } from '@software-factory/contract'
import { useControl, useNow } from 'basalt-ui'
import { CiLine, CiPanel } from '@/components/overview/ci-products'
import { LimitCureLine } from '@/components/overview/limit-cure'
import { LimitPanel, titleOf } from '@/components/overview/limit'
import { LimitStrip } from '@/components/overview/limit-strip'
import { Machines } from '@/components/overview/machines'
import { HeadPart } from '@/components/overview/part'
import { RoomHead } from '@/components/overview/rooms'
import { Page } from '@/components/page'
import { machinesFilters } from '@/lib/filters'
import { panelAt, waitingFor } from '@/lib/limit-room'
import { ROOMS } from '@/lib/rooms'
import { timeWords } from '@/lib/sealed'
import { useBottleneckReading, usePlacesReading } from '@/queries/now'

const [, ROOM] = ROOMS

/**
 * Limits (plan row dense/dn-limits): what holds the factory back now, what held it over the last hours, what is done against
 * it, then the machines. The proof, the other limits and the repairs of an hour are in its panel.
 */
export function LimitsRoom() {
  const { reading, note } = useBottleneckReading('')
  const places = usePlacesReading()
  const [at, setAt] = useControl(machinesFilters.field.at)
  const now = useNow(30_000)
  const answer = (
    <HeadPart reading={reading}>{(model) => ({ sentence: titleOf(model), facts: factsOf(model, now) })}</HeadPart>
  )
  const shown = note ?? places.note
  return (
    <Page>
      <RoomHead here={ROOM} reading={reading} answer={answer} {...(shown ? { note: shown } : {})}>
        <div className="flex min-w-0 flex-col gap-6">
          <LimitStrip reading={reading} onAt={setAt} />
          <LimitCureLine reading={reading} />
          <Machines reading={places.reading} uses={reading} at={at} onAt={(hour) => setAt(panelAt(hour, now))} />
          <CiLine />
        </div>
        <LimitPanel />
        <CiPanel />
      </RoomHead>
    </Page>
  )
}

function factsOf(model: BottleneckModel, now: number): (string | null)[] {
  const waiting = waitingFor(model)
  return [
    model.idle?.line ?? null,
    // an idle stretch's start is not the drain's: beside its reason it would read as that
    model.since && !model.idle?.line ? `Since ${timeWords(model.since, now)}` : null,
    waiting === null ? null : `${waiting} ${waiting === 1 ? 'change waits' : 'changes wait'} for room`,
  ]
}
