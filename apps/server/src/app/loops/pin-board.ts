import {
  type NeedItem,
  type PlanRoadmapEntry,
  type PlanRoadmapModel,
  type ReadHealthLine,
  type ReadUptime,
  YOURS_KINDS,
} from '@software-factory/contract'

/**
 * The Factory board the owner's phone shows as a pin (`app/loops/pin.ts`): what waits on him first, three figures (done in 24 h,
 * running now, how long the queued work lasts), the last three finished, the programmes and a red callout only for a problem he can act on. Finished
 * text in the factory's own words, no model. The input is the part of the reads the board uses, so a fixed read is a whole test.
 */

/** At most this many programmes in the card; the rest are one line. */
const PROGRAMME_LIMIT = 5

export type ProgrammeInput = Pick<
  PlanRoadmapEntry,
  'plan' | 'name' | 'phase' | 'built' | 'buildTotal' | 'rows' | 'closed'
> & {
  now: Pick<PlanRoadmapEntry['now'], 'state' | 'holder' | 'until'>
}

/** A programme the roadmap folds because every open row of it is a dated read. */
export type FoldedProgrammeInput = PlanRoadmapModel['folded']['items'][number]

/** One Issue that closed shipped: the redacted ones (a work repo's) carry no words the board may show. */
export interface FinishedInput {
  title: string
  at: Date
  redacted: boolean
}

/** At most this many titles under "Zuletzt fertig", from the last day. */
const FINISHED_LIMIT = 3
const FINISHED_WINDOW_MS = 24 * 3_600_000

export interface BoardInput {
  now: Date
  /** `read overview` as the read token sees it: a work repo's health lines carry `visible` and no words of their own */
  overview: {
    counts: { work: { running: number }; yours: number }
    health: readonly Pick<ReadHealthLine, 'short' | 'repo' | 'visible'>[]
    uptime: Pick<ReadUptime, 'down' | 'downNames'> | null
  }
  /** `read needs`, redacted */
  needs: { items: readonly Pick<NeedItem, 'kind' | 'title' | 'repo' | 'redacted'>[] }
  /** `read runway` */
  runway: { shipped24h: number; all: { days: { low: number; high: number | null } | null } }
  /** `read plan-roadmap`: a work repo is on it for no caller */
  roadmap: { entries: readonly ProgrammeInput[]; folded: { items: readonly FoldedProgrammeInput[] } }
  /** the Issues that closed shipped, as the owner's read of what is done sees them; the board takes the last three of the last 24 h */
  finished: readonly FinishedInput[]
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

const MONTHS = ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.']
/** "28. Dez.": the day on the server's clock, which is the owner's. */
const dayWord = (at: Date): string => `${at.getDate()}. ${MONTHS[at.getMonth()]}`

/** How long the queued work lasts, in plain words: the slower of the two paces, in hours under a day, else in days. */
const slowest = (days: { low: number; high: number | null }): number => days.high ?? days.low

export function lastsWords(days: { low: number; high: number | null } | null): string {
  if (days === null || slowest(days) <= 0) return '0 Std.'
  const hours = Math.round(slowest(days) * 24)
  if (hours < 1) return 'unter 1 Std.'
  if (hours < 24) return `${hours} Std.`
  const whole = Math.round(slowest(days))
  return whole === 1 ? '1 Tag' : `${whole} Tage`
}

/** What is broken and where: his own repos' health lines and the monitors that are down. A work repo's line is never text here. */
function problemsOf(read: BoardInput['overview']): string[] {
  const own = read.health
    .filter((line) => !line.visible)
    .map((line) => (line.repo ? `${line.repo}: ${line.short}` : line.short))
  const { uptime } = read
  if (uptime === null || uptime.down === 0) return own
  return [
    ...own,
    uptime.downNames.length > 0 ? `Monitor down: ${uptime.downNames.join(', ')}` : `${uptime.down} Monitor down`,
  ]
}

const isYours = (kind: string): boolean => (YOURS_KINDS as readonly string[]).includes(kind)

const projectOf = (plan: string): string => plan.split('/')[0] ?? plan

/** The day a programme last closed a row, '' for none: the order of the rest. */
const lastProgress = (entry: ProgrammeInput): string => entry.closed.findLast((day) => day.rows > 0)?.day ?? ''

/** What a plan waits for, by its holder; a wait on him is said only where `read needs` has an item of his. */
function waitingLine({ holder, until }: ProgrammeInput['now'], confirmed: boolean): string {
  switch (holder) {
    case 'you':
      return confirmed ? 'wartet auf dich' : 'wartet auf Vorarbeit'
    case 'stopped':
      return 'angehalten'
    case 'plan':
      return 'wartet auf ein anderes Programm'
    case 'release':
      return 'wartet auf ein Release'
    case 'pull_request':
      return 'wartet auf einen Pull Request'
    case 'date':
      return until ? `weiter am ${dayWord(new Date(until))}` : 'wartet auf einen Termin'
    case null:
      return 'wartet'
  }
}

function lineOf(entry: ProgrammeInput, confirmed: boolean): string {
  const { state, until } = entry.now
  if (state === 'proving')
    return until ? `fertig gebaut, Auswertung am ${dayWord(new Date(until))}` : 'fertig gebaut, wird gemessen'
  if (state !== 'building') return waitingLine(entry.now, confirmed)
  const { inWork, waiting: queued } = entry.rows
  if (inWork === 0) return 'startet als Nächstes'
  const running = inWork === 1 ? '1 läuft' : `${inWork} laufen`
  if (queued === 0) return running
  return `${running}, ${queued === 1 ? '1 folgt' : `${queued} folgen`}`
}

/** A folded programme (only dated reads open) as the card draws any programme: built, and measured until its date. */
const foldedAsProgramme = (item: FoldedProgrammeInput): ProgrammeInput => ({
  plan: item.plan,
  name: item.title,
  now: { state: 'proving', holder: null, until: item.next },
  phase: 'proving',
  built: item.rows.done,
  buildTotal: item.rows.total,
  rows: {
    done: item.rows.done,
    inWork: 0,
    waiting: item.rows.total - item.rows.done,
    held: 0,
    total: item.rows.total,
  },
  closed: [],
})

/**
 * The programmes the card shows: the ones that wait on him first, then those being built, then the rest (proving or
 * waiting) by their last progress; later, over and drained ones are left out. A programme says it waits on him only where the same
 * project has an item of his in `read needs`.
 */
function programmesOf(read: BoardInput): { items: unknown[]; more: number } {
  const owned = new Set(
    read.needs.items.filter((item) => item.repo !== null && isYours(item.kind)).map((item) => item.repo),
  )
  const live = [...read.roadmap.entries, ...read.roadmap.folded.items.map(foldedAsProgramme)]
    // `phase` alone says a drain, which is no plan state
    .filter((entry) => entry.phase !== 'paused' && entry.now.state !== 'later' && entry.now.state !== 'over')
    .map((entry, index) => ({
      entry,
      index,
      confirmed: entry.now.state === 'waiting' && entry.now.holder === 'you' && owned.has(projectOf(entry.plan)),
    }))
  const rank = (one: (typeof live)[number]): number => {
    if (one.confirmed) return 0
    return one.entry.now.state === 'building' ? 1 : 2
  }
  live.sort(
    (a, b) =>
      rank(a) - rank(b) || lastProgress(b.entry).localeCompare(lastProgress(a.entry), 'en') || a.index - b.index,
  )
  const items = live.slice(0, PROGRAMME_LIMIT).map(({ entry, confirmed }) => ({
    label: cut(entry.name, 80),
    value: `${entry.built}/${entry.buildTotal}`,
    meter: entry.buildTotal > 0 ? Math.min(1, entry.built / entry.buildTotal) : 0,
    hint: lineOf(entry, confirmed),
    tone: confirmed ? 'warning' : entry.now.state === 'building' ? 'info' : 'neutral',
  }))
  return { items, more: live.length - items.length }
}

/** The titles of the last Issues that closed shipped in the last 24 h, newest first; a work repo's is never one. */
function finishedOf(read: BoardInput): string[] {
  const now = read.now.getTime()
  return read.finished
    .filter((one) => !one.redacted && one.at.getTime() <= now && one.at.getTime() >= now - FINISHED_WINDOW_MS)
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, FINISHED_LIMIT)
    .map((one) => cut(one.title, 100))
}

