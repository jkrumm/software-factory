import { ChatCircleIcon } from '@phosphor-icons/react'
import type { ThreadOwnerSayBody } from '@software-factory/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { notify } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { useRef } from 'react'
import type * as z from 'zod'
import { sayInChat, unsayInChat } from '@/lib/api'

/** A second click within this is the same message. */
const SAME_CLICK_MS = 3_000
/** How long the toast offers Undo; the server refuses it once the agent has taken the message. */
const UNDO_MS = 60_000

/** What a button says for him, into the chat that owns the matter. */
interface Said {
  to: z.input<typeof ThreadOwnerSayBody>['to']
  text: string
  /** the title of a chat this opens */
  about?: string
}

/** Writes his sentence into a chat: a toast names the chat, links to it and takes it back. */
export function useSayInChat() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const sent = useRef<{ id: string; at: number; text: string } | null>(null)
  // the chats held read again too: a message taken back leaves the page he is on
  const refresh = () => client.invalidateQueries()
  const open = (thread: number) => navigate({ to: '/chats/$id', params: { id: String(thread) } })
  const undo = async (id: string, thread: number) => {
    try {
      const { undone } = await unsayInChat(id)
      sent.current = null
      if (undone) await refresh()
      else
        notify('warning', {
          message: 'It was already read. Say it in the chat',
          action: { label: 'Open', run: () => open(thread) },
        })
    } catch (error) {
      // the toast drops a failed Undo, and the agent would act on what he believes withdrawn
      notify('error', {
        title: 'Message not taken back',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const say = useMutation({
    mutationFn: ({ to, text, about, id }: Said & { id: string }) =>
      sayInChat({ to, text, id, ...(about === undefined ? {} : { about }) }),
    onSuccess: (said, { text }) => {
      notify('success', {
        title: `Said in ${said.title}`,
        message: text,
        key: `said:${said.id}`,
        autoClose: UNDO_MS,
        action: { label: 'Open', run: () => open(said.thread) },
        undo: { windowMs: UNDO_MS, revert: () => undo(said.id, said.thread) },
      })
      return refresh()
    },
    onError: (error) => {
      sent.current = null
      notify('error', { title: 'Message not sent', message: error.message })
    },
  })
  /** `onSent` runs once the chat has it: a form clears what it sent, and keeps it where the send failed. */
  const run = (said: Said, onSent?: () => void) => {
    const now = Date.now()
    if (sent.current?.text === said.text && now - sent.current.at < SAME_CLICK_MS) return
    const id = crypto.randomUUID()
    sent.current = { id, at: now, text: said.text }
    say.mutate({ ...said, id }, onSent && { onSuccess: onSent })
  }
  return { busy: say.isPending, run }
}

/** The same as a button in a row. */
export function SayInChat({ label, ...said }: Said & { label: string }) {
  const say = useSayInChat()
  return (
    <Button variant="ghost" size="sm" disabled={say.busy} onClick={() => say.run(said)}>
      <ChatCircleIcon />
      {label}
    </Button>
  )
}
