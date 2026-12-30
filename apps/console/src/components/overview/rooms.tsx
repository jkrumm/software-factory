import type { ControlsSlot } from 'basalt-ui/controls'
import type { ReactNode } from 'react'
import { useHours } from '@/components/overview/hours'
import { PageHead } from '@/components/page'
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
  note,
  at,
  answer,
  children,
}: {
  here: Room
  /** the room's main reading: the header's status takes its time and its age */
  reading: Reading<unknown>
  controls?: ControlsSlot<'page' | 'global'>
  note?: string
  at?: string
  /** its `HeadPart` */
  answer: ReactNode
  /** the room itself */
  children?: ReactNode
}) {
  const [hours] = useHours()
  useScreenReading(reading)
  const carried = at || hours ? { ...(at ? { at } : {}), ...hours } : undefined
  return (
    <>
      <PageHead
        title={viewTitle(here.to, here.name)}
        tools={{
          ...(here.to === '/' ? {} : { tabs: viewTabs(here.to, carried) }),
          ...(controls ? { controls } : {}),
        }}
      >
        {answer}
      </PageHead>
      {note ? <p className="pb-4 text-sm text-muted-foreground">{note}</p> : null}
      {children}
    </>
  )
}
