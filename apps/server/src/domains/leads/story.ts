import { WORK_KINDS, type WorkKind } from '@software-factory/contract'
import * as z from 'zod'
import { type IssueId } from '../../kernel/ids.ts'
import { scrub } from '../../kernel/scrub.ts'
import { actText, hookOf } from './live.ts'

/**
 * The story of a session: the hook inputs of its live file folded into the agent's sentences, its stretches of work of one
 * kind, its helpers and its compactions. Pure: `app/session-events.ts` reads the file and stores what is finished. Never a
 * tool's answer; every text is scrubbed before it is kept.
 */

export const SENTENCE_MAX = 2_000
export const NAMES_MAX = 40
/** With no call running and nothing heard this long, the work is over: the open stretch ends at its last act. */
const QUIET_MS = 10 * 60_000

const NAME_MAX = 120
/** How much of a text is looked at: the scrubbing patterns are slow on a long unbroken one. */
const TEXT_LOOK = 8_000
const COMMAND_LOOK = 2_000
/** Looking something up between two changes is part of changing; reading for longer is a stretch of its own. */
const ASIDE_MS = 60_000
/** Ids kept to know an event that comes late or twice. */
const IDS_KEPT = 100
const LAUNCHES_KEPT = 20

/** The line a hook command adds behind a tool's event: the host's time in seconds, which no hook input carries. */
export const STAMP_EVENT = 'FactoryAt'

const Stretch = z.object({
  key: z.string(),
  work: z.enum(WORK_KINDS),
  from: z.number(),
  to: z.number(),
  count: z.number(),
  names: z.array(z.string()),
  namesCut: z.boolean(),
})
type Stretch = z.infer<typeof Stretch>

/** What is open in a session's file: kept beside the read position, so a restart goes on in the middle of anything. */
export const StoryState = z.object({
  heardAt: z.number().nullable(),
  /** hook inputs folded since the file began */
  events: z.number(),
  stretch: Stretch.nullable(),
  /** reading since the last change of an open stretch of changing */
  aside: Stretch.nullable(),
  /** the last stretch, once a sentence ended it: the agent is still at it until it does something else */
  last: Stretch.nullable(),
  /** the agent's calls that have begun and not ended; `over`: it spoke since, so a call a hook denied, which never ends, holds nothing up */
  running: z.array(
    z.object({ id: z.string(), work: z.enum(WORK_KINDS), prompt: z.string().nullable(), over: z.boolean() }),
  ),
  /** calls whose end came before their beginning */
  ended: z.array(z.string()),
  message: z
    .object({
      id: z.string(),
      at: z.number(),
      parts: z.array(z.tuple([z.number(), z.string()])),
      last: z.number().nullable(),
    })
    .nullable(),
  /** messages already told */
  told: z.array(z.string()),
  helpers: z.array(z.object({ id: z.string(), from: z.number(), title: z.string(), parent: z.string().nullable() })),
  /** calls that start a helper, until the helper reports: only the call knows its title and who started it */
  launches: z.array(
    z.object({
      call: z.string(),
      type: z.string(),
      title: z.string(),
      parent: z.string().nullable(),
      agent: z.string().nullable(),
    }),
  ),
})
export type StoryState = z.infer<typeof StoryState>

export const emptyStory = (): StoryState => ({
  heardAt: null,
  events: 0,
  stretch: null,
  aside: null,
  last: null,
  running: [],
  ended: [],
  message: null,
  told: [],
  helpers: [],
  launches: [],
})

export interface StoryEntry {
  key: string
  kind: 'sentence' | 'stretch' | 'helper' | 'compaction'
  from: Date
  to: Date
  /** the sentence, or the helper's title */
  text: string | null
  work: WorkKind | null
  count: number
  names: string[]
  namesCut: boolean
  parent: string | null
}
export type StoredEntry = StoryEntry & { n: number }

export interface StoryCursor {
  file: string
  readTo: number
  state: StoryState
}

export interface StoryStore {
  /** stores the entries it does not have yet; how many those were */
  add(session: { name: string; issue: IssueId | null }, entries: readonly StoryEntry[]): Promise<number>
  /** after an entry, the next ones; without, the newest: oldest first either way, and whether there are more in that direction */
  entries(
    session: string,
    page: { after: number | null; limit: number },
  ): Promise<{ entries: StoredEntry[]; more: boolean }>
  lastSentence(session: string): Promise<StoredEntry | null>
  /** null too when what is kept has another shape: the file is then read from its start, which stores nothing twice */
  cursor(session: string): Promise<StoryCursor | null>
  saveCursor(session: string, cursor: StoryCursor): Promise<void>
  dropCursor(session: string): Promise<void>
  /** removes the stories of Issues closed before `leads` and what chats said before `chats` */
  prune(before: { leads: Date; chats: Date }): Promise<number>
}

