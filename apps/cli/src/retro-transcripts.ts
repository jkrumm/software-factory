import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { type CliInvocation, CliLog, type CliReport, cliReport } from './retro-cli.ts'

// The transcript pass of a weekly retro: a deterministic read (no model call) of lead-session transcripts: Claude Code's, and an OpenCode lead's archived export.
// Transcript text is untrusted data: it is parsed and counted, never evaluated.

export interface TranscriptSession {
  issue: string
  attempt: number
  model: string | null
  account: string | null
  transcriptPath: string
}
export interface CategorySeconds {
  seconds: number
  calls: number
}
export interface IdleKind {
  kind: string
  seconds: number
  count: number
  example: string
}
export interface ErrorKind {
  kind: string
  count: number
  example: string
}
export interface SessionDigestStats {
  issue: string
  attempt: number
  wallSeconds: number
  toolSeconds: number
  thinkSeconds: number
  idleSeconds: number
  toolErrors: number
  makeCheckRuns: number
  userTurns: number
  requests: number
}
export interface TranscriptReport {
  sessions: number
  unreadable: number
  wallSeconds: number
  byCategory: Record<string, CategorySeconds>
  idle: IdleKind[]
  toolErrors: { total: number; perSession: number | null; kinds: ErrorKind[] }
  makeCheckRuns: { total: number; perIssue: number | null }
  perSession: SessionDigestStats[]
  cli: CliReport
}

const EXAMPLE_CHARS = 200
const THINK_CAP_SECONDS = 600

const MAKE_CHECK = /\bmake\s+(-C\s+\S+\s+)?check\b|agw check/

// First match wins; order matters.
const BASH_CATEGORIES: readonly (readonly [string, RegExp])[] = [
  ['make check', MAKE_CHECK],
  [
    'make test/bun test',
    /\bmake\s+(-C\s+\S+\s+)?(test|e2e)\b|\bbun\s+(run\s+)?test\b|pytest|vitest|playwright|xcodebuild|go test|cargo test/,
  ],
  ['make verify', /\bmake\s+(-C\s+\S+\s+)?verify\b/],
  ['make deploy', /\bmake\s+(-C\s+\S+\s+)?deploy\b|deploy-lock/],
  ['merge-guard', /merge-guard/],
  ['gh ci wait', /gh\s+(pr\s+checks|run\s+watch|run\s+view|run\s+list)/],
  ['gh pr', /\bgh\s+pr\b/],
  ['agw review', /agw\s+review/],
  ['agw other', /\bagw\b/],
  ['factory cli', /\bfactory\b|\brd\b/],
  ['sleep/wait', /^\s*sleep\b|;\s*sleep\b|until .*sleep|while .*sleep/],
  ['git', /\bgit\b/],
  ['install/build', /\bbun\s+(install|run build)|npm (ci|install)|make\s+build/],
]

