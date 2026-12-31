import { useQueryClient } from '@tanstack/react-query'
import { notify } from 'basalt-ui'
import { ApiError, restorePermission, withdrawPermission } from '@/lib/api'
import { errorWords, OWNER_ROOTS } from '@/lib/needs'

const UNDO_MS = 10_000

/** Takes standing words back and says what comes to him again; the toast's Undo opens them again. */
export function useTakeBack() {
  const client = useQueryClient()
  const send = async (ids: readonly string[], call: (id: string) => Promise<unknown>, failed: string) => {
    try {
      for (const id of ids) await call(id)
      return true
    } catch (error) {
      notify('error', {
        title: failed,
        message: error instanceof ApiError ? errorWords(error.status, error.detail) : errorWords(0, null),
      })
      return false
    } finally {
      await Promise.all(OWNER_ROOTS.map((root) => client.invalidateQueries({ queryKey: [root] })))
    }
  }
  return async (ids: readonly string[], said: string) => {
    if (!(await send(ids, withdrawPermission, 'Not removed'))) return
    notify('success', {
      message: said,
      autoClose: UNDO_MS,
      undo: {
        windowMs: UNDO_MS,
        revert: async () => {
          await send(ids, restorePermission, 'Not undone')
        },
      },
    })
  }
}