export function factoryBoard(read: BoardInput): Board {
  const running = read.overview.counts.work.running
  const { yours } = read.overview.counts
  const problems = problemsOf(read.overview)
  const { shipped24h } = read.runway
  const lasts = read.runway.all.days

  const blocks: unknown[] = []
  // what waits on him comes first; a work repo's item is a count only, never its words
  const first = read.needs.items.find((item) => !item.redacted && isYours(item.kind))
  if (yours > 0 && first) {
    const rest = yours > 1 ? ` · +${yours - 1} weitere` : ''
    blocks.push({
      type: 'callout',
      tone: 'warning',
      title: 'Wartet auf dich',
      body: cut(`${first.title}${rest}`, 2000),
    })
  }
  blocks.push({
    type: 'stat',
    items: [
      { label: 'fertig in 24 h', value: shipped24h, tone: shipped24h > 0 ? 'success' : 'neutral' },
      { label: 'laufen gerade', value: running, tone: running > 0 ? 'info' : 'neutral' },
      {
        label: 'Arbeit reicht noch',
        value: lastsWords(lasts),
        tone: lasts === null || slowest(lasts) <= 0 ? 'warning' : 'neutral',
      },
    ],
  })
  const finished = finishedOf(read)
  if (finished.length > 0)
    blocks.push({
      type: 'list',
      title: 'Zuletzt fertig',
      items: finished.map((text) => ({ text, tone: 'success' })),
    })
  const programmes = programmesOf(read)
  if (programmes.items.length > 0) {
    blocks.push({ type: 'stat', title: 'Programme', items: programmes.items })
    if (programmes.more > 0)
      blocks.push({
        type: 'list',
        items: [
          {
            text: programmes.more === 1 ? '1 weiteres Programm' : `${programmes.more} weitere Programme`,
            tone: 'neutral',
          },
        ],
      })
  }
  if (problems.length > 0)
    blocks.push({ type: 'callout', tone: 'danger', title: 'Kaputt', body: cut(problems.join(' · '), 2000) })

  const runningWords = running === 1 ? '1 läuft' : `${running} laufen`
  const ownWords = yours > 0 ? `${yours} wartet auf dich` : 'nichts wartet auf dich'
  let tone: PinTone = 'neutral'
  if (yours > 0) tone = 'warning'
  if (problems.length > 0) tone = 'danger'
  return { summary: `${runningWords}, ${ownWords}`, tone, content: { type: 'board', blocks } }
}
