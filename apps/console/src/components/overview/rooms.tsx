import type { ControlsSlot } from 'basalt-ui/controls'
import { usePhone } from 'basalt-ui/page'
import type { ReactNode } from 'react'
import { useHours } from '@/components/overview/hours'
import { PageHead, type Tools } from '@/components/page'
import { viewTabs } from '@/components/views'
import type { Room } from '@/lib/rooms'
import { viewTitle } from '@/lib/views'
import type { Reading } from '@/lib/sealed'
import { useScreenReading } from '@/lib/screen-reading'

/**
 * A room's head: its answer, then the tool row with the views of its place, this one marked (the Overview has none; the kept
 * hour goes along to them and ends at the edge of the place), and at
 * the right its filters ("Beside a chat" is in the header). Beside a chat the chat's tabs name the room, so only its answer and filters stand in the pane.
 */
export function RoomHead({
  here,
  reading,
  controls,
  search,
  note,
  at,
  answer,
  children,
}: {
  here: Room
  /** the room's main reading: the header's status takes its time and its age */
  reading: Reading<unknown>
  controls?: ControlsSlot<'page' | 'global'>
  /** a search of the room's own, in its tool row */
  search?: Tools['search']
  note?: string
  at?: string
  /** its `HeadPart` */
  answer: ReactNode
  /** the room itself */
  children?: ReactNode
}) {
  const [hours] = useHours()
  const phone = usePhone()
  useScreenReading(reading)
  const carried = at || hours ? { ...(at ? { at } : {}), ...hours } : undefined
  // the Overview keeps its window beside its sentence: it has no tool row unless a room hands it one
  const tools =
    here.to === '/' && !controls && !search
      ? undefined
      : {
          ...(here.to === '/' ? {} : { tabs: viewTabs(here.to, carried) }),
          ...(controls ? { controls } : {}),
          ...(search ? { search } : {}),
        }
  return (
    <>
      <PageHead
        title={viewTitle(here.to, here.name)}
        line={here.to === '/' && !tools && !phone}
        {...(tools ? { tools } : {})}
      >
        {answer}
      </PageHead>
      {note ? <p className="pb-4 text-sm text-muted-foreground">{note}</p> : null}
      {children}
    </>
  )
}
