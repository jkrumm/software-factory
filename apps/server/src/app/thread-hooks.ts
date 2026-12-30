import type { HookEventAnswer, StopCheck, StopCheckBody } from '@software-factory/contract'
import type { SpoolLine } from '@software-factory/contract/spool'
import {
  blockNumbers,
  closingSha,
  isStopped,
  onlyPoints,
  type ThreadMessage,
  OWN_IDS,
  readClosing,
  SAME_STOP_MS,
  sendBackText,
  type ThreadStore,
} from '../domains/threads/thread.ts'
import type { Clock } from '../kernel/clock.ts'
import type { Key } from '../kernel/keys.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { storeAnswer } from './thread-answer.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The unit of work over the chats, as the composition hands it on. */
export type ThreadUow = UnitOfWork<{ threads: ThreadStore }>

/** A closing text of only "Asked." says that the question is in the chat: it is read as no words at all. */
const isAskedOnly = (text: string): boolean => /^Asked\.?$/.test(text.trim())

/**
 * A turn that only a background task's end started, after he stopped and with nothing else owed, says nothing to him: his
 * Stop waits for his next word. What the task brought stays in the agent's session.
 */
function saysNothing(open: readonly ThreadMessage[], wokenSince: string | undefined, at: Date): boolean {
  if (wokenSince === undefined) return false
  const since = Date.parse(wokenSince)
  // judged as of the turn's end: a replay of the line after Go on must say nothing again
  const held = open.every((m) => m.stoppedAt !== null && (m.goneOnAt === null || m.goneOnAt > at))
  return held && open.some((m) => m.stoppedAt !== null && m.stoppedAt.getTime() >= since)
}

/** Stores what a closing text comes to, under the chat's lock, and says which message the agent is turned back for. */
async function close(
  store: ThreadStore,
  thread: number,
  input: StopCheckBody & { at: Date; canSendBack: boolean },
): Promise<{ sendBack: number | null; stored: boolean }> {
  const { at, closingText = '' } = input
  const nothing = { sendBack: null, stored: false }
  await store.lock(thread)
  const chat = await store.thread(thread)
  if (!chat) return nothing
  const sourceSha = closingSha(closingText)
  // a stop check is a stop of its own; only the line that records a stop can tell one already stored
  if (!input.canSendBack) {
    const from = new Date(at.getTime() - SAME_STOP_MS)
    const to = new Date(at.getTime() + SAME_STOP_MS)
    if (await store.said(thread, sourceSha, { from, at, to })) return nothing
  }
  const open = await store.openAt(thread, at)
  if (saysNothing(open, input.wokenSince, at)) return nothing
  const closing = readClosing({
    ...input,
    text: isAskedOnly(closingText) ? '' : closingText,
    open: open.map((message) => message.n),
    stopped: open.filter(isStopped).map((message) => message.n),
    answered: await store.answeredAmong(thread, blockNumbers(closingText), at),
  })
  // the question this turn ended on, when nothing came after it; a woken turn's own question is one stored since it woke
  const newest = await store.newestAt(thread, at)
  const ofThisTurn =
    input.wokenSince === undefined ||
    (input.wokenAt !== undefined && newest !== null && newest.storedAt.getTime() >= Date.parse(input.wokenAt))
  const asked = newest?.kind === 'question' && newest.author === 'thread' && ofThisTurn ? newest : null
  let stored = false
  const said = { thread, author: 'thread' as const, sourceSha, at }
  for (const { kind, to, text } of closing.said) {
    if (kind === 'answer') {
      const asked = open.find((message) => message.n === to)
      if (asked && (await storeAnswer(store, asked, { text, at, sourceSha }))) stored = true
      continue
    }
    // the three lines closed an ended chat: what its agent says after them is no news
    if (chat.endedAt !== null) continue
    // a word on another message is not the pointer
    if (asked && (to === null || to === asked.to) && onlyPoints(text)) continue
    const id = `${OWN_IDS}closing:${thread}:${at.toISOString()}:${sourceSha}:${to ?? ''}` as Key
    stored = (await store.add({ ...said, id, plan: null, kind, to, text })) !== null || stored
  }
  return { sendBack: closing.sendBack, stored }
}

/** What the hooks of a chat's agent do: each line is written on the live session, and the closing text is the answer. */
export function threadHooks(deps: { uow: ThreadUow; clock: Clock }) {
  return {
    async record(thread: number, line: SpoolLine): Promise<Result<HookEventAnswer, PortError>> {
      const at = new Date(line.at)
      const payload = line.payload ?? {}
      const ended = line.kind === 'turn_ended'
      return deps.uow.run(async ({ threads }) => {
        const heard = await threads.heard(thread, {
          kind: line.kind,
          at,
          transcript: typeof payload.transcriptPath === 'string' ? payload.transcriptPath : null,
          // an interrupt says nothing of what still runs: the row keeps what it knew
          background:
            ended && payload.interrupted !== true
              ? payload.backgroundTasks === true
              : line.kind === 'turn_started'
                ? false
                : null,
          walled: line.kind === 'limit_stop',
          context: line.kind === 'session_started',
        })
        // the words are kept whichever session said them: only the row is the live one's
        const closed =
          ended && typeof payload.closingText === 'string'
            ? await close(threads, thread, {
                at,
                closingText: payload.closingText,
                backgroundTasks: payload.backgroundTasks === true,
                stopHookActive: payload.stopHookActive === true,
                wokenSince: typeof payload.wokenSince === 'string' ? payload.wokenSince : undefined,
                wokenAt: typeof payload.wokenAt === 'string' ? payload.wokenAt : undefined,
                canSendBack: false,
              })
            : null
        return ok<HookEventAnswer>({ recorded: heard || (closed?.stored ?? false), reacted: null })
      })
    },

    async stopCheck(thread: number, input: StopCheckBody): Promise<Result<StopCheck, PortError>> {
      const at = deps.clock.now()
      return deps.uow.run(async ({ threads }) => {
        const { sendBack } = await close(threads, thread, { ...input, at, canSendBack: true })
        return ok<StopCheck>(
          sendBack === null ? { sendBack: false, message: null } : { sendBack: true, message: sendBackText(sendBack) },
        )
      })
    },
  }
}

export type ThreadHooks = ReturnType<typeof threadHooks>
