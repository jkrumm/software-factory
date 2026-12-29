import type { SessionStory } from '@software-factory/contract'
import { parseLeadKey } from '../domains/leads/names.ts'
import type { LeadStore, LiveFiles } from '../domains/leads/ports.ts'
import {
  emptyStory,
  finishStory,
  type Folded,
  foldStory,
  presentStep,
  quietStory,
  type StoredEntry,
  storyEvents,
  type StoryCursor,
  type StoryStore,
} from '../domains/leads/story.ts'
import { type ThreadStore, threadOfSession } from '../domains/threads/thread.ts'
import type { Clock } from '../kernel/clock.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { errorAttrs, passAttrs, reportLine } from '../kernel/telemetry.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/**
 * What agents say and do, from the live files their hooks append to into `factory.session_story` (`domains/leads/story.ts`
 * folds it). A file is read from the last byte on: at most once a second while somebody reads the story, else once a minute
 * by the leads' tick. An agent never waits for any of this, and nothing is asked of it again.
 */

const WATCHED_MS = 1_000
const UNWATCHED_MS = 60_000
/** A state with nothing finished is still stored this often, so a restart reads little again. */
const SAVE_MS = 60_000
const PIECE_BYTES = 1024 * 1024
const PAGE = 500
const HOUR_MS = 3_600_000
const LEADS_KEPT_MS = 30 * 24 * HOUR_MS
const CHATS_KEPT_MS = 90 * 24 * HOUR_MS

type Stores = { leads: LeadStore; threads: ThreadStore; stories: StoryStore }
export type StoriesUow = UnitOfWork<Stores>

export interface SessionEventsDeps {
  uow: StoriesUow
  live: LiveFiles
  clock: Clock
}

/** How far a session's file is read. */
interface Reading {
  cursor: StoryCursor | null
  readAt: number
  savedAt: number
  /** the position that is stored */
  savedTo: number
}

export interface SessionEvents {
  /** the story of a lead (`lead-<n>-<attempt>`) or a chat (`thread-<n>`); null for a session the factory never had */
  story(session: string, after: number | null): Promise<Result<SessionStory | null, PortError>>
  /** reads the files nobody looked at for a minute and, once an hour, removes what is past its time */
  pass(draining?: () => boolean): Promise<void>
  /**
   * The session is over: the rest of its file is stored and `remove` takes the file, with no read between the two. A read
   * there would keep a position for a file that goes, and Linux gives the next file of that name the same inode: its start
   * would never be told.
   */
  finish(session: string, remove: () => Promise<Result<void, PortError>>): Promise<Result<void, PortError>>
  /** those of the sessions that are a chat's with no agent now */
  endedChats(sessions: readonly string[]): Promise<Result<string[], PortError>>
}

