import { Facts } from 'basalt-ui/page'
import { ageWords } from '@/lib/age'
import { BUILD_ID } from '@/lib/build'
import { useConnection } from '@/lib/connection'
import { buildTime } from '@/lib/freshness'
import { useHost } from '@/queries/figures'
import { uptimeWords } from '@/lib/strip'
import { useUpdatePhase } from '@/lib/update'

/** Under the places in the rail, ruled off so it does not read as more of them: what is running, in the Console and on the server, and whether a new build is on its way in. */
export function BuildBlock() {
  const { now } = useConnection()
  const host = useHost().data
  const phase = useUpdatePhase()
  const builtAt = buildTime(BUILD_ID)
  const built = builtAt === null ? BUILD_ID : ageWords(Math.max(0, now - builtAt))
  return (
    <div data-testid="build-age" className="border-t px-2.5 pt-3">
      <Facts
        rows={[
          { label: 'Build', value: phase === 'current' ? built : `${built}, updating` },
          ...(host
            ? [
                { label: 'Server', value: host.version },
                { label: 'Up', value: uptimeWords(host.startedAt, new Date(now)) },
              ]
            : []),
        ]}
      />
    </div>
  )
}
