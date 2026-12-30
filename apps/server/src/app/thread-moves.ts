import { joinText, type JoinMoved, moveRefusal, UNDO_MS, wentOnWords } from '../domains/threads/moves.ts'
import { isTalk, OWN_IDS, type Thread, type ThreadMessage, type ThreadStore } from '../domains/threads/thread.ts'
import { END_IDS } from '../kernel/end-ids.ts'
import type { Key } from '../kernel/keys.ts'
import { passedCommentId } from './document-messages.ts'
import { err, ok, type Result } from '../kernel/result.ts'

/**
 * Splitting, joining and passing on (`docs/architecture.md` "Chats"), on the caller's transaction. The caller holds the
 * lock of every chat named and has checked that both are on.
 */

export type MoveError = { kind: 'move'; detail: string }
const refuse = (detail: string): Result<never, MoveError> => err({ kind: 'move', detail })

/** A copy's id: one for a message, and a comment's stays in its family, so its reply, edit and withdrawal reach it. */
const copyId = (message: ThreadMessage): Key =>
  (message.kind === 'comment' ? passedCommentId(message.id) : `${OWN_IDS}pass:${message.n}`) as Key

const unanswered = (message: ThreadMessage): boolean => message.answeredAt === null

/** A message of the chat that may go on, with the copy it has already. */
async function movable(store: ThreadStore, thread: number, n: number) {
  const message = await store.get(n)
  if (message?.thread !== thread) return refuse(`no message ${n} in this chat`)
  const [travel] = await store.travel([n])
  return ok({ message, to: travel?.passed ?? null })
}

/** Why a chat with a plan becomes no talk: a talk holds none and hears of none. */
export const holdsPlans = (thread: number): string => `chat ${thread} holds a plan, and a talk holds none`

/** The message, whole and still his, in the other chat; the first is closed there and answered once, in the other. */
export async function passMessage(
  store: ThreadStore,
  input: { from: number; n: number; into: number; at: Date },
): Promise<Result<{ thread: number; n: number }, MoveError>> {
  const found = await movable(store, input.from, input.n)
  if (!found.ok) return found
  const { message, to } = found.value
  if (to) {
    const copy = await store.byId(copyId(message))
    if (to.thread === input.into && copy) return ok({ thread: to.thread, n: copy.n })
    return refuse(moveRefusal(message, true) ?? `message ${message.n} went on to another chat already`)
  }
  const why = moveRefusal(message, false) ?? (unanswered(message) ? null : `message ${message.n} has an answer`)
  if (why !== null) return refuse(why)
  await store.reopen(input.into, input.at)
  const copy = await store.copyMessage({
    of: message,
    id: copyId(message),
    into: input.into,
    at: input.at,
    answeredAt: null,
  })
  if (!copy) return refuse(`message ${message.n} could not be stored in chat ${input.into}`)
  await store.settle(message.n, input.at)
  return ok({ thread: input.into, n: copy.n })
}

/**
 * A new chat that begins with message `n` and a copy of the notes. From a talk it holds everything said up to the answer to
 * `n` and the talk stays as it is; else message `n` goes on there and is closed where it was. The same `id` again is it.
 */
export async function splitChat(
  store: ThreadStore,
  chat: Thread,
  input: {
    n: number
    id: string
    product: string | null
    products: string[]
    newProduct: string | null
    notes: { text: string; author: 'thread' | 'owner' | 'factory' }
    at: Date
  },
): Promise<Result<{ thread: number }, MoveError>> {
  const made = await store.madeBy(input.id)
  if (made) return ok({ thread: made.thread })
  const found = await movable(store, chat.thread, input.n)
  if (!found.ok) return found
  const { message, to } = found.value
  const talk = isTalk(chat)
  // what a talk said stays with it, so what went on once may begin another chat too
  const why = moveRefusal(message, !talk && to !== null)
  if (why !== null) return refuse(why)
  const { n, product, products, newProduct } = input
  const thread = await store.open({ madeId: input.id, product, products, newProduct, at: input.at })
  if (thread === null) return refuse(`the id ${input.id} is taken`)
  if (talk) await store.copyTalk({ from: chat.thread, into: thread, upTo: n, at: input.at })
  else
    await store.copyMessage({
      of: message,
      id: copyId(message),
      into: thread,
      at: input.at,
      answeredAt: message.answeredAt,
    })
  // a page nobody wrote on is not copied: the new chat makes its own from its first message
  if (input.notes.text !== '')
    await store.addNotes(thread, {
      version: 1,
      text: input.notes.text,
      author: input.notes.author,
      at: input.at,
      session: null,
    })
  if (!talk && unanswered(message)) await store.settle(message.n, input.at)
  return ok({ thread })
}