// --- the events -------------------------------------------------------------------------------------------------

export interface StoryEvent {
  hook: Record<string, unknown>
  /** null: nothing in the file says when */
  at: number | null
}

/**
 * The events of a piece of a live file, each with its time: the stamp's behind it, else the next stamp's (a sentence is
 * followed by the call it announces), else `writtenAt`, the time of the file's last write.
 */
export function storyEvents(text: string, writtenAt: number | null): { events: StoryEvent[]; skipped: number } {
  const events: StoryEvent[] = []
  let untimed = 0
  let skipped = 0
  const time = (at: number | null) => {
    for (const event of events.slice(events.length - untimed)) event.at = at
    untimed = 0
  }
  for (const line of text.split('\n')) {
    if (line === '') continue
    const hook = hookOf(line)
    if (!hook) skipped++
    else if (hook.hook_event_name !== STAMP_EVENT) {
      events.push({ hook, at: null })
      untimed++
    } else if (typeof hook.at === 'number' && untimed > 0) time(hook.at * 1000)
  }
  if (untimed > 0) time(writtenAt)
  return { events, skipped }
}

// --- the kind of work -------------------------------------------------------------------------------------------

const CHANGE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** Wrappers whose inner calls arrive on their own, waits, and helpers, which are entries of their own: no work of the agent's. */
const NO_WORK = new Set(['REPL', 'Poll', 'Agent', 'Task', 'ToolSearch', 'TodoWrite', 'TaskOutput', 'BashOutput'])

const GIT = String.raw`git(?: -C \S+)?`
/** The first kind that a part of a command matches at its start; the order is the weight. */
const COMMANDS: readonly (readonly [WorkKind, RegExp])[] = [
  [
    'landing',
    new RegExp(
      `^(?:factory (?:land|deploy-lock|issue ship)\\b|make\\b.*\\bdeploy\\b|${GIT} push\\b|gh pr (?:create|merge)\\b)`,
    ),
  ],
  ['reviewing', /^agw review\b/],
  [
    'checking',
    /^(?:factory slot run\b|make\b.*\b(?:check|test|verify|lint|e2e|typecheck)|(?:bunx?|npx|npm|pnpm|yarn|node|uvx?)\b.*\s(?:\S*\/)?(?:test|check|lint|typecheck|tsc|vitest|jest|playwright|oxlint|eslint|pytest|ruff)(?=[\s:]|$)|(?:\S*\/)?(?:tsc|vitest|jest|playwright|oxlint|eslint|pytest|ruff)(?=\s|$)|(?:cargo|go|swift) (?:test|check|vet|clippy)\b|xcodebuild\b.*\btest\b)/,
  ],
  [
    'changing',
    new RegExp(
      `^(?:${GIT} (?:add|am|apply|checkout|cherry-pick|commit|merge|mv|rebase|reset|restore|revert|rm|stash|switch)(?![\\w-])|sed\\b.* -i|(?:mv|cp|rm|mkdir|touch|tee|ln|chmod|patch)\\b|bun (?:fmt|install|add|remove)\\b|(?:npm|pnpm|yarn) (?:install|i|ci|add|remove)\\b)`,
    ),
  ],
]

