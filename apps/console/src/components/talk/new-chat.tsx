import { useLocation, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { notify, persisted, useControl } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { ArrowUUpLeftIcon, TrashIcon } from '@phosphor-icons/react'
import { useState, type ComponentProps, type Ref } from 'react'
import * as z from 'zod'
import type { ThreadAbout } from '@software-factory/contract'
import { WritingBox } from '@/components/talk/box'
import { ForPicker } from '@/components/talk/for-picker'
import { useModelPicker } from '@/components/talk/model-picker'
import { useOutbox } from '@/components/talk/outbox'
import { PictureRow } from '@/components/talk/picture-strip'
import { startThread } from '@/lib/api'
import { aboutStore, chipLine, withChip } from '@/lib/about'
import { ModelChoice, modelNote } from '@/lib/chat-model'
import { choiceOf, forBody } from '@/lib/for-choice'
import { newNameOf, productNamed, usedLast } from '@/lib/for-picker'
import {
  addToDraft,
  type Box,
  draftStore,
  newBoxOf,
  outboxStore,
  type Pending,
  pictureStore,
  useDraftAdded,
} from '@/lib/talk'
import { nowQuery } from '@/queries/now'
import { threadKey, useThreads } from '@/queries/threads'

/** The shared box keeps its keys; a product's own box has its own. */
const keptAs = (name: string, box: Box) => (box === 'new' ? `talk:${name}:draft` : `talk:${name}:draft:${box}`)

/** What he chose for the chat he is writing: it stays with its draft. */
const chosenStore = (box: Box) =>
  persisted(keptAs('for', box), {
    version: 1,
    initial: null as string[] | null,
    schema: z.array(z.string()).nullable(),
  })

/** What he chose to answer it, kept with its draft as the choice of "For" is. */
const modelStore = (box: Box) =>
  persisted(keptAs('model', box), {
    version: 1,
    initial: null as ModelChoice | null,
    schema: ModelChoice.nullable(),
  })

/**
 * The product's own box while it holds something, else the shared one. Once on the product's own it stays there, so
 * words he deletes do not swap the draft under him.
 */
function useNewBox(product: string | null): Box {
  const own = newBoxOf(product)
  const [draft] = useControl(draftStore(own))
  const [about] = useControl(aboutStore(own))
  const [pictures] = useControl(pictureStore(own))
  const [pending] = useControl(outboxStore(own))
  const holds = draft !== '' || about.length > 0 || pictures.length > 0 || pending.length > 0
  const [stayed, setStayed] = useState<Box | null>(null)
  if (holds && stayed !== own) setStayed(own)
  return holds || stayed === own ? own : 'new'
}

/**
 * The box that begins a chat, with what it is for. What he writes is one draft wherever the box stands; what an act put
 * for a product stands only in that product's boxes. Sending opens the chat.
 * `of`: the product he came from or looks at, by its slug, name or repo. `about`: the thing on the page, which goes
 * with the message. `open`: the page that is for writing shows it tall; elsewhere it rests on one line.
 */
export function NewChat({ of, ...props }: Omit<ComponentProps<typeof NewChatBox>, 'box'>) {
  const on = useThreads().data?.on ?? []
  const guess = productNamed(of, on)
  const box = useNewBox(guess)
  return <NewChatBox key={box} {...props} box={box} of={guess} />
}

function NewChatBox({
  box,
  of: guess,
  about: thing,
  open = false,
  fold = !open,
  placeholder = 'One sentence is enough',
  ref,
}: {
  box: Box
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
  const on = threads.data?.on ?? []
  const fresh = threads.data?.newProducts ?? []
  const draft = draftStore(box)
  const chosenFor = chosenStore(box)
  const modelFor = modelStore(box)
  const [kept] = useState(() => draft.get())
  const added = useDraftAdded(box)
  // a choice with nothing written is not kept: the page he comes from next says it better
  const [picked, setPicked] = useState(() => (draft.get() === '' ? null : chosenFor.get()))
  // a new product stands while he writes about it, and as a guess only while a chat still has it open
  const stands = (slug: string): boolean => {
    const name = newNameOf(slug)
    return name === null ? on.some((one) => one.product === slug) : picked !== null || fresh.includes(name)
  }
  const chosen = (picked ?? (guess ? [guess] : [])).filter(stands)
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
  const { pending, refused, unreachable, put, drop } = useOutbox(box, async (one) => {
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
  /** A refused message goes back into the box as it was written: nothing of it is only on the device. */
  const putBack = (one: Pending) => {
    const pictures = (one.files ?? []).map((sha) => ({ id: crypto.randomUUID(), sha, data: null, why: null }))
    pictureStore(box).set((now) => [...now, ...pictures])
    // over the most a message carries, the send says so and he takes one off
    aboutStore(box).set((now) => {
      let all = now
      for (const chip of one.about ?? []) all = withChip(all, chip) ?? [...all, chip]
      return all
    })
    const chosenThen = choiceOf(one)
    setPicked(chosenThen)
    chosenFor.set(chosenThen)
    if (one.tier !== undefined && one.effort !== undefined) {
      const choice = { tier: one.tier, effort: one.effort }
      setAnswers(choice)
      modelFor.set(choice)
    }
    addToDraft(box, one.text)
    drop(one.id)
  }
  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-2" data-testid="new-chat">
      <WritingBox
        key={added}
        box={box}
        aria-label="New chat"
        placeholder={placeholder}
        defaultValue={added === 0 ? kept : draft.get()}
        tall={open}
        collapse={fold}
        model={model}
        choices={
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
        }
        onDraftChange={(text) => {
          draft.set(text)
          keepFor(text, chosen)
          modelFor.set(text === '' ? null : answers)
        }}
        onSend={(text, files, chips) => {
          const about = withThing(chips)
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
      {waiting && refusal !== undefined ? (
        <div className="flex min-w-0 flex-col items-start gap-2 text-sm" data-testid="talk-new">
          <output className="text-muted-foreground">{refusal}</output>
          <p className="w-full break-words whitespace-pre-wrap">{waiting.text}</p>
          <PictureRow files={waiting.files ?? []} />
          {waiting.about ? (
            <p className="text-muted-foreground">Attached: {waiting.about.map((chip) => chip.label).join(', ')}</p>
          ) : null}
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => putBack(waiting)}>
              <ArrowUUpLeftIcon />
              Put it back
            </Button>
            <Button variant="ghost" size="sm" onClick={() => drop(waiting.id)}>
              <TrashIcon />
              Drop it
            </Button>
          </div>
        </div>
      ) : null}
      {waiting && refusal === undefined ? (
        <output className="text-sm text-muted-foreground" data-testid="talk-new">
          {unreachable ? 'The factory does not answer. What you write is kept and sent.' : 'Sending'}
        </output>
      ) : null}
    </div>
  )
}
