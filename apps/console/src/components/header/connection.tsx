import { ConnectionIndicator } from 'basalt-ui/page'
import { BUILD_ID } from '@/lib/build'
import { useConnection } from '@/lib/connection'
import { connectionView } from '@/lib/connection-view'

/** The stream's state in the header, drawn only when it is not live; `data-build` names the bundle on screen (the update checks read it). */
export function HeaderConnection() {
  const connection = useConnection()
  const view = connectionView(connection)
  return <span data-build={BUILD_ID}>{view.state === 'live' ? null : <ConnectionIndicator connection={view} />}</span>
}
