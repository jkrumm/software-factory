import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { notify } from 'basalt-ui'
import * as z from 'zod'
import { useAsk } from '@/components/talk/ask-about'
import { useSayInChat } from '@/components/talk/say-in-chat'
import type { Act, Does, Way, Write } from '@/lib/acts'
import { requestOf } from '@/lib/act-request'
import { ApiError, fetchChat, fetchThreads, sendAct } from '@/lib/api'
import { peekSearch } from '@/lib/peek'
import { productNamed } from '@/lib/for-picker'
import { addToDraft, newBoxOf } from '@/lib/talk'
import type { ThingRef } from '@/lib/thing'
import { markBuiltNext } from '@/queries/now'
import { useThreads } from '@/queries/threads'

const UNDO_MS = 10_000

const Answer = z.looseObject({
  stop: z.string().optional(),
  agent: z.string().nullish(),
  woken: z.boolean().optional(),
  detail: z.string().nullish(),
  running: z.looseObject({ helpers: z.number() }).nullish(),
  /** read back from the list after "Mark as new": a chat no agent has spoken in takes no mark */
  marked: z.boolean().optional(),
})

const send = async (write: Write) => {
  const request = requestOf(write, crypto.randomUUID())
  const { path } = request
  const body = write.newest
    ? {
        ...(request.body as object),
        [write.newest]: (await fetchChat(Number(write.params?.thread))).messages.at(-1)?.n ?? 0,
      }
    : request.body
  const answer = await sendAct(write.method, path, body, Answer)
  if (!write.route.endsWith('/unread')) return answer
  // the mark is written: a list that cannot be read must not call it failed, and the rail shows what stands
  const marked = await fetchThreads().then(
    ({ threads }) => threads.find((one) => one.thread === Number(write.params?.thread))?.new,
    () => undefined,
  )
  return { ...answer, marked }
}

const why = (error: unknown) =>
  (error instanceof ApiError ? error.detail : null) ?? 'The factory did not answer. Try it again.'

/** Why an answered write did not do what was asked; null: it did. `again`: sending the same write once more may. */
function unmet(write: Write, answer: z.infer<typeof Answer>): { warning: string; again: boolean } | null {
  if (write.route.endsWith('/pause') && answer.stop === 'still_working')
    return { warning: 'On hold, but it has not stood still yet.', again: true }
  if (write.route.endsWith('/stop') && answer.agent === 'still_working')
    return { warning: 'It is still answering.', again: true }
  if (write.route.endsWith('/note') && answer.woken === false)
    return { warning: answer.detail ?? 'It did not wake.', again: false }
  if (answer.marked === false) return { warning: 'Nothing in it to mark as new', again: false }
  return null
}

/** The helpers that go on after the write stopped their agent. */
const goingOn = (does: Extract<Does, { kind: 'write' }>, answer: z.infer<typeof Answer>) =>
  does.reads === 'stop-chat' ? (answer.running?.helpers ?? 0) : 0

/** What a written act says it did. */
function done(does: Extract<Does, { kind: 'write' }>, answer: z.infer<typeof Answer>): string {
  const helpers = goingOn(does, answer)
  if (helpers === 0) return does.done
  return `${does.done}. ${helpers === 1 ? 'One agent goes' : `${helpers} agents go`} on`
}

export type OpenDialog = (go: 'rename' | 'join' | 'move', thread: number) => void

