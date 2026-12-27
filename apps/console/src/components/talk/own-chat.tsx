import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useControl } from 'basalt-ui'
import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { Dialog, DialogContent } from 'basalt-ui/ui/dialog'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ForPicker } from '@/components/talk/for-picker'
import { splitThread } from '@/lib/api'
import { forBody, lastFor } from '@/lib/for-choice'
import { newNameOf, usedLast } from '@/lib/for-picker'
import { refusalOf } from '@/lib/talk'
import { nowQuery } from '@/queries/now'
import { threadKey, useThreads } from '@/queries/threads'

/** A touch this long on an answer of the standing chat brings out its action. */
const LONG_PRESS_MS = 500

/** The "For" of the new chat and its button. */
function Picker({ thread, n, onDone }: { thread: number; n: number; onDone: () => void }) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const threads = useThreads()
  const on = threads.data?.on ?? []
  const now = useQuery(nowQuery('24h'))
  const [last] = useControl(lastFor)
  const [picked, setPicked] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  // the same split again is the same chat, so one id for this dialog
  const [id] = useState(() => crypto.randomUUID())
  const fresh = threads.data?.newProducts ?? []
  // as in the new chat: a name stands while he chose it, or while a chat still has it open
  const chosen = (picked ?? last).filter((slug) => {
    const name = newNameOf(slug)
    return name === null ? on.some((one) => one.product === slug) : picked !== null || fresh.includes(name)
  })
  const make = () => {
    setBusy(true)
    setFailed(null)
    splitThread(thread, { n, id, ...forBody(chosen) }).then(
      async (made) => {
        lastFor.set(chosen)
        await client.invalidateQueries({ queryKey: threadKey(thread) })
        onDone()
        await navigate({ to: '/chats/$id', params: { id: String(made.thread) } })
      },
      (error: unknown) => {
        setBusy(false)
        setFailed(refusalOf(error) ?? 'The factory does not answer. Once more?')
      },
    )
  }
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">For</span>
        <ForPicker
          on={on}
          used={usedLast(threads.data?.used ?? [], on)}
          fresh={fresh}
          now={now.data?.products}
          value={chosen}
          onValueChange={setPicked}
        />
      </div>
      <Button variant="primary" className="self-end" onClick={make} disabled={busy}>
        <ArrowSquareOutIcon />
        Make chat
      </Button>
      {failed ? <output className="text-sm text-muted-foreground">{failed}</output> : null}
    </div>
  )
}

/**
 * An answer of the standing chat with "Make this its own chat" under it: on hover, by keyboard or by a long press, and
 * always under the newest answer.
 */
export function OwnChat({
  thread,
  n,
  newest,
  children,
}: {
  thread: number
  /** the message of his that the answer is to */
  n: number
  newest: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [held, setHeld] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const release = () => clearTimeout(timer.current)
  useEffect(() => release, [])
  return (
    <div
      className="group flex min-w-0 flex-col items-start gap-1"
      onPointerDown={(event) => {
        if (event.pointerType === 'touch') timer.current = setTimeout(() => setHeld(true), LONG_PRESS_MS)
      }}
      onPointerUp={release}
      onPointerMove={release}
      onPointerCancel={release}
    >
      {children}
      <div
        className={cn(
          !newest &&
            !held &&
            'opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:pointer-events-none',
        )}
      >
        <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
          <ArrowSquareOutIcon />
          Make this its own chat
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Make this its own chat" size="sm">
          <Picker thread={thread} n={n} onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  )
}
