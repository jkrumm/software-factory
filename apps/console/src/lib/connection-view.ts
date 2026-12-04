import type { ConnectionView } from 'basalt-ui/data'
import type { Connection } from './connection.ts'

/** The Console's own connection state in the shape basalt-ui's `ConnectionIndicator` reads. */
export function connectionView(connection: Connection): ConnectionView {
  const { offline, restarting, live, lastEventAt, newestDataAt } = connection
  return {
    state: offline ? 'offline' : live ? 'live' : 'polling',
    stream: restarting ? 'retrying' : live ? 'live' : 'idle',
    online: !offline,
    reachable: !offline,
    ...(lastEventAt === null ? {} : { lastFrameAt: lastEventAt }),
    ...(newestDataAt > 0 ? { lastUpdatedAt: newestDataAt } : {}),
  }
}