/** The commands of a line, split where the shell would outside quotes; a here-document's text is no command. */
function commandsOf(text: string): string[] {
  const here = text.indexOf('<<')
  const end = here < 0 ? -1 : text.indexOf('\n', here)
  const line = end < 0 ? text : text.slice(0, end)
  const parts: string[] = []
  let part = ''
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i)
    if (c === '\\' && quote !== "'") {
      part += c + line.charAt(++i)
    } else if (quote) {
      part += c
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") {
      quote = c
      part += c
    } else if (
      c === ';' ||
      c === '|' ||
      c === '\n' ||
      (c === '&' && line.charAt(i - 1) !== '>' && line.charAt(i + 1) !== '>')
    ) {
      parts.push(part)
      part = ''
    } else part += c
  }
  parts.push(part)
  return parts
    .map((command) =>
      command
        .trim()
        .replace(
          /^(?:[({!]\s*|(?:then|do|else|if|while|time|nohup|exec|env|command)\s+|[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/,
          '',
        ),
    )
    .filter((command) => command !== '' && !/^cd\b/.test(command))
}

/** What is kept of a text: scrubbed as a whole before it is cut, and storable (no NUL, no half of a surrogate pair). */
function kept(text: string, max: number, look = TEXT_LOOK): string {
  const clean = scrub(text.slice(0, look)).replaceAll('\0', '').trim()
  return (clean.length > max ? `${clean.slice(0, max - 1)}…` : clean).toWellFormed()
}

const firstLine = (text: string): string => text.trim().split('\n', 1)[0] ?? ''

/** The work a call is and what stands behind it; null for one that is none. */
export function workOf(tool: string, input: unknown, cwd: string | null): { work: WorkKind; name: string } | null {
  if (NO_WORK.has(tool)) return null
  const text = actText(input)
  if (tool !== 'Bash') {
    const name = cwd && text.startsWith(`${cwd}/`) ? text.slice(cwd.length + 1) : text
    const work = CHANGE_TOOLS.has(tool) ? 'changing' : tool === 'Skill' && text === 'review' ? 'reviewing' : 'reading'
    return { work, name: kept(name, NAME_MAX, COMMAND_LOOK) || tool }
  }
  const commands = commandsOf(wholeCommand(input).slice(0, COMMAND_LOOK))
  for (const [work, starts] of COMMANDS) {
    const command = commands.find((part) => starts.test(part))
    if (command) return { work, name: firstLine(kept(command, NAME_MAX)) }
  }
  return { work: 'reading', name: firstLine(kept(commands[0] ?? text, NAME_MAX)) || tool }
}

const wholeCommand = (input: unknown): string => textOf(recordOf(input).command) ?? ''

// --- the fold ---------------------------------------------------------------------------------------------------

const textOf = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const entry = (
  kind: StoryEntry['kind'],
  key: string,
  from: number,
  to: number,
  rest: Partial<StoryEntry>,
): StoryEntry => ({
  key,
  kind,
  from: new Date(from),
  to: new Date(Math.max(from, to)),
  text: null,
  work: null,
  count: 0,
  names: [],
  namesCut: false,
  parent: null,
  ...rest,
})

const stretchEntry = (s: Stretch): StoryEntry =>
  entry('stretch', `work:${s.key}`, s.from, s.to, {
    work: s.work,
    count: s.count,
    names: s.names,
    namesCut: s.namesCut,
  })

const helperEntry = (helper: StoryState['helpers'][number], to: number): StoryEntry =>
  entry('helper', `helper:${helper.id}:${helper.from}`, helper.from, to, { text: helper.title, parent: helper.parent })

/** One fold over a copy of the state; `entries` holds what was finished on the way. */
class Fold {
  readonly entries: StoryEntry[] = []
  readonly state: StoryState

  constructor(state: StoryState) {
    this.state = structuredClone(state)
  }

  event({ hook, at: given }: StoryEvent, writtenAt: number): void {
    const s = this.state
    // an event nothing dates is as old as what was heard before it; with nothing before it, as the file
    const at = Math.max(given ?? s.heardAt ?? writtenAt, s.heardAt ?? 0)
    this.quiet(at)
    s.heardAt = at
    s.events++
    const event = hook.hook_event_name
    const agent = textOf(hook.agent_id)
    const prompt = textOf(hook.prompt_id)
    // a call of an earlier prompt never ends here: it was interrupted
    if (!agent && prompt) s.running = s.running.filter((call) => call.prompt === null || call.prompt === prompt)
    if (event === 'MessageDisplay' && !agent) this.said(hook, at)
    else if (event === 'PreToolUse') this.began(hook, at, agent, prompt)
    else if (event === 'PostToolUse' || event === 'PostToolUseFailure') this.did(hook, at, agent)
    else if (event === 'SubagentStart' && agent) this.helped(agent, textOf(hook.agent_type), at)
    else if (event === 'SubagentStop' && agent) this.helperEnded(agent, at)
    else if (event === 'Interrupt' && !agent) this.interrupted()
    else if (event === 'PostCompact' && !agent) {
      this.tell()
      this.endStretch()
      this.entries.push(entry('compaction', `compact:${prompt ?? ''}:${at}`, at, at, {}))
    }
  }

  /** Ends the work once nothing runs and nothing was heard for `QUIET_MS`: by the next event's time or by the clock, alike. */
  quiet(now: number): void {
    const s = this.state
    if (s.heardAt === null || s.running.some((call) => !call.over) || now - s.heardAt < QUIET_MS) return
    this.tell()
    this.endStretch()
    s.last = null
  }

  /** The session is over: whatever is open ends where it was last heard. */
  finish(): void {
    const s = this.state
    this.tell()
    this.endStretch()
    for (const helper of s.helpers) this.entries.push(helperEntry(helper, s.heardAt ?? helper.from))
    Object.assign(s, { ...emptyStory(), heardAt: s.heardAt, events: s.events })
  }

  /** The turn was cut off: what ran never reports, and nothing is at work until it is heard again. */
  private interrupted(): void {
    const s = this.state
    this.tell()
    this.endStretch()
    s.running = []
    s.aside = null
    s.last = null
  }

  private said(hook: Record<string, unknown>, at: number): void {
    const s = this.state
    const id = textOf(hook.message_id)
    if (!id || typeof hook.delta !== 'string' || typeof hook.index !== 'number' || s.told.includes(id)) return
    if (s.message?.id !== id) {
      this.tell()
      this.endStretch()
      for (const call of s.running) call.over = true
      s.message = { id, at, parts: [], last: null }
    }
    const message = s.message
    if (!message) return
    const index = hook.index
    if (!message.parts.some(([i]) => i === index)) message.parts.push([index, hook.delta])
    if (hook.final === true) message.last = index
    if (message.last !== null && message.parts.length > message.last) this.tell()
  }

  /** The open message as a sentence: when all its parts are here, or no more can come. */
  private tell(): void {
    const s = this.state
    if (!s.message) return
    const { id, at, parts } = s.message
    s.message = null
    s.told = [...s.told, id].slice(-IDS_KEPT)
    const whole = parts.toSorted(([a], [b]) => a - b).map(([, part]) => part)
    const text = kept(whole.join(''), SENTENCE_MAX)
    if (text) this.entries.push(entry('sentence', `said:${id}`, at, at, { text }))
  }

  private began(hook: Record<string, unknown>, at: number, agent: string | null, prompt: string | null): void {
    const s = this.state
    const id = textOf(hook.tool_use_id)
    const tool = textOf(hook.tool_name)
    if (!id || !tool) return
    if (s.ended.includes(id)) {
      s.ended = s.ended.filter((other) => other !== id)
      return
    }
    if (tool === 'Agent' || tool === 'Task') this.launch(id, hook, agent)
    if (agent) return
    const work = workOf(tool, hook.tool_input, textOf(hook.cwd))
    if (!work) return
    s.running.push({ id, work: work.work, prompt, over: false })
    this.act(id, work, at, at)
  }

  private did(hook: Record<string, unknown>, at: number, agent: string | null): void {
    const s = this.state
    const id = textOf(hook.tool_use_id)
    const tool = textOf(hook.tool_name)
    if (!id || !tool) return
    if (tool === 'Agent' || tool === 'Task') this.launched(id, hook, agent)
    if (agent) return
    const call = s.running.find((running) => running.id === id)
    if (call) {
      s.running = s.running.filter((running) => running !== call)
      for (const open of [s.stretch, s.aside]) if (open?.work === call.work) open.to = at
      return
    }
    const work = workOf(tool, hook.tool_input, textOf(hook.cwd))
    if (!work) return
    // its beginning is late, or comes from a session that sends none
    s.ended = [...s.ended, id].slice(-IDS_KEPT)
    const took = typeof hook.duration_ms === 'number' ? hook.duration_ms : 0
    this.act(id, work, Math.max(at - took, s.stretch?.from ?? 0), at)
  }

  /** Counts a call in the open stretch of its kind, or begins one. */
  private act(id: string, { work, name }: { work: WorkKind; name: string }, from: number, to: number): void {
    const s = this.state
    const open = s.stretch
    if (open?.work === work) {
      if (s.aside && s.aside.to - s.aside.from >= ASIDE_MS) this.endStretch()
      else {
        s.aside = null
        return count(open, name, to)
      }
    }
    if (open?.work === 'changing' && work === 'reading' && s.stretch) {
      s.aside ??= { key: id, work, from, to, count: 0, names: [], namesCut: false }
      return count(s.aside, name, to)
    }
    this.endStretch()
    s.stretch = { key: id, work, from, to, count: 0, names: [], namesCut: false }
    count(s.stretch, name, to)
  }

  private endStretch(): void {
    const s = this.state
    const { stretch, aside } = s
    if (!stretch) return
    this.entries.push(stretchEntry(stretch))
    const long = aside && aside.to - aside.from >= ASIDE_MS ? aside : null
    if (long) this.entries.push(stretchEntry(long))
    s.last = long ?? stretch
    s.stretch = null
    s.aside = null
  }

  private launch(call: string, hook: Record<string, unknown>, parent: string | null): void {
    const s = this.state
    const input = recordOf(hook.tool_input)
    const type = textOf(input.subagent_type) ?? 'general-purpose'
    const title = kept(textOf(input.description) ?? type, NAME_MAX)
    s.launches = [...s.launches, { call, type, title, parent, agent: null }].slice(-LAUNCHES_KEPT)
  }

  /** The call's answer names the helper it started; one started in the background is answered at once. */
  private launched(call: string, hook: Record<string, unknown>, parent: string | null): void {
    const s = this.state
    if (!s.launches.some((launch) => launch.call === call)) this.launch(call, hook, parent)
    const launch = s.launches.find((other) => other.call === call)
    const id = textOf(recordOf(hook.tool_response).agentId)
    const helper = s.helpers.find((other) => other.id === id)
    if (helper && launch) Object.assign(helper, { title: launch.title, parent: launch.parent })
    // kept only for a background helper that has not reported yet
    if (launch && id && !helper && recordOf(hook.tool_response).isAsync === true) launch.agent = id
    else s.launches = s.launches.filter((other) => other.call !== call)
  }

  private helped(id: string, type: string | null, at: number): void {
    const s = this.state
    if (s.helpers.some((helper) => helper.id === id)) return
    const launch =
      s.launches.find((other) => other.agent === id) ??
      s.launches.find((other) => other.agent === null && other.type === (type ?? 'general-purpose'))
    // the launch stays until its call is answered, which may name another helper than the guess by type
    if (launch) launch.agent = id
    s.helpers.push({ id, from: at, title: launch?.title ?? type ?? 'helper', parent: launch?.parent ?? null })
  }

  /** Claude Code also ends helpers of its own that never began: those are nobody's. */
  private helperEnded(id: string, at: number): void {
    const s = this.state
    const helper = s.helpers.find((other) => other.id === id)
    if (!helper) return
    s.helpers = s.helpers.filter((other) => other !== helper)
    s.launches = s.launches.filter((other) => other.agent !== id)
    this.entries.push(helperEntry(helper, at))
  }
}

function count(stretch: Stretch, name: string, to: number): void {
  stretch.count++
  stretch.to = Math.max(stretch.to, to)
  if (stretch.names.includes(name)) return
  if (stretch.names.length < NAMES_MAX) stretch.names.push(name)
  else stretch.namesCut = true
}

export interface Folded {
  state: StoryState
  /** finished by this fold, in the order they were */
  entries: StoryEntry[]
}

const folded = (state: StoryState, run: (fold: Fold) => void): Folded => {
  const fold = new Fold(state)
  run(fold)
  return { state: fold.state, entries: fold.entries }
}

export const foldStory = (state: StoryState, events: readonly StoryEvent[], writtenAt: number): Folded =>
  folded(state, (fold) => {
    for (const event of events) fold.event(event, writtenAt)
  })

/** What the clock alone ends (`QUIET_MS`). */
export const quietStory = (state: StoryState, now: Date): Folded => folded(state, (fold) => fold.quiet(now.getTime()))

export const finishStory = (state: StoryState): Folded => folded(state, (fold) => fold.finish())

/** What the agent is at now; null when nothing was heard for `QUIET_MS` and nothing runs. */
export function presentStep(
  state: StoryState,
  now: Date,
): { work: WorkKind; since: Date; to: Date; count: number; name: string } | null {
  const { aside, stretch, last } = quietStory(state, now).state
  const long = aside && now.getTime() - aside.from >= ASIDE_MS ? aside : null
  const step = long ?? stretch ?? last
  if (!step) return null
  return {
    work: step.work,
    since: new Date(step.from),
    to: new Date(step.to),
    count: step.count,
    name: step.names.at(-1) ?? '',
  }
}

/** When the agent last showed a sign of work, from its stored state: now while a call of its own runs; null for no state. */
export function storedHeard(raw: unknown, now: Date): Date | null {
  const state = StoryState.safeParse(typeof raw === 'string' ? JSON.parse(raw) : raw)
  if (!state.success) return null
  if (state.data.running.some((call) => !call.over)) return now
  return state.data.heardAt === null ? null : new Date(state.data.heardAt)
}

/** The open step of a session from its stored state; null for none, or a state of another shape. */
export function storedStep(raw: unknown, now: Date): ReturnType<typeof presentStep> {
  const state = StoryState.safeParse(typeof raw === 'string' ? JSON.parse(raw) : raw)
  return state.success ? presentStep(state.data, now) : null
}