/** Runs an act: a write with its toast and way back, a sentence, a box that waits for his words, or a way to a place. */
export function useRunAct(openDialog: OpenDialog) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const say = useSayInChat()
  const { put } = useAsk()
  const on = useThreads().data?.on
  // a product with no chats has no box of its own: what is put for it stays in the shared one, where it is seen
  const boxFor = (product: string | null) => newBoxOf(productNamed(product, on ?? []))
  // every count on the page follows
  const read = () => client.invalidateQueries()

  const warn = (missed: NonNullable<ReturnType<typeof unmet>>, again: () => void) =>
    notify('warning', {
      message: missed.warning,
      ...(missed.again ? { action: { label: 'Stop again', run: again } } : {}),
    })

  /** A write sent to take an act back, or once more: its answer is read as the act's own is. */
  const takeBack = async (write: Write, failed = 'Not taken back') => {
    try {
      const missed = unmet(write, await send(write))
      if (missed) warn(missed, () => void takeBack(write, 'Not stopped'))
    } catch (error) {
      notify('error', { title: failed, message: why(error) })
    }
    await read()
  }

  const writeAct = async (does: Extract<Does, { kind: 'write' }>): Promise<void> => {
    // "Build it next" moves its row at once; the read below says what stands, a refusal included
    const next = does.write.route === '/v1/queue/next' ? (does.write.body as { issue: string }).issue : null
    if (next) markBuiltNext(client, next, true)
    try {
      const answer = await send(does.write)
      const missed = unmet(does.write, answer)
      const undo = does.undo
      const rest = goingOn(does, answer) > 0 ? does.rest : undefined
      if (missed) warn(missed, () => void takeBack(does.write, 'Not stopped'))
      else
        notify('success', {
          message: done(does, answer),
          ...(rest ? { autoClose: UNDO_MS, action: { label: rest.label, run: () => say.run(rest.say) } } : {}),
          ...(undo ? { autoClose: UNDO_MS, undo: { windowMs: UNDO_MS, revert: () => takeBack(undo) } } : {}),
        })
    } catch (error) {
      // where the re-read fails too, nothing else would take the mark back
      if (next) markBuiltNext(client, next, false)
      notify('error', {
        title: does.failed,
        message: why(error),
        action: { label: 'Try again', run: () => void writeAct(does) },
      })
    }
    await read()
  }

  const newChat = (product: string | null) =>
    // oxlint-disable-next-line basalt/router-search -- `new` and `for` are that route's own validated params, no store field holds them; no basalt-ui gap
    void navigate({ to: '/chats', search: { new: true, ...(product === null ? {} : { for: product }) } })
  const openChat = (thread: number) => void navigate({ to: '/chats/$id', params: { id: String(thread) } })

  const go = (way: Way, ref: ThingRef) => {
    if (way.go === 'open' || way.go === 'agent') router.history.push(way.path)
    else if (way.go === 'open-tab') window.open(way.path, '_blank', 'noopener')
    else if (way.go === 'look') window.open(way.url, '_blank', 'noopener')
    else if (way.go === 'copy') {
      const text = way.text.startsWith('/') ? `${window.location.origin}${way.text}` : way.text
      navigator.clipboard.writeText(text).then(
        () => notify('success', { message: way.said }),
        () => notify('error', { message: `Not copied: ${text}` }),
      )
    } else if (way.go === 'ask') {
      const { label, value, read: readName, args, path: address } = way
      const product = productNamed(way.product, on ?? [])
      put({ label, value, read: readName, args, at: new Date().toISOString(), address }, boxFor(product))
      newChat(product)
    } else if (way.go === 'beside')
      void navigate({
        to: '/chats/$id',
        params: { id: String(way.thread) },
        search: peekSearch({ kind: 'issue', id: String(way.change), beside: true }) as never,
      })
    else if (way.go === 'new-chat') newChat(way.product)
    else if (way.go === 'queue')
      void navigate({ to: '/work', search: { station: 'can_start,cannot', product: way.product } as never })
    else if (ref.kind === 'chat') openDialog(way.go, ref.thread)
  }

  return (act: Act, ref: ThingRef): void => {
    if (act.grey !== undefined) {
      notify('info', { message: act.grey, key: 'act-grey' })
      return
    }
    const does = act.does
    if (does.kind === 'write') void writeAct(does)
    else if (does.kind === 'say') say.run({ to: does.say.to, text: does.say.text })
    else if (does.kind === 'way') go(does.way, ref)
    else {
      addToDraft(does.thread ?? boxFor(does.product), does.text)
      if (does.thread === null) newChat(does.product)
      else openChat(does.thread)
    }
  }
}
