import { useControl } from 'basalt-ui'
import { useEffect, useRef, useState } from 'react'
import { outboxStore, refusalOf, type Box, type Pending } from '@/lib/talk'

/** How long a send that failed waits before it is tried again. */
const RETRY_MS = 2_000

/**
 * What a box still has to send, one at a time and in the order written, under the id each was made with until the server
 * has it. `send` settles once the stored message is on the page.
 */
export function useOutbox(box: Box, send: (pending: Pending) => Promise<unknown>) {
  const store = outboxStore(box)
  const [pending] = useControl(store)
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(new Map())
  const [attempt, setAttempt] = useState(0)
  const [unreachable, setUnreachable] = useState(false)
  // the newest `send`, so the effect restarts for a new message and not for each render
  const sender = useRef(send)
  useEffect(() => {
    sender.current = send
  })

  const next = pending.find((one) => !refused.has(one.id))
  const id = next?.id
  useEffect(() => {
    const one = store.get().find((candidate) => candidate.id === id)
    if (!one) return
    let retry: ReturnType<typeof setTimeout> | undefined
    let left = false
    sender.current(one).then(
      () => {
        setUnreachable(false)
        // the store's own setter, which stays one function: the hook's is new on each render
        store.set((now) => now.filter((candidate) => candidate.id !== one.id))
      },
      (error: unknown) => {
        if (left) return
        const refusal = refusalOf(error)
        if (refusal === null) {
          setUnreachable(true)
          retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS)
        } else setRefused((now) => new Map(now).set(one.id, refusal))
      },
    )
    return () => {
      left = true
      clearTimeout(retry)
    }
  }, [id, attempt, store])

  /** `id`: for a message that is the same one however often it is asked for; one already waiting is not added again */
  const put = ({ id, ...one }: Omit<Pending, 'id' | 'at'> & { id?: string }) => {
    const made = id ?? crypto.randomUUID()
    // a refused one is given up and asked for afresh
    setRefused((now) => new Map([...now].filter(([key]) => key !== made)))
    store.set((now) =>
      now.some((pending) => pending.id === made && !refused.has(made))
        ? now
        : [...now.filter((pending) => pending.id !== made), { ...one, id: made, at: Date.now() }],
    )
  }
  /** a refused message is dropped from the device */
  const drop = (dropped: string) => store.set((now) => now.filter((one) => one.id !== dropped))
  return { pending, refused, unreachable, put, drop }
}
