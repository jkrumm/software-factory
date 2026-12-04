import { ConnectionIndicator } from 'basalt-ui/page'
import { BUILD_ID } from '@/lib/build'
import { useConnection } from '@/lib/connection'
import { connectionView } from '@/lib/connection-view'

/** The stream's state in the header; `data-build` names the bundle on screen (the update checks read it). */
export function HeaderConnection() {
  const connection = useConnection()
  return (
    <span data-build={BUILD_ID}>
      <ConnectionIndicator connection={connectionView(connection)} />
    </span>
  )
}
