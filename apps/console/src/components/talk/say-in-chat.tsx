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
export interface SayInChatProps {
  to: z.input<typeof ThreadOwnerSayBody>['to']
  text: string
  /** the title of a chat this opens */
  about?: string
  label: string
}

/** A button that writes his sentence into a chat: a toast names the chat, links to it and takes it back. */
export function SayInChat({ to, text, about, label }: SayInChatProps) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const sent = useRef<{ id: string; at: number } | null>(null)
  // the chats held read again too: a message taken back leaves the page he is on
  const refresh = () => Promise.all([['threads'], ['thread']].map((queryKey) => client.invalidateQueries({ queryKey })))
  const undo = async (id: string) => {
    try {
      const { undone } = await unsayInChat(id)
      sent.current = null
      if (undone) await refresh()
      else notify('warning', { message: 'Too late to take back: the agent has read it' })
    } catch (error) {
      // the toast drops a failed Undo, and the agent would act on what he believes withdrawn
      notify('error', {
        title: 'Message not taken back',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  const say = useMutation({
    mutationFn: (id: string) => sayInChat({ to, text, id, ...(about === undefined ? {} : { about }) }),
    onSuccess: (said) => {
      notify('success', {
        message: `Said in ${said.title}`,
        key: `said:${said.id}`,
        autoClose: UNDO_MS,
        action: { label: 'Open', run: () => navigate({ to: '/chats/$id', params: { id: String(said.thread) } }) },
        undo: { windowMs: UNDO_MS, revert: () => undo(said.id) },
      })
      return refresh()
    },
    onError: (error) => {
      sent.current = null
      notify('error', { title: 'Message not sent', message: error.message })
    },
  })
  const click = () => {
    const now = Date.now()
    if (sent.current && now - sent.current.at < SAME_CLICK_MS) return
    sent.current = { id: crypto.randomUUID(), at: now }
    say.mutate(sent.current.id)
  }
  return (
    <Button variant="ghost" size="sm" disabled={say.isPending} onClick={click}>
      <ChatCircleIcon />
      {label}
    </Button>
  )
}
