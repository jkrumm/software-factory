import { THREAD_TEXT_MAX } from '@software-factory/contract'
import type { CommentState } from '@software-factory/contract'
import type { ArtifactId } from '../domains/checkpoints/artifact.ts'
import { PAGE_BLOCK } from '../domains/marks/route.ts'
import { replyNoteId, type ThreadMessage, type ThreadStore } from '../domains/threads/thread.ts'
import { storeAnswer } from './thread-answer.ts'

/**
 * A comment of his on a document as a message to the agent of a chat (`threads().documents` picks the chat): what it says,
 * and what an edit, a delete and the agent's reply do to it. A comment sent to no chat has no message, and every function
 * here then does nothing.
 */

/** How much of the quoted passage goes with a comment; the artifact holds it whole. */
const QUOTE_MAX = 2000

export const commentId = (annotation: string): string => `annotation:${annotation}`
/** His own verdict that replaces his delegate's on a revision is a second message. */
export const verdictMessageId = (artifact: string, revision: number, reopens: boolean): string =>
  `verdict:${artifact}:${revision}${reopens ? ':reopened' : ''}`

/** A comment passed on or split off, in its own family. */
export const passedCommentId = (id: string): string => `${id}:pass`
const isComment = (messageId: string, annotation: string): boolean =>
  messageId.replace(/(:pass)+$/, '') === commentId(annotation)

const CHANGED = 'He changed his comment:'

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** His words, then what the page says about them; only his words are cut when both do not fit. */
export function pageText(words: string, page: readonly string[]): string {
  const block = [PAGE_BLOCK, ...page].join('\n')
  return `${cut(words, THREAD_TEXT_MAX - block.length - 2)}\n\n${block}`.toWellFormed()
}

export interface CommentedPage {
  artifact: ArtifactId
  title: string
  revision: number
  annotation: string
  quote: string
  path: string | null
}

export const commentText = (words: string, on: CommentedPage): string =>
  pageText(words, [
    `document: ${on.title}`,
    `artifact: ${on.artifact}, revision ${on.revision}`,
    ...(on.path ? [`path: ${on.path}`] : []),
    ...(on.quote ? [`quoted: ${cut(on.quote, QUOTE_MAX)}`] : []),
    `answer with: factory artifact annotation-reply ${on.artifact} ${on.annotation} --disposition applied|deferred|declined --note "..."`,
  ])

const untaken = (m: ThreadMessage): boolean => m.takenAt === null && m.answeredAt === null

/** The comment changed. Not taken yet: its message changes with it. Taken: a second message says so. True: one was added. */
export async function changeComment(
  store: ThreadStore,
  on: CommentedPage,
  input: { words: string; his: boolean; at: Date },
): Promise<boolean> {
  const last = (await store.family(commentId(on.annotation))).at(-1)
  if (!last) return false
  await store.lock(last.thread)
  const now = (await store.get(last.n)) ?? last
  const followUp = !isComment(now.id, on.annotation)
  if (untaken(now)) {
    const words = followUp ? `${CHANGED}\n${input.words}` : input.words
    await store.retext(now.n, commentText(words, on), now.author === 'owner' && input.his ? 'owner' : 'host')
    // no message is added for an untaken one, and his edit is his next word on it
    if (input.his) await store.goOn(now.thread, input.at)
    return false
  }
  const added = await store.add({
    id: `${commentId(on.annotation)}:${input.at.getTime()}`,
    thread: now.thread,
    plan: now.plan,
    author: input.his ? 'owner' : 'host',
    kind: 'comment',
    to: now.n,
    text: commentText(`${CHANGED}\n${input.words}`, on),
    at: input.at,
  })
  return added !== null
}

/** The comment is gone: what still waits for an answer is closed as withdrawn, and nobody is woken for it. */
export async function withdrawComment(store: ThreadStore, annotation: string, at: Date): Promise<void> {
  for (const message of await store.family(commentId(annotation))) {
    if (message.answeredAt) continue
    await store.lock(message.thread)
    await store.retext(message.n, pageText('(he withdrew this comment)', []), message.author)
    await store.answered(message.n, at)
  }
}

/**
 * The agent's reply closes what it was handed of the comment; its note is the chat's one line. A change of his it has
 * not taken stays open, for the next take.
 */
export async function replyToComment(
  store: ThreadStore,
  annotation: string,
  input: { note: string; at: Date },
): Promise<void> {
  const id = commentId(annotation)
  const first = (await store.family(id))[0]
  if (!first) return
  await store.lock(first.thread)
  // read under the lock: a take may run beside this
  const unanswered = (await store.family(id)).filter((message) => !message.answeredAt)
  const taken = unanswered.filter((message) => message.takenAt)
  // none taken: a reply before the take answers the comment itself, never a change that waits
  const open = taken.length > 0 ? taken : unanswered.filter((message) => isComment(message.id, annotation))
  const last = open.pop()
  if (!last) return
  const text = cut(input.note, THREAD_TEXT_MAX).toWellFormed()
  await storeAnswer(store, last, { text, at: input.at, id: replyNoteId(last.n) })
  for (const earlier of open) await store.answered(earlier.n, input.at)
}

/** Where a comment stands, from its latest message's times. */
export async function commentState(store: ThreadStore, annotation: string): Promise<CommentState | null> {
  const last = (await store.family(commentId(annotation))).at(-1)
  if (!last) return null
  if (last.answeredAt) return 'answered'
  return last.takenAt ? 'reading' : 'sent'
}
