import type { ErrandReply } from '@software-factory/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { notify } from 'basalt-ui'
import { ApiError } from '@/lib/api'
import { errorWords, OWNER_ROOTS } from '@/lib/needs'
import { type Act, keepAnswer, keepDraft, perform, unreached } from '@/lib/outbox'

const GONE = 'Already answered elsewhere'
const KEPT = 'Goes when you are back online'

/**
 * One answer to a matter. With no connection it is kept and counts as answered; one the factory holds already says so;
 * an Errand whose check disagrees stays (`onOpen`).
 */
export function useAnswer(
  matterId: string,
  { onDone, onOpen }: { onDone: () => void; onOpen?: (reply: ErrandReply) => void },
) {
  const client = useQueryClient()
  const refresh = () => Promise.all(OWNER_ROOTS.map((root) => client.invalidateQueries({ queryKey: [root] })))
  const finished = (message: string) => {
    keepDraft(matterId, '')
    notify('success', { message })
    onDone()
  }
  const keep = (act: Act, said: string) => {
    keepAnswer({ matterId, act, said })
    finished(KEPT)
  }
  const mutation = useMutation({
    mutationFn: async ({ act }: { act: Act; said: string }) => perform(act),
    onSuccess: async (reply, { said }) => {
      await refresh()
      if (reply?.errand.doneAt === null) return onOpen?.(reply)
      finished(said)
    },
    onError: (error, { act, said }) => {
      if (unreached(error)) return keep(act, said)
      if (!(error instanceof ApiError) || error.status !== 409) return
      void refresh()
      // his words were not taken: they stay on the device
      notify('success', { message: GONE })
      onDone()
    },
  })
  const error = mutation.error
  return {
    // a paused mutation would wait without saying so: with no connection the answer goes to the device instead
    send: (act: Act, said: string) => (navigator.onLine ? mutation.mutate({ act, said }) : keep(act, said)),
    pending: mutation.isPending,
    error:
      // a 409 is said by the toast, and the matter leaves
      !error || unreached(error) || (error instanceof ApiError && error.status === 409)
        ? null
        : error instanceof ApiError
          ? errorWords(error.status, error.detail)
          : errorWords(0, null),
  }
}
