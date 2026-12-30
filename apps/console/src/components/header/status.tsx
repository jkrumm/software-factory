import { useLocation } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { usePhone } from 'basalt-ui/page'
import { useHotkey } from 'basalt-ui/shell'
import { Pressable } from 'basalt-ui/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { useState } from 'react'
import { accountSigns, machineSigns, unread } from '@/lib/header-status'
import { BUILD_ID } from '@/lib/build'
import { useConnection } from '@/lib/connection'
import { useHeaderForm } from '@/lib/header-form'
import { liveStatus } from '@/lib/live-status'
import { useScreenReadings } from '@/lib/screen-reading'
import { subscriptionRows } from '@/lib/subscriptions'
import { useUpdatePhase } from '@/lib/update'
import { useStatusReads } from '@/queries/header'
import { Dot } from './dot'
import { StatusPanel } from './panel'
import { Signs } from './signs'

/**
 * The header's status, always there: the accounts, the machines and a dot for how live the screen is. Hover, press or
 * `I` opens the panel. `data-build` names the bundle on screen (the update checks read it).
 */
export function HeaderStatus() {
  const connection = useConnection()
  const readings = useScreenReadings()
  const format = useFormat()
  const waiting = useUpdatePhase() === 'stuck'
  const reads = useStatusReads()
  const phone = usePhone()
  const form = useHeaderForm()
  const href = useLocation({ select: (location) => location.href })
  // the address it was opened at: at another one it is closed
  const [openAt, setOpenAt] = useState<string | null>(null)
  // forgotten as the address changes, so Back does not open it again
  if (openAt !== null && openAt !== href) setOpenAt(null)
  const open = openAt === href
  useHotkey('I', () => setOpenAt(open ? null : href), { meta: { name: 'Live status' } })
  const status = liveStatus({ ...connection, readings }, (at) =>
    format.time(new Date(at), { hour: '2-digit', minute: '2-digit' }),
  )
  // while all is well it is the dot, and it says in words only what is not fine
  const quiet = status.tone === 'good'
  const rows = reads.accounts ? subscriptionRows(reads.accounts, new Date(reads.now)) : null
  return (
    <span data-build={BUILD_ID}>
      <Popover present={phone ? 'sheet' : 'popup'} open={open} onOpenChange={(next) => setOpenAt(next ? href : null)}>
        <PopoverTrigger
          openOnHover={!phone}
          delay={120}
          closeDelay={250}
          render={<Pressable size="chip" className="group rounded-ctrl" />}
          data-testid="live-status"
          aria-label={`${status.words}${waiting ? ', New version' : ''}. Status panel`}
        >
          <span
            className={cn(
              'inline-flex min-h-8 items-center rounded-ctrl px-2 group-hover:bg-muted',
              form === 'full' ? 'gap-3' : 'gap-2 px-1',
              open && 'bg-muted',
            )}
          >
            <Signs
              form={form}
              accounts={rows ? accountSigns(rows, reads.accountsOld) : unread(['', '', ''])}
              machines={reads.places ? machineSigns(reads.places, reads.placesOld) : unread(['mini', 'Mac', 'VPS'])}
            />
            <span className="inline-flex shrink-0 items-center gap-1.5 text-sm">
              <Dot tone={status.tone} />
              <span data-testid="live-words" className={quiet || form === 'bars' ? 'sr-only' : undefined}>
                {status.words}
              </span>
              {waiting ? <span data-testid="live-new-version">New version</span> : null}
            </span>
          </span>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label="Live status"
          // oxlint-disable-next-line basalt/tw-off-law -- the panel is 460 px by the page's plan and no ladder width is; no basalt-ui gap
          className="w-115 max-w-full"
        >
          <StatusPanel
            status={status}
            reads={reads}
            rows={rows}
            waiting={waiting}
            unreachable={connection.offline || connection.restarting}
          />
        </PopoverContent>
      </Popover>
    </span>
  )
}
