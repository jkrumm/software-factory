import { EXIT } from './exit.ts'

// The CLI half of a weekly retro's transcript pass: every `factory <noun> <verb>` a lead ran, counted from its tool calls.
// A refusal is a usage error raised in the CLI that never reaches the server, so only the transcript sees it. No model
// is called, and transcript text is untrusted data: it is scanned and counted, never evaluated.

export interface CliRefusal {
  kind: string
  flag: string | null
  message: string
}
export interface CliNotice {
  kind: string
  message: string
}
/** One `factory` command line a lead ran, with what came back for it. */
export interface CliInvocation {
  verb: string
  line: string
  help: boolean
  /** bytes of the result the lead read; a call holding several commands splits its result evenly; null while unanswered */
  bytes: number | null
  refusals: CliRefusal[]
  notices: CliNotice[]
}

export interface CliVerbRow {
  verb: string
  calls: number
  helpReads: number
  refusals: number
  refusalKinds: Record<string, number>
  refusalFlags: Record<string, number>
  notices: Record<string, number>
  retries: number
  medianBytes: number | null
}
export interface CliClass {
  class: string
  count: number
  excerpt: string
}
export interface Spread {
  median: number | null
  p90: number | null
}
export interface CliFigures {
  refusalsPer1000: number | null
  helpReadShare: number | null
  helpReadsPerSession: Spread
  kbReadPerSession: Spread
}
export interface CliReport {
  sessions: number
  invocations: number
  helpReads: number
  refusals: number
  figures: CliFigures
  verbs: CliVerbRow[]
  costliest: CliClass[]
}

const EXCERPT_CHARS = 200
const RETRY_WINDOW = 3
const COSTLIEST = 10
/** A refusal is the CLI or the server saying no; an unreachable server and a wait (exit 10) are not. */
const NOT_A_REFUSAL = new Set(['network', 'pending'])

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const clip = (text: string, max = EXCERPT_CHARS): string => text.slice(0, max).replaceAll('\n', ' ')

/** What stands before a word at command position: nothing after the last separator of its line but wrappers. */
const SEPARATOR = /&&|\|\||[;|`(]/g
const WRAPPERS = /\b(?:await|sudo|time|env|command|exec|(?:ba|z)?sh\s+-l?c)\b|\$|\w+=\S*|['"]/g

const atCommandPosition = (text: string, at: number): boolean => {
  const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at)
  let from = 0
  for (const m of line.matchAll(SEPARATOR)) from = m.index + m[0].length
  return line.slice(from).replace(WRAPPERS, '').trim() === ''
}

/** The words of one command line from `from`, to the first unquoted separator; an unmatched quote ends it. */
const wordsFrom = (text: string, from: number): { words: string[]; end: number } => {
  const words: string[] = []
  let word = ''
  let open = false
  const push = (): void => {
    if (open) words.push(word)
    word = ''
    open = false
  }
  let i = from
  while (i < text.length) {
    const c = text.charAt(i)
    if (c === '"' || c === "'") {
      const close = text.indexOf(c, i + 1)
      const newline = text.indexOf('\n', i + 1)
      if (close === -1 || (newline !== -1 && close > newline)) break
      word += text.slice(i + 1, close)
      open = true
      i = close + 1
      continue
    }
    if (c === '\n' || c === '`' || c === ';' || c === ')' || c === '|' || (c === '&' && text.charAt(i + 1) === '&'))
      break
    if (/\s/.test(c)) push()
    else {
      word += c
      open = true
    }
    i++
  }
  push()
  return { words, end: i }
}

const WORD = /^[a-z][a-z-]*$/

/** The `factory <noun> <verb>` command lines in a shell command or a script's source; each counts once. */
export function factoryInvocations(text: string): Pick<CliInvocation, 'verb' | 'line' | 'help'>[] {
  const found: Pick<CliInvocation, 'verb' | 'line' | 'help'>[] = []
  for (const m of text.matchAll(/(?<![\w/.-])factory(?=[ \t])/g)) {
    if (!atCommandPosition(text, m.index)) continue
    const start = m.index + m[0].length
    const { words, end } = wordsFrom(text, start)
    const dashDash = words.indexOf('--')
    const own = dashDash === -1 ? words : words.slice(0, dashDash)
    const firstFlag = own.findIndex((w) => w.startsWith('-'))
    const positional = firstFlag === -1 ? own : own.slice(0, firstFlag)
    const [noun, second] = positional
    const verb = noun === undefined ? '(root)' : second !== undefined && WORD.test(second) ? `${noun} ${second}` : noun
    found.push({
      verb,
      line: clip(`factory${text.slice(start, end)}`, 160).trim(),
      help: own.includes('--help') || own.includes('-h'),
    })
  }
  return found
}