/** `from` goes on in `into`: plans, rhythm and open messages move, the other agent gets both pages, `from` ends. */
export async function joinChats(
  store: ThreadStore,
  input: { from: Thread; into: Thread; theirs: string; ours: string; at: Date },
): Promise<Result<{ thread: number; into: number }, MoveError>> {
  const { from, into, at } = input
  if (from.thread === into.thread) return refuse('a chat cannot be joined into itself')
  if (into.endedAt !== null) return refuse(`chat ${into.thread} has ended`)
  if (from.endedAt !== null) return refuse(`chat ${from.thread} has ended`)
  if (isTalk(into) && (await store.heldPlans(from.thread)).length > 0) return refuse(holdsPlans(from.thread))
  // an ask to close belongs to its chat: it is closed here, never taken along
  const unanswered = await store.unanswered(from.thread)
  const asks = unanswered.filter((message) => message.id.startsWith(END_IDS))
  const open = unanswered.filter((message) => !asks.includes(message)).map((message) => message.n)
  for (const ask of asks) await store.settle(ask.n, at)
  const plans = await store.movePlans(from.thread, into.thread, at)
  const rhythm = await store.moveRhythm(from.thread, into.thread)
  await store.moveMessages(open, into.thread, from.thread)
  await store.addProducts(into.thread, from.products)
  const note = await store.add({
    id: `${OWN_IDS}join:${from.thread}:${at.toISOString()}` as Key,
    thread: into.thread,
    plan: null,
    author: 'factory',
    kind: 'message',
    to: null,
    text: joinText({ from: from.thread, title: from.title, theirs: input.theirs, ours: input.ours }),
    at,
  })
  if (!note) return refuse('the join was stored already')
  const moved: JoinMoved = { messages: open, plans, rhythm, note: note.n }
  await store.end(from.thread, { at, why: wentOnWords(into.title), words: null, joined: { into: into.thread, moved } })
  return ok({ thread: from.thread, into: into.thread })
}

/**
 * A chat split off goes back where it came from, within the hour: its plans, rhythm and every message since. The messages
 * keep their numbers, so they stand in their old order. It ends as one that went on there, so what it filed counts there.
 */
export async function undoSplit(
  store: ThreadStore,
  chat: Thread,
  input: { begun: { copy: number; original: number }; into: Thread; at: Date },
): Promise<Result<{ thread: number; into: number }, MoveError>> {
  const { begun, into, at } = input
  const { thread } = chat
  if (chat.endedAt !== null) return refuse(`chat ${thread} has ended`)
  if (at.getTime() - chat.madeAt.getTime() > UNDO_MS) return refuse('a split is taken back within the hour only')
  if ((await store.ending(into.thread)).joinedInto !== null)
    return refuse(`chat ${into.thread} was joined into another`)
  await store.reopen(into.thread, at)
  await store.movePlans(thread, into.thread, at)
  await store.moveRhythm(thread, into.thread)
  await store.takeBack({ thread, into: into.thread, ...begun, at })
  await store.end(thread, { at, why: wentOnWords(into.title), words: null, joined: { into: into.thread, moved: null } })
  return ok({ thread, into: into.thread })
}

/** Puts a joined chat back within the hour, while none of the messages that went with it has an answer. */
export async function undoJoin(
  store: ThreadStore,
  thread: number,
  at: Date,
): Promise<Result<{ thread: number }, MoveError>> {
  const { joinedInto, joinedAt, moved } = await store.ending(thread)
  if (joinedInto === null || !joinedAt || !moved) return refuse(`chat ${thread} was not joined`)
  if (at.getTime() - joinedAt.getTime() > UNDO_MS) return refuse('a join is put back within the hour only')
  for (const n of moved.messages) {
    if ((await store.get(n))?.answeredAt) return refuse(`message ${n} was answered in chat ${joinedInto} already`)
  }
  await store.movePlans(joinedInto, thread, at, moved.plans)
  if (moved.rhythm) await store.moveRhythm(joinedInto, thread)
  await store.moveMessages(moved.messages, thread, null)
  await store.settle(moved.note, at)
  await store.reopen(thread, at)
  return ok({ thread })
}
