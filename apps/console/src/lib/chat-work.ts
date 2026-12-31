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
  asks: WorkRow[]
  atWork: WorkRow[]
  canStart: WorkRow[]
  cannotStart: WorkRow[]
  done: WorkRow[]
}

/**
 * Asks you: it waits for him. At work: an agent has it; a stuck one first. Can start: only a free agent of the host is
 * missing.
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
  const asks = (row: WorkRow) => row.one.group === 'asks'
  return {
    asks: of(asks),
    atWork: of((row) => running(row) && !asks(row)).toSorted((a, b) => Number(b.stuck) - Number(a.stuck)),
    canStart: of(free),
    cannotStart: of((row) => row.one.group === 'waits' && !running(row) && !free(row)),
    done: of((row) => row.one.group === 'done'),
  }
}

/** Why it cannot start, said only where it names a change or a date: the queue's own sentences say nothing per row. */
export function reasonWords({ waitCause }: ChatWork, date: (at: Date) => string): string | null {
  const [first, ...more] = waitCause?.kind === 'change' ? waitCause.on : []
  if (first !== undefined) return `after ${first.short}${more.length > 0 ? ` and ${more.length} more` : ''}`
  return waitCause?.until ? `until ${date(new Date(waitCause.until))}` : null
}

/** "Later: 64 planned, 6 wait for a change": planned are plan steps with no Issue yet; "Later" alone with neither. */
export function laterWords(rows: readonly WorkRow[]): string {
  const planned = rows.filter((row) => row.one.ref.issue === null).length
  const onChange = rows.filter((row) => row.one.ref.issue !== null && row.one.waitCause?.kind === 'change').length
  const said = [
    ...(planned > 0 ? [`${planned} planned`] : []),
    ...(onChange > 0 ? [`${onChange} ${onChange === 1 ? 'waits' : 'wait'} for a change`] : []),
  ]
  return said.length === 0 ? 'Later' : `Later: ${said.join(', ')}`
}

/** Under this many changes the rows say it all, so no cells are drawn and nothing is folded away. */
export const CELLS_FROM = 8

export interface Cell {
  key: string
  state: 'shipped' | 'stuck' | 'asks' | 'working' | 'ready' | 'blocked'
  /** the row it stands for; null: a finished change past what the read lists */
  row: WorkRow | null
}

/** One cell a change: done, stuck, asks, at work, can start, later. `done`: how many are done, listed or not. */
export function cellsOf(groups: WorkGroups, done: number): Cell[] {
  const as = (state: Cell['state'], rows: readonly WorkRow[]) =>
    rows.map((row): Cell => ({ key: row.one.ref.issue ?? `${row.one.ref.plan}:${row.one.ref.key}`, state, row }))
  const unlisted = Math.max(0, done - groups.done.length)
  const cells = [
    ...Array.from({ length: unlisted }, (_, at): Cell => ({ key: `done:${at}`, state: 'shipped', row: null })),
    ...as('shipped', groups.done),
    ...as(
      'stuck',
      groups.atWork.filter((row) => row.stuck),
    ),
    ...as('asks', groups.asks),
    ...as(
      'working',
      groups.atWork.filter((row) => !row.stuck),
    ),
    ...as('ready', groups.canStart),
    ...as('blocked', groups.cannotStart),
  ]
  return cells.length < CELLS_FROM ? [] : cells
}

/**
 * Whether the side is the strip of counts: his own opening or closing wins; else it opens while something moves or the
 * address asks for something in it.
 */
export function stripShown(of: { choice: SideChoice; groups: WorkGroups; asked: boolean }): boolean {
  if (of.choice !== '') return of.choice === 'strip'
  const { asks, atWork, canStart } = of.groups
  return !of.asked && asks.length + atWork.length + canStart.length === 0
}

export type SideChoice = '' | 'open' | 'strip'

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
  const rows = [...groups.done, ...groups.asks, ...groups.atWork, ...groups.cannotStart, ...groups.canStart]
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
