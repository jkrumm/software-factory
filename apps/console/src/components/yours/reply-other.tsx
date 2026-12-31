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
import { ChatAsked } from '@/components/questions/card'
import { chatQuestionKey, keepDraft, keepQuestionDraft, replyDrafts } from '@/lib/outbox'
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

/** A chat's own question: its card, the same as in the chat, and the way to its message. */
export function ChatReply({ matter, onDone }: { matter: Matter; onDone: () => void }) {
  const client = useQueryClient()
  const thread = matter.thread ?? 0
  const ask = matter.chatAsk
  // one id for one text: sent again after a lost answer, it is the same message
  const message = useRef<{ text: string; id: string }>(null)
  const send = useSettle<{ text: string; answers?: number }>({
    send: ({ text, answers }) => {
      if (message.current?.text !== text) message.current = { text, id: crypto.randomUUID() }
      return sendThreadMessage(thread, { id: message.current.id, text, ...(answers === undefined ? {} : { answers }) })
    },
    keys: [['needs']],
    onSent: () => {
      if (ask) keepQuestionDraft(chatQuestionKey(thread, ask.n), '')
      notify('success', { message: 'Said to the chat' })
      void Promise.all([...OWNER_ROOTS, 'threads'].map((root) => client.invalidateQueries({ queryKey: [root] })))
      onDone()
    },
    // answered in another place meanwhile: the matter leaves, his words stay on the device
    onConflict: () => {
      notify('success', { message: 'Already answered elsewhere' })
      onDone()
    },
  })
  return (
    <div className="grid gap-3" data-testid="matter-reply">
      {ask ? (
        <ChatAsked
          name={matter.text ?? 'A chat'}
          thread={thread}
          ask={ask}
          onPick={(text, own) => send.sendAsync(own ? { text } : { text, answers: ask.n })}
        />
      ) : null}
      <Link
        to="/chats/$id"
        params={{ id: String(thread) }}
        search={ask ? { at: String(ask.n) } : {}}
        data-peek="off"
        className={cn(buttonVariants({ variant: 'secondary' }), 'justify-self-start')}
      >
        Show it in the chat
      </Link>
      {send.error ? <Alert tone="bad">{send.error}</Alert> : null}
    </div>
  )
}