// Tool-error kinds, first match wins; anything unmatched is 'other'.
const ERROR_KINDS: readonly (readonly [string, RegExp])[] = [
  ['blocked sleep', /Blocked: sleep\b/],
  ['hook denied', /hook error|hook denied|denied by (a )?hook|permission (to use|denied)|doesn't want to proceed/i],
  ['file not read yet / not found', /File has not been read yet|No such file or directory|File does not exist|ENOENT/i],
  ['edit string not found', /String to replace not found|old_string|Could not find oldString|found \d+ matches/i],
  ['input validation', /InputValidationError|tool_use_error/],
  ['timeout', /timed out|timeout/i],
  ['command exit non-zero', /^Exit code \d+/],
]
const OTHER_ERROR = 'other'

const bashCategory = (command: string): string =>
  BASH_CATEGORIES.find(([, re]) => re.test(command))?.[0] ?? 'bash other'

const errorKindOf = (text: string): string => ERROR_KINDS.find(([, re]) => re.test(text))?.[0] ?? OTHER_ERROR

const clip = (text: string, max = EXAMPLE_CHARS): string => text.slice(0, max).replaceAll('\n', ' ')

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const idleKind = (text: string): string => {
  const head = text.slice(0, 400)
  if (head.includes('<task-notification')) {
    return head.toLowerCase().includes('agent') ? 'notify:agent' : 'notify:background-bash/monitor'
  }
  if (head.startsWith('<shell ')) return 'notify:background-bash/monitor'
  if (/stop hook/i.test(head)) return 'stop send-back'
  if (head.startsWith('<system-reminder') || head.includes('<local-command')) return 'system'
  if (/^\[?(Note|note|The owner|Orchestrator|Owner)/.test(head)) return 'factory note'
  const prefix = head
    .slice(0, 40)
    .replace(/[0-9]+/g, 'N')
    .replaceAll('\n', ' ')
  return `other:${prefix}`
}

const resultText = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((x) => (isObject(x) ? str(x.text) : '')).join(' ')
}

const stamp = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(5, 19)

interface Analysis {
  stats: SessionDigestStats
  lines: string[]
  header: string
  categories: Map<string, CategorySeconds>
  idleGaps: { kind: string; seconds: number; example: string }[]
  errors: { kind: string; example: string }[]
  cli: CliInvocation[]
}

interface PendingUse {
  start: number
  category: string
  short: string
}

const toolUse = (b: Json): { category: string; short: string } => {
  const input = isObject(b.input) ? b.input : {}
  const name = str(b.name)
  if (name === 'Bash') {
    const command = str(input.command)
    return { category: bashCategory(command), short: command.slice(0, 260).replaceAll('\n', ' ; ') }
  }
  if (name === 'Agent' || name === 'Task') {
    const short = `${str(input.description)} | ${str(input.prompt).slice(0, 200).replaceAll('\n', ' ')}`
    return { category: `subagent:${str(input.subagent_type) || '?'}`, short }
  }
  if (name === 'Skill') return { category: `skill:${str(input.skill)}`, short: str(input.args).slice(0, 100) }
  const short = str(input.file_path) || str(input.pattern) || str(input.query)
  return { category: name, short: short.slice(0, 120) }
}

/** Accumulates one session's numbers; each transcript format feeds it through the same few events. */
class Tally {
  readonly categories = new Map<string, CategorySeconds>()
  readonly idleGaps: Analysis['idleGaps'] = []
  readonly errors: Analysis['errors'] = []
  readonly requests = new Set<string>()
  readonly lines: string[] = []
  readonly cli = new CliLog()
  first: number | null = null
  last = 0
  prev: { kind: 'assistant' | 'user' | 'tool_result'; at: number } | null = null
  think = 0
  idle = 0
  userTurns = 0
  toolErrors = 0
  makeCheckRuns = 0

  touch(at: number): void {
    this.first ??= at
    this.last = at
  }

  /** A user prompt, note or notification; the gap since the assistant's last move is idle time. */
  prompt(at: number, text: string): void {
    this.userTurns++
    this.lines.push(`${stamp(at)} >>> PROMPT/NOTE: ${text.slice(0, 700)}`)
    if (this.prev?.kind !== 'assistant') return
    const seconds = (at - this.prev.at) / 1000
    this.idle += seconds
    this.idleGaps.push({ kind: idleKind(text), seconds, example: clip(text) })
  }

  say(at: number, text: string): void {
    this.lines.push(`${stamp(at)} LEAD: ${text.trim().slice(0, 500)}`)
  }

  /** A finished tool call: its time lands in its category, an error in the error kinds. */
  toolDone(call: {
    start: number
    seconds: number
    category: string
    short: string
    text: string
    error: boolean
  }): void {
    const entry = this.categories.get(call.category) ?? { seconds: 0, calls: 0 }
    entry.seconds += call.seconds
    entry.calls++
    this.categories.set(call.category, entry)
    let tail = ''
    if (call.error) {
      this.toolErrors++
      this.errors.push({ kind: errorKindOf(call.text), example: clip(call.text) })
      tail = ` ERR: ${call.text.slice(0, 300).replaceAll('\n', ' ')}`
    } else if (call.seconds > 60 || /^(make|factory|gh|merge|agw|subagent)/.test(call.category)) {
      tail = ` -> ${call.text.slice(-160).replaceAll('\n', ' ')}`
    }
    this.lines.push(`${stamp(call.start)} [${call.category} ${call.seconds.toFixed(0)}s] ${call.short}${tail}`)
  }

  countMakeCheck(command: string): void {
    if (MAKE_CHECK.test(command)) this.makeCheckRuns++
  }
}

/** Claude Code's own transcript: one JSON record per line, tool results arrive as the next user record. */
function readClaude(raw: string, t: Tally): void {
  const uses = new Map<string, PendingUse>()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (!isObject(record) || record.isSidechain) continue
    const type = record.type
    if (type !== 'user' && type !== 'assistant') continue
    const at = Date.parse(str(record.timestamp))
    if (Number.isNaN(at)) continue
    t.touch(at)
    const message = isObject(record.message) ? record.message : {}
    const content = message.content

    if (type === 'assistant') {
      if (t.prev?.kind === 'tool_result') t.think += Math.min((at - t.prev.at) / 1000, THINK_CAP_SECONDS)
      const requestId = str(record.requestId)
      if (isObject(message.usage) && requestId) t.requests.add(requestId)
      for (const b of Array.isArray(content) ? content : []) {
        if (!isObject(b)) continue
        if (b.type === 'text' && str(b.text).trim()) t.say(at, str(b.text))
        if (b.type === 'tool_use' && str(b.id)) {
          const { category, short } = toolUse(b)
          uses.set(str(b.id), { start: at, category, short })
          if (b.name === 'Bash') t.countMakeCheck(str(isObject(b.input) ? b.input.command : ''))
          // a `repl_` id is the harness's copy of a command a REPL script already holds: the script is counted, not the copy
          if (!str(b.id).startsWith('repl_') && isObject(b.input))
            t.cli.open(str(b.id), b.name === 'REPL' ? str(b.input.code) : b.name === 'Bash' ? str(b.input.command) : '')
        }
      }
      t.prev = { kind: 'assistant', at }
      continue
    }

    if (typeof content === 'string') {
      t.prompt(at, content)
      t.prev = { kind: 'user', at }
      continue
    }
    const blocks = (Array.isArray(content) ? content : []).filter(isObject)
    const isToolResult = blocks.some((b) => b.type === 'tool_result')
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        t.cli.result(str(b.tool_use_id), resultText(b.content))
        const use = uses.get(str(b.tool_use_id))
        if (!use) continue
        uses.delete(str(b.tool_use_id))
        t.toolDone({
          ...use,
          seconds: (at - use.start) / 1000,
          text: resultText(b.content),
          error: Boolean(b.is_error),
        })
      } else if (b.type === 'text' && !isToolResult) {
        t.prompt(at, str(b.text))
      }
    }
    t.prev = { kind: isToolResult ? 'tool_result' : 'user', at }
  }
}