/** The balanced JSON object that starts at `at`, or null: a refusal line sits inside other output. */
const objectAt = (text: string, at: number): Json | null => {
  let depth = 0
  let inString = false
  for (let i = at; i < text.length; i++) {
    const c = text.charAt(i)
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) {
      try {
        const value: unknown = JSON.parse(text.slice(at, i + 1))
        return isObject(value) ? value : null
      } catch {
        return null
      }
    }
  }
  return null
}

const linesOf = (text: string, tag: 'error' | 'notice'): Json[] => {
  // a result a script returned as a JSON string has its quotes escaped
  const plain = text.includes(`{\\"${tag}\\"`) ? text.replaceAll('\\"', '"') : text
  const out: Json[] = []
  let from = 0
  for (;;) {
    const at = plain.indexOf(`{"${tag}":{`, from)
    if (at === -1) return out
    const object = objectAt(plain, at)
    const body = object?.[tag]
    if (isObject(body) && typeof body.kind === 'string') out.push(body)
    from = at + 1
  }
}

const flagOf = (message: string): string | null => /(?<![\w-])--[a-z][a-z0-9-]*/.exec(message)?.[0] ?? null

const refusalsIn = (text: string): CliRefusal[] =>
  linesOf(text, 'error').flatMap((e) => {
    const kind = String(e.kind)
    if (!(kind in EXIT) || NOT_A_REFUSAL.has(kind)) return []
    const message = typeof e.message === 'string' ? e.message : ''
    return [{ kind, flag: flagOf(message), message: clip(message) }]
  })

const noticesIn = (text: string): CliNotice[] =>
  linesOf(text, 'notice').map((n) => ({
    kind: String(n.kind),
    message: clip(typeof n.message === 'string' ? n.message : ''),
  }))

/** The `repl-eval` events a Poll result carries: a REPL call answers "(dispatched #N)" first and its output arrives here. */
function replEvents(text: string): { id: string; body: string }[] {
  const events: { id: string; body: string }[] = []
  for (const m of text.matchAll(/<event\b([^>]*)>([\s\S]*?)<\/event>/g)) {
    const attributes = m[1] ?? ''
    if (!/\bkind="repl-eval"/.test(attributes)) continue
    const id = /\beval="(\d+)"/.exec(attributes)?.[1]
    if (id !== undefined) events.push({ id, body: m[2] ?? '' })
  }
  return events
}

/** One session's `factory` invocations in the order they were run; each tool format feeds it through `open` and `result`. */
export class CliLog {
  readonly invocations: CliInvocation[] = []
  private readonly calls = new Map<string, CliInvocation[]>()
  private readonly dispatched = new Map<string, string>()

  /** A tool call whose command or script text may hold `factory` commands. */
  // fallow-ignore-next-line unused-class-member -- called through `Tally.cli` in retro-transcripts.ts
  open(callId: string, text: string): void {
    const found = factoryInvocations(text).map((i): CliInvocation => ({ ...i, bytes: null, refusals: [], notices: [] }))
    if (!found.length) return
    this.calls.set(callId, found)
    this.invocations.push(...found)
  }

