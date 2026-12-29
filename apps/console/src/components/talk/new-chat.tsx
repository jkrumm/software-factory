import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { persisted, useControl } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { useState, type Ref } from 'react'
import * as z from 'zod'
import { WritingBox } from '@/components/talk/box'
import { ForPicker } from '@/components/talk/for-picker'
import { ModelMenu } from '@/components/talk/model-menu'
import { useOutbox } from '@/components/talk/outbox'
import { startThread } from '@/lib/api'
import { ModelChoice, modelNote } from '@/lib/chat-model'
import { forBody, lastFor } from '@/lib/for-choice'
import { newNameOf, usedLast } from '@/lib/for-picker'
import { draftStore } from '@/lib/talk'
import { nowQuery } from '@/queries/now'
import { threadKey, useThreads } from '@/queries/threads'

/** What he chose for the chat he is writing: it stays with its draft. */
const chosenFor = persisted('talk:for:draft', {
  version: 1,
  initial: null as string[] | null,
  schema: z.array(z.string()).nullable(),
})

/** What he chose to answer it, kept with its draft as the choice of "For" is. */
const modelFor = persisted('talk:model:draft', {
  version: 1,
  initial: null as ModelChoice | null,
  schema: ModelChoice.nullable(),
})

/**
 * The box that begins a chat, with what it is for: one draft, wherever it stands. Sending opens the chat.
 * `guess`: the product he came from.
 */
export function NewChat({
  guess,
  placeholder = 'One sentence is enough',
  ref,
}: {
  guess?: string | null | undefined
  placeholder?: string
  ref?: Ref<HTMLDivElement>
}) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const threads = useThreads()
  const [last] = useControl(lastFor)
  const on = threads.data?.on ?? []
  const fresh = threads.data?.newProducts ?? []
  const draft = draftStore('new')
  const [kept] = useState(() => draft.get())
  // a choice with nothing written is not kept: the page he comes from next says it better
  const [picked, setPicked] = useState(() => (draft.get() === '' ? null : chosenFor.get()))
  // a new product stands while he writes about it, and as a guess only while a chat still has it open
  const stands = (slug: string): boolean => {
    const name = newNameOf(slug)
    return name === null ? on.some((one) => one.product === slug) : picked !== null || fresh.includes(name)
  }
  const chosen = (picked ?? (guess ? [guess] : last)).filter(stands)
  const now = useQuery(nowQuery('24h'))
  const [answers, setAnswers] = useState(() => (draft.get() === '' ? null : modelFor.get()))
  /** What is shown stays with the draft, a guess too; with nothing written there is nothing to stay with. */
  const keepFor = (text: string, slugs: string[]) => chosenFor.set(text === '' || on.length === 0 ? null : slugs)
  const { pending, refused, unreachable, put, drop } = useOutbox('new', async (one) => {
    const chat = await startThread({
      id: one.id,
      text: one.text,
      product: one.product ?? null,
      products: one.products ?? [],
      ...(one.newProduct === undefined ? {} : { newProduct: one.newProduct }),
      ...(one.files === undefined ? {} : { files: one.files }),
      ...(one.about === undefined ? {} : { about: one.about }),
      ...(one.tier === undefined || one.effort === undefined ? {} : { tier: one.tier, effort: one.effort }),
    })
    client.setQueryData(threadKey(chat.thread), chat)
    await navigate({ to: '/chats/$id', params: { id: String(chat.thread) } })
  })
  const waiting = pending[0]
  const refusal = waiting ? refused.get(waiting.id) : undefined
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-2" data-testid="new-chat">
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">For</span>
        <ForPicker
          on={on}
          used={usedLast(threads.data?.used ?? [], on)}
          fresh={fresh}
          now={now.data?.products}
          value={chosen}
          onValueChange={(next) => {
            setPicked(next)
            keepFor(draft.get(), next)
          }}
        />
      </div>
      <WritingBox
        box="new"
        aria-label="New chat"
        placeholder={placeholder}
        defaultValue={kept}
        tall
        under={
          <ModelMenu
            value={answers}
            note={modelNote()}
            onPick={(next) => {
              setAnswers(next)
              modelFor.set(draft.get() === '' ? null : next)
            }}
          />
        }
        onDraftChange={(text) => {
          draft.set(text)
          keepFor(text, chosen)
          modelFor.set(text === '' ? null : answers)
        }}
        onSend={(text, files, about) => {
          lastFor.set(chosen)
          chosenFor.set(null)
          setPicked(null)
          modelFor.set(null)
          setAnswers(null)
          put({
            ...answers,
            text,
            ...(files.length > 0 ? { files } : {}),
            ...(about.length > 0 ? { about } : {}),
            ...forBody(chosen),
          })
          draft.set('')
        }}
      />
      {waiting ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="talk-new">
          <output>
            {refusal ?? (unreachable ? 'The factory does not answer. What you write is kept and sent.' : 'Sending')}
          </output>
          {refusal ? (
            <Button variant="ghost" size="sm" onClick={() => drop(waiting.id)}>
              Drop it
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
