import { THREAD_FILES_MAX } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { useEffect, useState } from 'react'
import { threadFileGone, uploadThreadFile } from '@/lib/api'
import { base64Of, shrink } from '@/lib/picture'
import { pictureStore, refusalOf, type Box, type Picture } from '@/lib/talk'

const RETRY_MS = 2_000

const GONE = 'The factory no longer has it'

/** The one place a picture is called gone: the factory answers 404 for it. Not reachable is not gone. */
function lookFor(store: ReturnType<typeof pictureStore>, id: string, sha: string): void {
  threadFileGone(sha).then(
    (gone) => {
      if (!gone) return
      store.set((now) => now.map((one) => (one.id === id ? { ...one, why: GONE, sha: null } : one)))
    },
    // the picture stays, and a send says what the server says
    () => {},
  )
}

/**
 * The pictures of one box: kept with its draft and sent one at a time before the message is. A send that fails for a
 * while is tried again by itself; one the factory refuses says why and waits for him.
 */
export function usePictures(box: Box) {
  const store = pictureStore(box)
  const [pictures] = useControl(store)
  const [attempt, setAttempt] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  // chosen and not yet shrunk: not in the store, and Send has to wait for them too
  const [preparing, setPreparing] = useState(0)

  const change = (id: string, to: Partial<Picture>) =>
    store.set((now) => now.map((one) => (one.id === id ? { ...one, ...to } : one)))

  const next = pictures.find((one) => one.sha === null && one.why === null && one.data !== null)
  const id = next?.id
  useEffect(() => {
    const one = store.get().find((candidate) => candidate.id === id)
    if (!one?.data) return
    let retry: ReturnType<typeof setTimeout> | undefined
    let left = false
    uploadThreadFile(base64Of(one.data)).then(
      ({ sha }) => {
        // the store's own setter, which stays one function: the hook's is new on each render
        store.set((now) => now.map((other) => (other.id === one.id ? { ...other, sha, data: null } : other)))
      },
      (error: unknown) => {
        if (left) return
        const why = refusalOf(error)
        if (why === null) retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS)
        else store.set((now) => now.map((other) => (other.id === one.id ? { ...other, why } : other)))
      },
    )
    return () => {
      left = true
      clearTimeout(retry)
    }
  }, [id, attempt, store])

  // a draft may be older than the sweep of files no message names; the browser's cache would still show the picture
  useEffect(() => {
    const look = () => {
      if (document.visibilityState !== 'visible') return
      for (const { id: held, sha } of store.get()) if (sha !== null) lookFor(store, held, sha)
    }
    look()
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [store])

  const add = async (files: readonly File[]) => {
    setNotice(null)
    const images = files.filter((file) => file.type.startsWith('image/'))
    if (images.length < files.length) setNotice('Only pictures can be added.')
    setPreparing((n) => n + images.length)
    let left = images.length
    for (const file of images) {
      if (store.get().length >= THREAD_FILES_MAX) {
        setNotice(`A message takes ${THREAD_FILES_MAX} pictures.`)
        break
      }
      const made = { id: crypto.randomUUID(), sha: null, why: null }
      try {
        // one after the other: four large pictures at once are more than a phone holds
        const data = await shrink(file)
        store.set((now) => (now.length < THREAD_FILES_MAX ? [...now, { ...made, data }] : now))
      } catch {
        store.set((now) => [...now, { ...made, data: null, why: "Can't read this picture. Try another." }])
      }
      left -= 1
      setPreparing((n) => n - 1)
    }
    // the ones over the limit were never prepared
    setPreparing((n) => n - left)
  }
  return {
    pictures,
    preparing: preparing > 0,
    notice,
    say: setNotice,
    add,
    remove: (gone: string) => {
      setNotice(null)
      store.set((now) => now.filter((one) => one.id !== gone))
    },
    again: (which: string) => change(which, { why: null }),
    /** its image did not load: a blip or a restart does that too, so the factory is asked */
    check: (which: string, sha: string) => lookFor(store, which, sha),
    clear: () => {
      setNotice(null)
      store.set(() => [])
    },
  }
}