/** An OpenCode tool call (its name and input as OpenCode names them) in the categories of a Claude one. */
const openCodeToolUse = (name: string, input: Json): { category: string; short: string } => {
  if (name === 'shell') return toolUse({ name: 'Bash', input })
  if (name === 'skill') return { category: `skill:${str(input.id)}`, short: '' }
  if (name === 'execute') return { category: 'execute', short: str(input.code).slice(0, 260).replaceAll('\n', ' ; ') }
  const short = str(input.path) || str(input.pattern) || str(input.query)
  return { category: name, short: short.slice(0, 120) }
}

const millis = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * An archived OpenCode lead: rows of `session_message` (id, session_id, type, seq, time_created, data). An assistant
 * row holds the model's text, reasoning and its tool calls with their own times and results; a user row is a prompt,
 * a synthetic row a background-shell notification, an idle row the end of a turn.
 */
function readOpenCode(raw: string, t: Tally): void {
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (!isObject(row) || !isObject(row.data)) continue
    const data = row.data
    const time = isObject(data.time) ? data.time : {}
    const created = millis(time.created) ?? millis(row.time_created)
    if (created === null) continue

    if (row.type === 'user' || row.type === 'synthetic') {
      t.touch(created)
      t.prompt(created, str(data.text))
      t.prev = { kind: 'user', at: created }
      continue
    }
    if (row.type === 'idle') {
      t.touch(created)
      if (t.prev) t.prev = { kind: 'assistant', at: created }
      continue
    }
    if (row.type !== 'assistant') continue

    const completed = millis(time.completed) ?? created
    t.touch(created)
    t.touch(Math.max(completed, created))
    if (str(row.id)) t.requests.add(str(row.id))
    const streamed = millis(time.streamed)
    if (streamed !== null) t.think += Math.min(Math.max(streamed - created, 0) / 1000, THINK_CAP_SECONDS)
    for (const b of Array.isArray(data.content) ? data.content : []) {
      if (!isObject(b)) continue
      if (b.type === 'text' && str(b.text).trim()) t.say(created, str(b.text))
      if (b.type !== 'tool') continue
      const state = isObject(b.state) ? b.state : {}
      const input = isObject(state.input) ? state.input : {}
      const name = str(b.name)
      const { category, short } = openCodeToolUse(name, input)
      if (name === 'shell') t.countMakeCheck(str(input.command))
      const callId = str(b.id)
      if (name === 'shell' || name === 'execute') t.cli.open(callId, str(name === 'shell' ? input.command : input.code))
      const callTime = isObject(b.time) ? b.time : {}
      const start = millis(callTime.ran) ?? millis(callTime.created) ?? created
      const done = millis(callTime.completed)
      if (done === null) continue
      const metadata = isObject(state.metadata) ? state.metadata : {}
      const exit = typeof metadata.exit === 'number' && metadata.exit !== 0 ? metadata.exit : null
      const failed = state.status === 'error'
      const text = failed ? str(isObject(state.error) ? state.error.message : '') : resultText(state.content)
      t.cli.result(callId, exit === null ? text : `Exit code ${exit}\n${text}`)
      t.toolDone({
        start,
        seconds: Math.max(done - start, 0) / 1000,
        category,
        short,
        text: exit === null ? text : `Exit code ${exit}\n${text}`,
        error: failed || exit !== null || metadata.error === true,
      })
    }
    t.prev = { kind: 'assistant', at: Math.max(completed, created) }
  }
}