export function sessionEvents(deps: SessionEventsDeps): SessionEvents {
  const readings = new Map<string, Reading>()
  /** one reader a session at a time: a look, the tick and the end of a session meet */
  const tails = new Map<string, Promise<unknown>>()
  let prunedAt = 0
  const nowMs = () => deps.clock.now().getTime()

  function alone<T>(session: string, run: () => Promise<T>): Promise<T> {
    const next = (tails.get(session) ?? Promise.resolve()).then(run)
    const tail = next.catch(() => undefined)
    tails.set(session, tail)
    void tail.then(() => {
      if (tails.get(session) === tail) tails.delete(session)
    })
    return next
  }

  /** Whether this database has the lead or the chat: a file may be another server's. */
  const known = async (session: string, { leads, threads }: Stores): Promise<boolean> => {
    const lead = parseLeadKey(session)
    if (lead) return (await leads.attempt(lead.issue, lead.attempt)) !== null
    const thread = threadOfSession(session)
    return thread !== null && (await threads.thread(thread)) !== null
  }

  async function reading(session: string): Promise<Result<Reading | null, PortError>> {
    const held = readings.get(session)
    if (held) return ok(held)
    return deps.uow.run(async (stores) => {
      if (!(await known(session, stores))) return ok(null)
      const cursor = await stores.stories.cursor(session)
      return ok({ cursor, readAt: 0, savedAt: nowMs(), savedTo: cursor?.readTo ?? 0 })
    })
  }

  /**
   * Stores what a fold finished, and the position with it. While a sentence is in parts the position waits: its raw text is
   * never stored, and the parts are read again after a restart.
   */
  async function store(session: string, at: Reading, cursor: StoryCursor, entries: Folded['entries']) {
    const { savedAt, savedTo } = at
    const due = entries.length > 0 || (cursor.readTo !== savedTo && nowMs() - savedAt >= SAVE_MS)
    if (!due) return ok({ added: 0, savedAt, savedTo })
    const saves = cursor.state.message === null
    const added = await deps.uow.run(async ({ stories }) => {
      const issue = parseLeadKey(session)?.issue ?? null
      const count = entries.length > 0 ? await stories.add({ name: session, issue }, entries) : 0
      if (saves) await stories.saveCursor(session, cursor)
      return ok(count)
    })
    if (!added.ok) return added
    return ok({ added: added.value, ...(saves ? { savedAt: nowMs(), savedTo: cursor.readTo } : { savedAt, savedTo }) })
  }

  /** Reads a session's file to its end. What fails is read again from the stored position: every entry has its own key. */
  async function read(session: string): Promise<Result<{ events: number; rows: number }, PortError>> {
    const loaded = await reading(session)
    if (!loaded.ok) return loaded
    const done = { events: 0, rows: 0 }
    if (!loaded.value) return ok(done)
    let at = loaded.value
    for (;;) {
      const piece = await deps.live.piece(session, at.cursor, PIECE_BYTES)
      if (!piece.ok) return forget(session, piece)
      if (!piece.value) {
        readings.delete(session)
        return ok(done)
      }
      const { file, from, to, text, writtenAt, more } = piece.value
      const same = at.cursor?.file === file && at.cursor.readTo === from
      const before = same && at.cursor ? at.cursor.state : emptyStory()
      // the time of the last write says nothing of a line that is not among the last
      const { events } = storyEvents(text, more ? null : writtenAt)
      const told = foldStory(before, events, writtenAt)
      const quiet = more ? { state: told.state, entries: [] } : quietStory(told.state, deps.clock.now())
      const cursor = { file, readTo: to, state: quiet.state }
      const stored = await store(session, at, cursor, [...told.entries, ...quiet.entries])
      if (!stored.ok) return forget(session, stored)
      done.events += events.length
      const { added, ...saved } = stored.value
      done.rows += added
      at = { cursor, readAt: nowMs(), ...saved }
      readings.set(session, at)
      if (!more) return ok(done)
    }
  }

  function forget<E>(session: string, failure: E): E {
    readings.delete(session)
    return failure
  }

  const readWhenDue = (session: string, everyMs: number) =>
    alone(session, async () => {
      const last = readings.get(session)
      return last && nowMs() - last.readAt < everyMs ? ok({ events: 0, rows: 0 }) : read(session)
    })

  async function prune(): Promise<void> {
    const now = nowMs()
    if (now - prunedAt < HOUR_MS) return
    prunedAt = now
    const pruned = await deps.uow.run(async ({ stories }) =>
      ok(await stories.prune({ leads: new Date(now - LEADS_KEPT_MS), chats: new Date(now - CHATS_KEPT_MS) })),
    )
    if (!pruned.ok) reportLine('error', `stories not pruned: ${pruned.error.detail}`, 'stories.prune_failed')
  }

  return {
    async story(session, after) {
      const found = await deps.uow.run(async (stores) => ok(await known(session, stores)))
      if (!found.ok) return found
      if (!found.value) return ok(null)
      const fresh = await readWhenDue(session, WATCHED_MS)
      if (!fresh.ok) return fresh
      const state = readings.get(session)?.cursor?.state ?? null
      return deps.uow.run(async ({ stories }) => {
        const page = await stories.entries(session, { after, limit: PAGE })
        const said = await stories.lastSentence(session)
        const step = state && presentStep(state, deps.clock.now())
        // once the file is gone, the newest entry is the last that was heard
        const last = (await stories.entries(session, { after: null, limit: 1 })).entries[0]
        const heardAt = state?.heardAt ?? last?.to.getTime() ?? null
        return ok({
          session,
          entries: page.entries.map(viewOf),
          more: page.more,
          present: step
            ? { work: step.work, since: step.since.toISOString(), count: step.count, name: step.name }
            : null,
          lastSentence: said ? { text: said.text ?? '', at: said.from.toISOString() } : null,
          helpers: (state?.helpers ?? []).map(({ from, ...helper }) => ({
            ...helper,
            since: new Date(from).toISOString(),
          })),
          heardAt: heardAt === null ? null : new Date(heardAt).toISOString(),
        })
      })
    },

    async pass(draining = () => false) {
      const sessions = await deps.live.sessions()
      if (!sessions.ok) {
        reportLine('error', `live files not listed: ${sessions.error.detail}`, 'stories.list_failed')
        return
      }
      const total = { events: 0, rows: 0 }
      for (const session of sessions.value) {
        if (draining()) return
        if (!parseLeadKey(session) && threadOfSession(session) === null) continue
        try {
          const done = await readWhenDue(session, UNWATCHED_MS)
          if (done.ok) {
            total.events += done.value.events
            total.rows += done.value.rows
          } else reportLine('error', `story of ${session} not read: ${done.error.detail}`, 'stories.read_failed')
        } catch (error) {
          // one session's row the database refuses holds up no other's
          reportLine('error', `story of ${session} failed`, 'stories.read_failed', errorAttrs(error))
        }
      }
      if (total.events > 0) passAttrs({ 'story.events': total.events, 'story.rows': total.rows })
      await prune()
    },

    finish: (session, remove) =>
      alone(session, async () => {
        const rest = await read(session)
        if (!rest.ok) return rest
        const state = readings.get(session)?.cursor?.state
        const { entries } = finishStory(state ?? emptyStory())
        const stored = await deps.uow.run(async ({ stories }) => {
          await stories.add({ name: session, issue: parseLeadKey(session)?.issue ?? null }, entries)
          await stories.dropCursor(session)
          return ok(undefined)
        })
        readings.delete(session)
        return stored.ok ? remove() : stored
      }),

    async endedChats(sessions) {
      const chats = sessions.flatMap((session) => {
        const thread = threadOfSession(session)
        return thread === null ? [] : [{ session, thread }]
      })
      if (chats.length === 0) return ok([])
      return deps.uow.run(async ({ threads }) => {
        const ended: string[] = []
        for (const { session, thread } of chats)
          if ((await threads.thread(thread)) && !(await threads.session(thread))) ended.push(session)
        return ok(ended)
      })
    },
  }
}

const viewOf = (e: StoredEntry): SessionStory['entries'][number] => ({
  n: e.n,
  kind: e.kind,
  from: e.from.toISOString(),
  to: e.to.toISOString(),
  text: e.text,
  work: e.work,
  count: e.count,
  names: e.names,
  namesCut: e.namesCut,
  parent: e.parent,
})
