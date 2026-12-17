/**
 * The Factory board the owner's phone shows as a pin (`app/loops/pin.ts`): four stats, the running Issues and a callout
 * only when something is red. Finished text in the factory's own words, no model. The input is the part of `read overview`
 * the board uses, so a fixed read is a whole test.
 */

/** The state a lead works an Issue in now: the Issues `WorkCounts.running` counts. */
const RUNNING_STATE = 'working'
/** At most this many running Issues in the list. */
const RUNNING_LIMIT = 8

export interface BoardInput {
  counts: { work: { notStarted: number; inWork: number; running: number }; yours: number }
  issues: readonly { state: string; title: string; repoName: string; insights: { startedAt: string } }[]
  health: readonly { short: string }[]
  uptime: { down: number } | null
}

export type PinTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

export interface Board {
  /** one line under the pin's title, at most 120 characters */
  summary: string
  tone: PinTone
  /** a show spec of one board */
  content: { type: 'board'; blocks: unknown[] }
}

const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

/** A zoned instant with seconds, as the show spec reads it: the milliseconds go. */
const instant = (iso: string): string => iso.replace(/\.\d+Z$/, 'Z')

/** What is red: the health lines and the monitors that are down, in plain words. */
function redWords(read: BoardInput): string[] {
  const words = read.health.map((line) => line.short)
  if (read.uptime !== null && read.uptime.down > 0) words.push(`${read.uptime.down} Monitor down`)
  return words
}

export function overviewBoard(read: BoardInput, doneToday: number): Board {
  const { notStarted, inWork, running } = read.counts.work
  const yours = read.counts.yours
  // waiting: every open Issue that no lead works on now (not-started ones included); checking ones are their own count
  const waiting = notStarted + inWork - running
  const reds = redWords(read)
  const working = read.issues.filter((issue) => issue.state === RUNNING_STATE).slice(0, RUNNING_LIMIT)
  const list =
    working.length > 0
      ? working.map((issue) => ({
          text: cut(issue.title, 500),
          detail: cut(issue.repoName, 1000),
          time: instant(issue.insights.startedAt),
          tone: 'info',
        }))
      : [{ text: 'Nichts läuft gerade', tone: 'neutral' }]
  const blocks: unknown[] = [
    {
      type: 'stat',
      items: [
        { label: 'in Arbeit', value: running, tone: running > 0 ? 'info' : 'neutral' },
        { label: 'wartet', value: waiting, tone: 'neutral' },
        { label: 'heute fertig', value: doneToday, tone: doneToday > 0 ? 'success' : 'neutral' },
        { label: 'braucht dich', value: yours, tone: yours > 0 ? 'warning' : 'neutral' },
      ],
    },
    { type: 'list', title: 'Läuft', items: list },
  ]
  if (reds.length > 0) blocks.push({ type: 'callout', tone: 'danger', title: 'Rot', body: cut(reds.join(' · '), 2000) })

  const runningWords = running === 1 ? '1 läuft' : `${running} laufen`
  const ownWords = yours > 0 ? `${yours} wartet auf dich` : 'nichts wartet auf dich'
  let tone: PinTone = 'neutral'
  if (yours > 0) tone = 'warning'
  if (reds.length > 0) tone = 'danger'
  return { summary: `${runningWords}, ${ownWords}`, tone, content: { type: 'board', blocks } }
}