/** An archived OpenCode export has `session_id` and a `data` object on its first line; Claude's has neither. */
const isOpenCodeExport = (raw: string): boolean => {
  const firstLine = raw.slice(0, raw.indexOf('\n') < 0 ? undefined : raw.indexOf('\n'))
  try {
    const row: unknown = JSON.parse(firstLine)
    return isObject(row) && 'session_id' in row && isObject(row.data)
  } catch {
    return false
  }
}

function analyze(session: TranscriptSession): Analysis | null {
  let raw: string
  try {
    // an archived transcript is zstd-compressed (`.zst`); Claude's own is plain
    raw = session.transcriptPath.endsWith('.zst')
      ? zstdDecompressSync(readFileSync(session.transcriptPath)).toString('utf8')
      : readFileSync(session.transcriptPath, 'utf8')
  } catch {
    return null
  }
  const tally = new Tally()
  if (isOpenCodeExport(raw)) readOpenCode(raw, tally)
  else readClaude(raw, tally)
  const { categories, idleGaps, errors, requests, lines, think, idle, userTurns, toolErrors, makeCheckRuns } = tally
  const { first, last } = tally

  if (first === null) return null

  const wallSeconds = (last - first) / 1000
  const toolSeconds = [...categories.values()].reduce((sum, c) => sum + c.seconds, 0)
  const stats: SessionDigestStats = {
    issue: session.issue,
    attempt: session.attempt,
    wallSeconds,
    toolSeconds,
    thinkSeconds: think,
    idleSeconds: idle,
    toolErrors,
    makeCheckRuns,
    userTurns,
    requests: requests.size,
  }
  const top = [...categories.entries()]
    .sort((a, b) => b[1].seconds - a[1].seconds)
    .slice(0, 12)
    .map(([k, v]) => `${k}=${v.seconds.toFixed(0)}s/${v.calls}x`)
    .join(', ')
  const min = (s: number): string => (s / 60).toFixed(0)
  const header =
    `# ${session.issue} attempt ${session.attempt} model=${session.model} wall=${min(wallSeconds)}min ` +
    `tool=${min(toolSeconds)}min think=${min(think)}min idle=${min(idle)}min errors=${toolErrors} ` +
    `prompts=${userTurns} requests=${requests.size}\n# seconds by category: ${top}`
  return { stats, lines, header, categories, idleGaps, errors, cli: tally.cli.invocations }
}

