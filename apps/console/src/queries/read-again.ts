import { notify } from 'basalt-ui'
import { queryClient } from './client.ts'

/** Reads every query of the screen anew; the page stays as it is, and a read that fails is said. */
export async function readAgain(): Promise<void> {
  const since = Date.now()
  await queryClient.refetchQueries({ type: 'active' })
  const failed = queryClient
    .getQueryCache()
    .findAll({ type: 'active' })
    .filter((query) => query.state.errorUpdatedAt >= since || query.state.status === 'error').length
  if (failed > 0)
    notify('error', {
      message: `${failed === 1 ? 'A read' : `${failed} reads`} failed. Still showing old data.`,
      key: 'read-again',
    })
}
