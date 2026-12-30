import type { Matter, NeedItem } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { notify, useControl } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { Alert } from 'basalt-ui/ui/alert'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { Input } from 'basalt-ui/ui/input'
import { useRef, useState } from 'react'
import { dismissSignal, promoteSignal, sendThreadMessage } from '@/lib/api'
import { OWNER_ROOTS } from '@/lib/needs'
import { keepDraft, replyDrafts } from '@/lib/outbox'
import { useSettle } from '@/lib/settle'

/** A held signal: he lets it in, or turns it away with his words as the reason. */
export function SignalReply({ matter, item, onDone }: { matter: Matter; item: NeedItem; onDone: () => void }) {
  const [drafts] = useControl(replyDrafts)
  const words = drafts[matter.id] ?? ''
  const [repo, setRepo] = useState(item.unrouted?.proposal ?? '')
  const needsRepo = item.repo === null
  const settled = (message: string) => {
    keepDraft(matter.id, '')
    notify('success', { message })
    onDone()
  }
  const gone = () => settled('Already answered elsewhere')
  const letIn = useSettle<void>({
    send: () => promoteSignal(item.id, item.repo ?? repo.trim()),
    keys: [['needs']],
    onSent: () => settled('Let in: it is work now'),
    onConflict: gone,
  })
  const away = useSettle<void>({
    send: () => dismissSignal(item.id, words.trim() || 'Turned away in Yours'),
    keys: [['needs']],
    onSent: () => settled('Turned away: it stays on record'),
    onConflict: gone,
  })
  const busy = letIn.disabled || away.disabled
  return (
    <div className="grid gap-3" data-testid="matter-reply">
      {needsRepo ? (
        <ControlHome home="command">
          <Input
            aria-label="Repo"
            placeholder="Which repo is this for?"
            value={repo}
            onChange={(event) => setRepo(event.target.value)}
          />
        </ControlHome>
      ) : null}
      <ControlHome home="command">
        <Input
          aria-label="Your words"
          autoComplete="off"
          placeholder="Why you turn it away, if you do"
          maxLength={500}
          value={words}
          onChange={(event) => keepDraft(matter.id, event.target.value)}
        />
      </ControlHome>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={busy || (needsRepo && repo.trim() === '')} onClick={() => letIn.send()}>
          Let it in
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => away.send()}>
          Turn it away
        </Button>
      </div>
      {(letIn.error ?? away.error) ? <Alert tone="bad">{letIn.error ?? away.error}</Alert> : null}
    </div>
  )
}

/** A chat's own question: his words go into the chat, or the chat opens. */
export function ChatReply({ matter, onDone }: { matter: Matter; onDone: () => void }) {
  const [drafts] = useControl(replyDrafts)
  const words = drafts[matter.id] ?? ''
  const client = useQueryClient()
  // the matter's id ends in the number of the question's message
  const answers = Number(matter.id.split('_').at(-1))
  // one id for one text: sent again after a lost answer, it is the same message
  const message = useRef<{ text: string; id: string }>(null)
  const send = useSettle<void>({
    send: () => {
      const text = words.trim()
      if (message.current?.text !== text) message.current = { text, id: crypto.randomUUID() }
      return sendThreadMessage(matter.thread ?? 0, { id: message.current.id, text, answers })
    },
    keys: [['needs']],
    onSent: () => {
      keepDraft(matter.id, '')
      notify('success', { message: 'Said to the chat' })
      void Promise.all([...OWNER_ROOTS, 'threads'].map((root) => client.invalidateQueries({ queryKey: [root] })))
      onDone()
    },
  })
  return (
    <div className="grid gap-3" data-testid="matter-reply">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (words.trim() !== '' && !send.disabled) send.send()
        }}
      >
        <ControlHome home="command">
          <Input
            aria-label="Your words"
            autoComplete="off"
            placeholder="Write your answer"
            maxLength={500}
            value={words}
            onChange={(event) => keepDraft(matter.id, event.target.value)}
          />
        </ControlHome>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/chats/$id"
          params={{ id: String(matter.thread) }}
          data-peek="off"
          className={cn(buttonVariants({ variant: 'primary' }))}
        >
          Open its chat
        </Link>
        {words.trim() === '' ? null : (
          <Button variant="secondary" disabled={send.disabled} onClick={() => send.send()}>
            Send
          </Button>
        )}
      </div>
      {send.error ? <Alert tone="bad">{send.error}</Alert> : null}
    </div>
  )
}
