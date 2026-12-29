import { useLocation, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { notify, persisted, useControl } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { useState, type Ref } from 'react'
import * as z from 'zod'
import type { ThreadAbout } from '@software-factory/contract'
import { WritingBox } from '@/components/talk/box'
import { ForPicker } from '@/components/talk/for-picker'
import { useModelPicker } from '@/components/talk/model-picker'
import { useOutbox } from '@/components/talk/outbox'
import { startThread } from '@/lib/api'
import { chipLine, withChip } from '@/lib/about'
import { ModelChoice, modelNote } from '@/lib/chat-model'
import { forBody, lastFor } from '@/lib/for-choice'
import { newNameOf, productOfRepo, usedLast } from '@/lib/for-picker'
import { draftStore, useDraftAdded } from '@/lib/talk'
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
 * `of`: the product he came from or looks at, by its slug, name or repo. `about`: the thing on the page, which goes
 * with the message. `open`: the page that is for writing shows it tall; elsewhere it rests on one line.
 */
export function NewChat({
  of,
  about: thing,
  open = false,
  fold = !open,
  placeholder = 'One sentence is enough',
  ref,
}: {
  of?: string | null | undefined
  about?: string | undefined
  open?: boolean
  /** rests on one line until it is used */
  fold?: boolean
  placeholder?: string
  ref?: Ref<HTMLDivElement>
}) {
  const address = useLocation({ select: (location) => location.pathname })
  const navigate = useNavigate()
  const client = useQueryClient()
  const threads = useThreads()
  const [last] = useControl(lastFor)
  const on = threads.data?.on ?? []
  const fresh = threads.data?.newProducts ?? []
  const draft = draftStore('new')
  const [kept] = useState(() => draft.get())
  const added = useDraftAdded('new')
  // a choice with nothing written is not kept: the page he comes from next says it better
  const [picked, setPicked] = useState(() => (draft.get() === '' ? null : chosenFor.get()))
  // a new product stands while he writes about it, and as a guess only while a chat still has it open
  const stands = (slug: string): boolean => {
    const name = newNameOf(slug)
    return name === null ? on.some((one) => one.product === slug) : picked !== null || fresh.includes(name)
  }
  // the page names its product by slug, by a repo of it or by its name
  const guess =
    on.find((one) => one.product === of)?.product ?? productOfRepo(of, on) ?? on.find((one) => one.name === of)?.product
  const chosen = (picked ?? (guess ? [guess] : last)).filter(stands)
  const now = useQuery(nowQuery('24h'))
  const [answers, setAnswers] = useState(() => (draft.get() === '' ? null : modelFor.get()))
  const model = useModelPicker(answers, modelNote(), (next) => {
    setAnswers(next)
    modelFor.set(draft.get() === '' ? null : next)
  })
  const withThing = (chips: ThreadAbout[]): ThreadAbout[] => {
    if (thing === undefined) return chips
    const words = chipLine(thing, 200)
    const chip = { label: words, value: words, read: 'page', args: [], at: new Date().toISOString(), address }
    const carried = withChip(chips, chip)
    if (carried !== null) return carried
    notify('warning', { message: 'Five things are attached already, so this page did not go with it.', key: 'about' })
    return chips
  }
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
      <WritingBox
        key={added}
        box="new"
        aria-label="New chat"
        placeholder={placeholder}
        defaultValue={added === 0 ? kept : draft.get()}
        tall={open}
        collapse={fold}
        model={model}
        choices={
          <ForPicker
            none="Not said yet"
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
        }
        onDraftChange={(text) => {
          draft.set(text)
          keepFor(text, chosen)
          modelFor.set(text === '' ? null : answers)
        }}
        onSend={(text, files, chips) => {
          const about = withThing(chips)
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
