import type { HeadAction } from 'basalt-ui/cards'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ReadIssueDetail } from '@software-factory/contract'
import { PlayIcon, StopIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { notify } from 'basalt-ui'
import { Composer } from 'basalt-ui/ai'
import { useRef, useState } from 'react'
import { useOutbox } from '@/components/talk/outbox'
import { latestMessage, onHold } from '@/lib/agent'
import { goOn, sendSessionNote, sendThreadMessage, stopLead } from '@/lib/api'
import { draftStore, messageBody } from '@/lib/talk'
import { threadKey } from '@/queries/threads'

/** What he writes to a lead, and the two buttons that hold it and let it go on: one state, so Go on can send the draft. */
export function useLeadControls(issue: string, session: string) {
  const client = useQueryClient()
  const draft = useRef('')
  // a new box after Go on took the draft
  const [box, setBox] = useState(0)
  // what the stop key last did: still working offers Stop again
  const [stillWorking, setStillWorking] = useState(false)
  const read = () => client.invalidateQueries({ queryKey: ['issue', issue] })
  const failed = (title: string) => (error: Error) => notify('error', { title, message: error.message })

  const send = useMutation({
    mutationFn: (text: string) => sendSessionNote(session, { id: crypto.randomUUID(), text }),
    onSuccess: read,
    onError: failed('Your message was not stored'),
  })
  const stop = useMutation({
    mutationFn: () => stopLead(issue, crypto.randomUUID()),
    onSuccess: async (answer) => {
      setStillWorking(answer.stop === 'still_working')
      if (answer.stop === 'still_working')
        notify('warning', { message: 'On hold, but it has not stood still yet. Press Stop again.' })
      else if (answer.stop === 'no_terminal') notify('success', { message: 'On hold. No terminal was running it.' })
      else notify('success', { message: 'Stopped. It waits for Go on.' })
      await read()
    },
    onError: failed('It was not stopped'),
  })
  const resume = useMutation({
    mutationFn: () => goOn(issue, { text: draft.current.trim() || 'Go on.', call: crypto.randomUUID() }),
    onSuccess: async (answer) => {
      setStillWorking(false)
      if (!answer.woken) notify('warning', { message: answer.detail ?? 'It did not wake.' })
      draft.current = ''
      setBox((n) => n + 1)
      await read()
    },
    onError: failed('It was not let go on'),
  })
  /** the box as it stands, for Go on */
  const type = (text: string) => {
    draft.current = text
  }
  return { type, box, stillWorking, send, stop, resume }
}

export type LeadControls = ReturnType<typeof useLeadControls>

/** Stop while it works, Go on while his word holds it. */
export function leadActs(issue: ReadIssueDetail, controls: LeadControls): HeadAction[] {
  const held = onHold(issue)
  const stoppable = issue.state === 'working' || (held && controls.stillWorking)
  return [
    ...(stoppable
      ? [
          {
            id: 'stop',
            label: 'Stop',
            icon: StopIcon,
            loading: () => controls.stop.isPending,
            run: () => controls.stop.mutate(),
          },
        ]
      : []),
    ...(held
      ? [
          {
            id: 'go-on',
            label: 'Go on',
            icon: PlayIcon,
            primary: true,
            loading: () => controls.resume.isPending,
            run: () => controls.resume.mutate(),
          },
        ]
      : []),
  ]
}

export function LeadBox({
  issue,
  session,
  controls,
}: {
  issue: ReadIssueDetail
  session: string
  controls: LeadControls
}) {
  const message = latestMessage(issue, session)
  return (
    <div className="flex flex-col gap-2">
      <Composer
        key={controls.box}
        aria-label="Write to this agent"
        placeholder={
          onHold(issue)
            ? 'Write to this agent. It reads it when you let it go on.'
            : 'Write to this agent. It reads it when its turn ends.'
        }
        onDraftChange={controls.type}
        onSend={async ({ text }) => {
          await controls.send.mutateAsync(text)
          controls.type('')
        }}
      />
      {message ? (
        <output aria-label="Your message" className="flex min-w-0 flex-wrap gap-x-3 text-sm text-muted-foreground">
          <span className="min-w-0 wrap-anywhere">“{message.text}”</span>
          <span className="shrink-0 tabular-nums">{message.state}</span>
        </output>
      ) : null}
    </div>
  )
}

/** The box of a chat's agent is the chat's: what is written here is a message of that chat. */
export function ChatBox({ thread, title }: { thread: number; title: string }) {
  const client = useQueryClient()
  const { pending, refused, put } = useOutbox(thread, async (one) => {
    await sendThreadMessage(thread, messageBody(one))
    await client.invalidateQueries({ queryKey: threadKey(thread) })
  })
  const draft = draftStore(thread)
  const [kept] = useState(() => draft.get())
  const refusal = pending.map((one) => refused.get(one.id)).find((words) => words !== undefined)
  const sending = pending.length > 0 ? 'Sending.' : null
  return (
    <div className="flex flex-col gap-2">
      <Composer
        aria-label="Write to this agent"
        placeholder={`Write to ${title}`}
        defaultValue={kept}
        onDraftChange={(text) => draft.set(text)}
        onSend={({ text }) => {
          put({ text })
          draft.set('')
        }}
      />
      <p className="text-sm text-muted-foreground">
        {refusal ?? sending}{' '}
        <Link to="/chats/$id" params={{ id: String(thread) }} className="underline">
          Open the chat
        </Link>
      </p>
    </div>
  )
}
