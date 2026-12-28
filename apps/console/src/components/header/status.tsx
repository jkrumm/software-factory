import { ArrowClockwiseIcon, ArrowsClockwiseIcon, DownloadSimpleIcon } from '@phosphor-icons/react'
import { useFormat } from 'basalt-ui'
import { useSizeClass } from 'basalt-ui/page'
import { Menu, MenuContent, MenuGroup, MenuItem, MenuTrigger } from 'basalt-ui/ui/menu'
import { statusVariants } from 'basalt-ui/ui/status'
import { useState } from 'react'
import { BUILD_ID } from '@/lib/build'
import { useConnection } from '@/lib/connection'
import { liveStatus } from '@/lib/live-status'
import { useScreenReadings } from '@/lib/screen-reading'
import { dropSnapshot } from '@/lib/snapshot-storage'
import { updateNow, useUpdatePhase } from '@/lib/update'
import { readAgain } from '@/queries/read-again'

/**
 * The header's status, always there: how live the screen is and how old its oldest reading, with the two ways to read it
 * again and the word of a new version that has not taken. `data-build` names the bundle on screen (the update checks read it).
 */
export function HeaderStatus() {
  const connection = useConnection()
  const readings = useScreenReadings()
  const format = useFormat()
  const waiting = useUpdatePhase() === 'stuck'
  const [pressed, setPressed] = useState(false)
  // the header is chrome: a phone keeps the dot and the menu, and says in words what is not fine
  const phone = useSizeClass() === 'compact'
  const status = liveStatus({ ...connection, readings }, (at) =>
    format.time(new Date(at), { hour: '2-digit', minute: '2-digit' }),
  )
  // without a server a reload that drops the service worker would leave no page at all
  const unreachable = connection.offline || connection.restarting
  const load = () => {
    setPressed(true)
    dropSnapshot()
    void updateNow()
  }
  return (
    <span data-build={BUILD_ID}>
      <Menu>
        <MenuTrigger
          data-testid="live-status"
          aria-label={`${status.words}${waiting ? ', New version' : ''}. Read again or reload`}
          className="inline-flex items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          <span className={statusVariants({ tone: status.tone })}>
            <span data-testid="live-words" className={phone && status.tone === 'good' ? 'sr-only' : undefined}>
              {status.words}
            </span>
            {waiting ? <span data-testid="live-new-version"> · New version</span> : null}
          </span>
        </MenuTrigger>
        <MenuContent align="end">
          <MenuGroup
            label={
              <span data-testid="live-detail" className="block max-w-64">
                {status.way} {status.age}
              </span>
            }
          >
            {waiting ? (
              <MenuItem disabled={pressed || unreachable} onClick={load}>
                <DownloadSimpleIcon aria-hidden="true" />
                Update now
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => void readAgain()}>
              <ArrowClockwiseIcon aria-hidden="true" />
              Read again
            </MenuItem>
            <MenuItem disabled={pressed || unreachable} onClick={load}>
              <ArrowsClockwiseIcon aria-hidden="true" />
              Reload the Console
            </MenuItem>
          </MenuGroup>
        </MenuContent>
      </Menu>
    </span>
  )
}
