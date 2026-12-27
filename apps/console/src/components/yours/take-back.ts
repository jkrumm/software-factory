import { useQueryClient } from '@tanstack/react-query'
import { notify } from 'basalt-ui'
import { ApiError, withdrawPermission } from '@/lib/api'
import { errorWords, OWNER_ROOTS } from '@/lib/needs'

/** Takes standing words back and says what comes to him again. */
export function useTakeBack() {
  const client = useQueryClient()
  return async (ids: readonly string[], said: string) => {
    try {
      for (const id of ids) await withdrawPermission(id)
      notify('success', { message: said })
    } catch (error) {
      notify('error', {
        title: 'Not taken back',
        message: error instanceof ApiError ? errorWords(error.status, error.detail) : errorWords(0, null),
      })
    } finally {
      await Promise.all(OWNER_ROOTS.map((root) => client.invalidateQueries({ queryKey: [root] })))
    }
  }
}
