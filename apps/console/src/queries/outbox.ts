import { useQueryClient } from '@tanstack/react-query'
import { notify, useControl } from 'basalt-ui'
import { useEffect } from 'react'
import { ApiError } from '@/lib/api'
import { errorWords, OWNER_ROOTS } from '@/lib/needs'
import { flush, keepDraft, outbox, type Sent } from '@/lib/outbox'

const RETRY_MS = 15_000

/** Sends the kept answers when the factory is reachable again, and says what became of each. Call it once, in the shell. */
export function useOutbox(): void {
  const client = useQueryClient()
  const [kept] = useControl(outbox)
  const waiting = kept.length > 0

  useEffect(() => {
    if (!waiting) return undefined
    const say = ({ entry, outcome, error }: Sent) => {
      if (outcome === 'stored') return notify('success', { message: entry.said })
      // neither stored nor ended: his words go back to the field of the matter
      if (entry.words) keepDraft(entry.matterId, entry.words)
      if (outcome === 'open') return notify('warning', { message: 'My check still sees it: the step is not done yet.' })
      const status = error instanceof ApiError ? error.status : 0
      notify('error', { message: errorWords(status, error instanceof ApiError ? error.detail : null) })
    }
    const send = async () => {
      // only the browser knows it cannot send: any other failure shows in the send itself
      if (!navigator.onLine) return
      const results = await flush()
      if (results.length === 0) return
      await Promise.all(OWNER_ROOTS.map((root) => client.invalidateQueries({ queryKey: [root] })))
      results.forEach(say)
    }
    void send()
    const timer = setInterval(() => void send(), RETRY_MS)
    const online = () => void send()
    window.addEventListener('online', online)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', online)
    }
  }, [waiting, client])
}
