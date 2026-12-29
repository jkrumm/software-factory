import type { AtWorkAgent, ThreadView } from '@software-factory/contract'

// What the Work side of a chat says: its changes by where they stand, what runs them, the choices taken for him and the
// day they make; pure, so every group and word has a test.

export type ChatWork = ThreadView['work'][number]

export interface WorkRow {
  one: ChatWork
  /** the agent at work on it, where one is read */
  agent: AtWorkAgent | null
  stuck: boolean
}

export interface WorkGroups {
  atWork: WorkRow[]
  canStart: WorkRow[]
  cannotStart: WorkRow[]
  done: WorkRow[]
}

/**
 * At work: an agent has it, or it asks him; a stuck one first. Can start: only a free agent of the host is missing.
 * Cannot start yet: every other wait. A plan step no chat filed yet cannot start either.
 */
export function workGroups(work: readonly ChatWork[], agents: readonly AtWorkAgent[]): WorkGroups {
  const byIssue = new Map(agents.map((agent) => [agent.issue, agent]))
  const rows = work.map((one): WorkRow => {
    const agent = one.ref.issue === null ? null : (byIssue.get(one.ref.issue) ?? null)
    return { one, agent, stuck: agent?.stuck === true || one.stalled === true }
  })
  const of = (test: (row: WorkRow) => boolean) => rows.filter(test)
  const running = (row: WorkRow) => row.one.group === 'atWork' || row.one.group === 'asks' || row.one.stalled === true
  const free = (row: WorkRow) => row.one.group === 'waits' && !running(row) && row.one.waitCause?.kind === 'room'
  return {
    atWork: of(running).toSorted((a, b) => Number(b.stuck) - Number(a.stuck)),
    canStart: of(free),
    cannotStart: of((row) => row.one.group === 'waits' && !running(row) && !free(row)),
    done: of((row) => row.one.group === 'done'),
  }
}

/** Why a change waits: the changes it waits for by name, else the factory's own sentence. */
export function causeWords({ cause, waitCause }: ChatWork): string | null {
  const [first, ...more] = waitCause?.kind === 'change' ? waitCause.on : []
  if (first === undefined) return cause
  return `Waits for ${first.short}${more.length > 0 ? ` and ${more.length} more` : ''}`
}

/** "The agents run on Sonnet, medium"; "will run on" while none has begun; null: no open change says one. */
export function agentsRun(work: readonly ChatWork[]): string | null {
  const open = work.filter((one) => one.group !== 'done' && one.seat !== null)
  const names = [...new Set(open.map((one) => one.seat?.name ?? ''))]
  if (names.length === 0) return null
  const begun = open.some((one) => one.begunAt !== null)
  return `The agents ${begun ? 'run' : 'will run'} on ${names.slice(0, 2).join(' and ')}${names.length > 2 ? ' and others' : ''}`
}

export interface DecidedRow {
  key: string
  issue: string
  /** the change it was decided on */
  change: string
  choice: string
  /** how to take it back, as its lead said it; null: the line names none */
  revert: string | null
  live: boolean
}

export const decidedOf = (work: readonly ChatWork[]): DecidedRow[] =>
  work.flatMap((one) =>
    (one.decided ?? []).map((line, at) => ({
      key: `${one.ref.issue}:${at}`,
      issue: one.ref.issue ?? '',
      change: one.ref.short,
      choice: line.choice ?? line.text,
      revert: line.revert,
      live: one.station === 'shipped',
    })),
  )

/** The first words of a change to a choice, written into the box for him to finish. */
export const differently = (row: Pick<DecidedRow, 'choice' | 'issue'>): string =>
  `Do it differently (${row.issue}: ${row.choice}): `

export interface DaySpan {
  row: string
  from: number
  /** null: a point, his message */
  to: number | null
  kind: 'wait' | 'done' | 'work' | 'stuck' | 'said'
  words: string
}

/** The row of his own messages. */
export const SAID_ROW = 'Your words'
/** More changes than this are not drawn: the newest ones stand. */
const DAY_ROWS = 30
const DAY_MS = 24 * 3_600_000

/**
 * The last 24 hours of the chat: one row a change, the wait from its order to its start, then its work until it was
 * live (or until now), and his messages on a row of their own. Empty: nothing of the day is timed.
 */
export function dayOf(groups: WorkGroups, said: readonly { at: string; text: string }[], now: number): DaySpan[] {
  const from = now - DAY_MS
  const rows = [...groups.done, ...groups.atWork, ...groups.cannotStart, ...groups.canStart]
    .flatMap(({ one, stuck }) => {
      const ordered = one.orderedAt === null ? null : Date.parse(one.orderedAt)
      const begun = one.begunAt === null ? null : Date.parse(one.begunAt)
      const ended = one.group === 'done' ? Date.parse(one.liveAt ?? one.since ?? '') : null
      const end = ended !== null && Number.isFinite(ended) ? ended : one.group === 'done' ? null : now
      if (ordered === null || end === null || end < from) return []
      return [
        {
          name: one.ref.short,
          ordered,
          begun,
          end,
          kind: one.group === 'done' ? 'done' : stuck ? 'stuck' : 'work',
        } as const,
      ]
    })
    .toSorted((a, b) => a.ordered - b.ordered)
    .slice(-DAY_ROWS)
  if (rows.length === 0) return []
  const spans = rows.flatMap((row, at): DaySpan[] => {
    const id = String(at + 1)
    const start = row.begun ?? (row.kind === 'done' ? row.ordered : null)
    const waitTo = Math.min(start ?? row.end, row.end)
    const wait: DaySpan[] =
      waitTo > Math.max(row.ordered, from)
        ? [{ row: id, from: Math.max(row.ordered, from), to: waitTo, kind: 'wait', words: row.name }]
        : []
    if (start === null || row.end <= Math.max(start, from)) return wait
    return [...wait, { row: id, from: Math.max(start, from), to: row.end, kind: row.kind, words: row.name }]
  })
  return [
    ...said.flatMap((one): DaySpan[] => {
      const at = Date.parse(one.at)
      return at >= from && at <= now ? [{ row: SAID_ROW, from: at, to: null, kind: 'said', words: one.text }] : []
    }),
    ...spans,
  ]
}