  /** What came back for a tool call, or a Poll result that carries the output of dispatched REPL calls. */
  // fallow-ignore-next-line unused-class-member -- called through `Tally.cli` in retro-transcripts.ts
  result(callId: string, text: string): void {
    const dispatch = /^\(dispatched #(\d+)\)\s*$/.exec(text)
    if (dispatch?.[1] !== undefined) {
      this.dispatched.set(dispatch[1], callId)
      return
    }
    this.close(callId, text)
    for (const event of replEvents(text)) {
      const id = this.dispatched.get(event.id)
      if (id !== undefined) this.close(id, event.body)
    }
  }

  private close(callId: string, text: string): void {
    const call = this.calls.get(callId)
    const first = call?.[0]
    if (!call || !first) return
    this.calls.delete(callId)
    const share = Buffer.byteLength(text) / call.length
    for (const invocation of call) invocation.bytes = share
    // a message names its command (`issue list: ...`); one that names none is the first command's
    const owner = (message: string): CliInvocation =>
      call.find((i) => i.verb !== '(root)' && message.startsWith(`${i.verb}:`)) ?? first
    for (const refusal of refusalsIn(text)) owner(refusal.message).refusals.push(refusal)
    for (const notice of noticesIn(text)) owner(notice.message).notices.push(notice)
  }
}

const sorted = (values: readonly number[]): number[] => [...values].sort((a, b) => a - b)
const percentile = (values: readonly number[], p: number): number | null =>
  sorted(values)[Math.max(Math.ceil(p * values.length) - 1, 0)] ?? null
const median = (values: readonly number[]): number | null => {
  const s = sorted(values)
  const mid = s.length >> 1
  if (!s.length) return null
  return s.length % 2 ? (s[mid] ?? null) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2
}
const spread = (values: readonly number[]): Spread => ({ median: median(values), p90: percentile(values, 0.9) })
const bump = (counts: Record<string, number>, key: string): void => {
  counts[key] = (counts[key] ?? 0) + 1
}

/** The table, the three figures and the costliest classes over every session's invocations. */
export function cliReport(sessions: readonly (readonly CliInvocation[])[]): CliReport {
  const rows = new Map<string, CliVerbRow & { sizes: number[] }>()
  const classes = new Map<string, CliClass>()
  const note = (name: string, excerpt: string): void => {
    const entry = classes.get(name) ?? { class: name, count: 0, excerpt: clip(excerpt) }
    entry.count++
    classes.set(name, entry)
  }
  let invocations = 0
  let helpReads = 0
  let refusals = 0

  for (const session of sessions) {
    session.forEach((invocation, index) => {
      const row = rows.get(invocation.verb) ?? {
        verb: invocation.verb,
        calls: 0,
        helpReads: 0,
        refusals: 0,
        refusalKinds: {},
        refusalFlags: {},
        notices: {},
        retries: 0,
        medianBytes: null,
        sizes: [],
      }
      rows.set(invocation.verb, row)
      invocations++
      row.calls++
      if (invocation.bytes !== null) row.sizes.push(invocation.bytes)
      if (invocation.help) {
        helpReads++
        row.helpReads++
        note(`help read: ${invocation.verb}`, invocation.line)
      }
      for (const refusal of invocation.refusals) {
        refusals++
        row.refusals++
        bump(row.refusalKinds, refusal.kind)
        if (refusal.flag !== null) bump(row.refusalFlags, refusal.flag)
        note(`refused (${refusal.kind}): ${invocation.verb}${refusal.flag ? ` ${refusal.flag}` : ''}`, refusal.message)
      }
      for (const notice of invocation.notices) {
        bump(row.notices, notice.kind)
        note(`notice (${notice.kind}): ${invocation.verb}`, notice.message)
      }
      if (invocation.refusals.length) {
        const again = session.slice(index + 1, index + 1 + RETRY_WINDOW).some((next) => next.verb === invocation.verb)
        if (again) row.retries++
      }
    })
  }

  return {
    sessions: sessions.length,
    invocations,
    helpReads,
    refusals,
    figures: {
      refusalsPer1000: invocations === 0 ? null : (refusals / invocations) * 1000,
      helpReadShare: invocations === 0 ? null : helpReads / invocations,
      helpReadsPerSession: spread(sessions.map((s) => s.filter((i) => i.help).length)),
      kbReadPerSession: spread(sessions.map((s) => s.reduce((sum, i) => sum + (i.bytes ?? 0), 0) / 1024)),
    },
    verbs: [...rows.values()]
      .map(({ sizes, ...row }) => ({ ...row, medianBytes: median(sizes) }))
      .sort((a, b) => b.calls - a.calls || a.verb.localeCompare(b.verb)),
    costliest: [...classes.values()]
      .sort((a, b) => b.count - a.count || a.class.localeCompare(b.class))
      .slice(0, COSTLIEST),
  }
}

const figure = (value: number | null, digits = 1): string => (value === null ? '-' : value.toFixed(digits))

/** The plain form: the three figures, then the costliest classes with one excerpt each. */
export function cliPlain(cli: CliReport): string {
  const f = cli.figures
  const share = f.helpReadShare === null ? null : f.helpReadShare * 100
  const lines = [
    `cli.invocations\t${cli.invocations} in ${cli.sessions} sessions`,
    `cli.refusals_per_1000\t${figure(f.refusalsPer1000)}\t(${cli.refusals} refusals)`,
    `cli.help_reads_per_session\tmedian ${figure(f.helpReadsPerSession.median)}, p90 ${figure(f.helpReadsPerSession.p90)}\t(${figure(share)} % of invocations)`,
    `cli.kb_read_per_session\tmedian ${figure(f.kbReadPerSession.median)}, p90 ${figure(f.kbReadPerSession.p90)}`,
  ]
  cli.costliest.forEach((c, i) => lines.push(`cli.costliest.${i + 1}\t${c.count}x ${c.class}\t${c.excerpt}`))
  return lines.join('\n')
}