const digestText = (a: Analysis): string => `${a.header}\n${a.lines.join('\n')}\n`

const emptyStats = (s: TranscriptSession): SessionDigestStats => ({
  issue: s.issue,
  attempt: s.attempt,
  wallSeconds: 0,
  toolSeconds: 0,
  thinkSeconds: 0,
  idleSeconds: 0,
  toolErrors: 0,
  makeCheckRuns: 0,
  userTurns: 0,
  requests: 0,
})

/** The per-session text digest; an unreadable or empty transcript yields zero stats and an empty text. */
export function digestOf(session: TranscriptSession): { stats: SessionDigestStats; text: string } {
  const a = analyze(session)
  return a ? { stats: a.stats, text: digestText(a) } : { stats: emptyStats(session), text: '' }
}

const orNull = (total: number, per: number): number | null => (per === 0 ? null : total / per)

export function transcriptPass(
  sessions: readonly TranscriptSession[],
  options: { digestDir?: string; digestIssues?: readonly string[] } = {},
): TranscriptReport {
  const seen = new Set<string>()
  const byCategory = new Map<string, CategorySeconds>()
  const idle = new Map<string, IdleKind>()
  const kinds = new Map<string, ErrorKind>()
  const perSession: SessionDigestStats[] = []
  const cliSessions: CliInvocation[][] = []
  const makeCheckIssues = new Set<string>()
  let read = 0
  let unreadable = 0
  let wallSeconds = 0
  let toolErrors = 0
  let makeCheckRuns = 0
  let thinkSeconds = 0
  let idleSeconds = 0
  let idleCount = 0
  let thinkCount = 0
  if (options.digestDir) mkdirSync(options.digestDir, { recursive: true })

  for (const session of sessions) {
    if (seen.has(session.transcriptPath)) continue
    seen.add(session.transcriptPath)
    const a = analyze(session)
    if (!a) {
      unreadable++
      continue
    }
    read++
    wallSeconds += a.stats.wallSeconds
    toolErrors += a.stats.toolErrors
    makeCheckRuns += a.stats.makeCheckRuns
    thinkSeconds += a.stats.thinkSeconds
    idleSeconds += a.stats.idleSeconds
    idleCount += a.idleGaps.length
    thinkCount++
    if (a.stats.makeCheckRuns > 0) makeCheckIssues.add(session.issue)
    perSession.push(a.stats)
    cliSessions.push(a.cli)
    for (const [k, v] of a.categories) {
      const entry = byCategory.get(k) ?? { seconds: 0, calls: 0 }
      entry.seconds += v.seconds
      entry.calls += v.calls
      byCategory.set(k, entry)
    }
    for (const g of a.idleGaps) {
      const entry = idle.get(g.kind) ?? { kind: g.kind, seconds: 0, count: 0, example: g.example }
      entry.seconds += g.seconds
      entry.count++
      idle.set(g.kind, entry)
    }
    for (const e of a.errors) {
      const entry = kinds.get(e.kind) ?? { kind: e.kind, count: 0, example: e.example }
      entry.count++
      kinds.set(e.kind, entry)
    }
    if (options.digestDir && (!options.digestIssues || options.digestIssues.includes(session.issue))) {
      appendFileSync(join(options.digestDir, `${session.issue}.txt`), digestText(a))
    }
  }

  const categories = Object.fromEntries(byCategory)
  if (thinkSeconds > 0) categories['~model thinking'] = { seconds: thinkSeconds, calls: thinkCount }
  if (idleSeconds > 0) categories['~idle before prompt'] = { seconds: idleSeconds, calls: idleCount }
  return {
    sessions: read,
    unreadable,
    wallSeconds,
    byCategory: categories,
    idle: [...idle.values()].sort((a, b) => b.seconds - a.seconds),
    toolErrors: {
      total: toolErrors,
      perSession: orNull(toolErrors, read),
      kinds: [...kinds.values()].sort((a, b) => b.count - a.count),
    },
    makeCheckRuns: {
      total: makeCheckRuns,
      perIssue: orNull(makeCheckRuns, new Set(perSession.map((s) => s.issue)).size),
    },
    perSession,
    cli: cliReport(cliSessions),
  }
}
