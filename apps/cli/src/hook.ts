// `factory hook <event>`: runs inside every Claude Code hook of a factory session. It must be quick and it must never
// fail the session, so it imports nothing but node:fs and the zod-free half of the contract, and every path ends in
// exit 0. Order matters: the spool first (the fact survives anything), the server second (best effort, 300 ms).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import {
  ACCOUNT_NAME,
  defaultHookSocket,
  defaultSpoolDir,
  type EventKind,
  nextAt,
  nextKey,
  parseSpool,
  parseSummary,
  ROLE_NAME,
  type SpoolLine,
  spoolFileName,
  summarize,
  tryLock,
} from '@software-factory/contract/spool'

/**
 * How long a hook waits for another hook of its session before it writes a key that cannot collide.
 * `FACTORY_HOOK_LOCK_MS` sets another wait: on a loaded host a test of overlapping hooks needs one they never outwait.
 */
const LOCK_BUDGET_MS = 200

/** The post to the server may take this long and no longer. */
const POST_TIMEOUT_MS = 300

type Input = Record<string, unknown>

/**
 * A bounded string the database can store: no NUL (jsonb refuses `\u0000`) and no lone surrogate (a cut through an emoji
 * leaves its high half; jsonb refuses that too). One poisoned line would stall the whole spool replay behind it.
 */
const text = (value: unknown, max = 500): string | undefined => {
  if (typeof value !== 'string') return undefined
  let cut = value.replaceAll('\0', '').slice(0, max)
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  cut = cut.toWellFormed()
  return cut || undefined
}

/** The most characters of a chat agent's closing text that are sent. */
const CLOSING_TEXT_MAX = 16_000
/** What a cut closing text ends with, so its reader knows that words are missing. */
const CLOSING_CUT = '\n\nThe rest was too long and is not here.'

/**
 * The closing text of a turn, for the agent of a chat only (`thread-<number>`): it is its answer. No other session's words
 * leave the hook.
 */
const closingText = (input: Input, session: string | undefined): string | undefined => {
  if (!session?.startsWith('thread-')) return undefined
  const whole = text(input.last_assistant_message, Number.POSITIVE_INFINITY)
  if (whole === undefined || whole.length <= CLOSING_TEXT_MAX) return whole
  return `${text(whole, CLOSING_TEXT_MAX - CLOSING_CUT.length)}${CLOSING_CUT}`
}

/**
 * Of a chat agent's turn that a background task's end started: when the last line was typed to the agent (`since`) and
 * when the newest task ended (`at`), else nothing.
 * Claude Code marks each prompt of its transcript with who sent it. A transcript that cannot be read says nothing, and
 * the server then keeps the closing text as it does of any turn.
 */
const woken = (input: Input, session: string | undefined): { since: string; at?: string | undefined } | undefined => {
  if (!session?.startsWith('thread-')) return undefined
  const path = text(input.transcript_path, 1024)
  if (!path) return undefined
  let lines: string[]
  try {
    lines = readFileSync(path, 'utf8').split('\n')
  } catch {
    return undefined
  }
  let ended = false
  let at: string | undefined
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] as string
    if (!line.includes('"origin":{"kind":"')) continue
    try {
      const entry = JSON.parse(line) as { type?: unknown; timestamp?: unknown; origin?: { kind?: unknown } }
      if (entry.type !== 'user') continue
      const time = typeof entry.timestamp === 'string' ? entry.timestamp : undefined
      if (entry.origin?.kind === 'task-notification') {
        if (!ended) at = time
        ended = true
      } else if (!ended) return undefined
      else return time === undefined ? undefined : { since: time, at }
    } catch {
      // a line cut short by a write in flight
    }
  }
  return undefined
}

/** Only what the server derives from: no prompt text, nothing large, and no assistant message but a chat agent's closing text. */
function pick(entries: Record<string, unknown>): Record<string, unknown> | undefined {
  const defined = Object.entries(entries).filter(([, v]) => v !== undefined)
  return defined.length ? Object.fromEntries(defined) : undefined
}

const FINISHED_TASK = new Set(['completed', 'failed', 'killed', 'cancelled', 'stopped', 'done', 'error'])

/**
 * Whether Claude Code lists background work still in flight on this Stop (`background_tasks`: shells, subagents, monitors). An entry
 * counts unless its `status` says it finished; one with no status counts. Only whether, never what: the entries hold commands and descriptions.
 */
const backgroundTasks = (input: Input): boolean => {
  const tasks = input.background_tasks
  if (!Array.isArray(tasks)) return false
  for (const task of tasks) {
    if (typeof task !== 'object' || task === null) continue
    const status = (task as { status?: unknown }).status
    if (typeof status !== 'string' || !FINISHED_TASK.has(status)) return true
  }
  return false
}

/** The §3 event a hook payload stands for, or nothing when the factory has no use for it. */
export function toEvent(
  event: string,
  input: Input,
  env: Record<string, string | undefined> = {},
): { kind: EventKind; payload?: Record<string, unknown> } | undefined {
  switch (event) {
    case 'session-start':
      return {
        kind: 'session_started',
        payload: pick({
          source: text(input.source, 32),
          claudeSessionId: text(input.session_id, 128),
          transcriptPath: text(input.transcript_path, 1024),
          cwd: text(input.cwd, 1024),
          model: text(input.model, 128),
          // The account the picker chose: how the factory knows it for a session no spawn row describes (`rd`'s).
          account: ACCOUNT_NAME.test(env.CLAUDE_ACCOUNT_PICKED ?? '') ? env.CLAUDE_ACCOUNT_PICKED : undefined,
          // What the terminal says about itself: the role the starter gave it (the Runner and `rd` set FACTORY_ROLE), and
          // its address (`HC_TERMINAL_ID`), so a session no spawn describes can still be found and closed by id.
          role: ROLE_NAME.test(env.FACTORY_ROLE ?? '') ? env.FACTORY_ROLE : undefined,
          pane: text(env.HC_TERMINAL_ID, 64),
        }),
      }
    case 'user-prompt-submit':
      return { kind: 'turn_started', payload: pick({ claudeSessionId: text(input.session_id, 128) }) }
    case 'stop':
      return {
        kind: 'turn_ended',
        payload: pick({
          // Where the session's context size is read from (a team member's tab is cleared by it).
          transcriptPath: text(input.transcript_path, 1024),
          stopHookActive: input.stop_hook_active === true || undefined,
          backgroundTasks: backgroundTasks(input) || undefined,
          closingText: closingText(input, env.FACTORY_SESSION),
          wokenSince: woken(input, env.FACTORY_SESSION)?.since,
          wokenAt: woken(input, env.FACTORY_SESSION)?.at,
        }),
      }
    // the second entry at a turn end: `saveWork` adds what became of the save
    case 'save':
      return { kind: 'saved', payload: pick({ transcriptPath: text(input.transcript_path, 1024) }) }
    // no `Stop` follows an interrupt: it is the turn's end
    case 'interrupt':
      // `interrupted`: the input says nothing of what still runs, so the server keeps what it knew
      return {
        kind: 'turn_ended',
        payload: pick({ transcriptPath: text(input.transcript_path, 1024), interrupted: true }),
      }
    case 'stop-failure':
      // A rate limit is a wall. Any other API error (a Cloudflare 403, overloaded, server_error, a 401, ...) ends the turn
      // with no `Stop`: it is its own fact, and the server reads it from the rendered error text (the `error` field alone
      // cannot: a transient Cloudflare 403 arrives as `authentication_failed`).
      return input.error === 'rate_limit'
        ? { kind: 'limit_stop', payload: pick({ error: 'rate_limit', details: text(input.error_details) }) }
        : {
            kind: 'api_error',
            payload: pick({
              error: text(input.error, 64),
              details: text(input.error_details, 300),
              message: text(input.last_assistant_message, 400),
            }),
          }
    case 'session-end':
      return { kind: 'session_ended', payload: pick({ reason: text(input.reason, 64) }) }
    // `notification` is no event: nothing reads what a permission, idle or quota prompt says. A host that still carries the entry
    // runs this and gets nothing, which is also what keeps a session started before the removal working.
    default:
      return undefined
  }
}

/** What became of a turn end's save, for the `saved` line (`hook-save.ts`). */
export type SaveWork = (input: {
  attempt: string
  root: string | undefined
  env: Readonly<Record<string, string | undefined>>
}) => Promise<{ sha: string } | { failed: string }>

export interface HookIo {
  /** handed in by `hook save` alone: the hook itself loads no git (`scripts/boundaries.ts`) */
  save?: SaveWork
  env: Record<string, string | undefined>
  /** the hook's JSON, as Claude Code piped it */
  stdin(): Promise<string>
  now(): number
  /** the hook's stdout, which Claude Code adds to the session's context on a `SessionStart`: written only by `compactedLead` */
  out?(text: string): void
}

/**
 * The one line a compaction costs an Issue's lead, or nothing. `SessionStart` is the one hook whose stdout becomes the session's context,
 * and `source: compact` says the context was just summarized: a lead (`lead-<issue>-<attempt>`) is told to read its Issue again. No server
 * call: the key carries the Issue.
 */
function compactedLead(event: string, input: Input, session: string): string | undefined {
  if (event !== 'session-start' || input.source !== 'compact') return undefined
  const issue = /^lead-([1-9]\d*)-[1-9]\d*$/.exec(session)?.[1]
  return issue
    ? `Context was compacted. Before acting, re-read Issue ${issue} and your brief's operating contract: \`factory issue show issue_${issue} --format plain\` says where it stands; \`factory issue show issue_${issue} --format json | jq -r '.title, .filer.plan, .triage[0].text, .notes[].text'\` prints its title, its plan row (<project>:<key>, null when no row filed it), the words of the first signal routed to it (null when none was) and what the owner or orchestrator wrote; the row's facts and their changes are in docs/plan/<plan>/<key>.yaml or its done/ (<plan> from the plain form's \`plan:\` line).`
    : undefined
}

/**
 * Puts the factory's `gh` (`integrations/claude-code/bin`) first on the PATH of the session's shell commands, through the file
 * Claude Code runs before each of them: it notes what a call spends of the shared GitHub budget, and its `gh run watch`
 * polls the run's status alone. The path is
 * the deployed release's `current`, so it follows a deploy; where it holds no `gh`, the next one on PATH answers.
 */
function sharedGhOnPath(event: string, env: Record<string, string | undefined>): void {
  const file = env.CLAUDE_ENV_FILE
  const root = env.FACTORY_ROOT || (env.HOME ? `${env.HOME}/.software-factory` : undefined)
  if (event !== 'session-start' || !file || !root) return
  const dir = `'${`${root}/current/integrations/claude-code/bin`.replaceAll("'", `'\\''`)}'`
  try {
    appendFileSync(file, `case ":$PATH:" in :${dir}:*) ;; *) export PATH=${dir}:"$PATH" ;; esac\n`)
  } catch {
    // the session goes on with the gh it has
  }
}

/** The spool's lines so far and the sums a rotation left behind, read in that order (see `rotateIfDue`). */
function readSummary(file: string) {
  let lines: SpoolLine[] = []
  try {
    lines = parseSpool(readFileSync(file, 'utf8'))
  } catch {
    // no spool yet
  }
  let base = ''
  try {
    base = readFileSync(`${file}.base`, 'utf8')
  } catch {
    // never rotated
  }
  return summarize(parseSummary(base), lines)
}

/** Appends one line with a single O_APPEND write. */
function append(file: string, line: SpoolLine): void {
  appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 })
}

/** The server's answer to a stop is asked within this long, like any post. */
const STOP_CHECK_TIMEOUT_MS = 300

/**
 * Whether the server wants this stop turned back (FL5): the line to print, or nothing. Any failure, a slow answer or a
 * body that is not the expected one is nothing: a session is never held by a server that cannot say why.
 */
async function askStopCheck(
  socket: string,
  session: string,
  input: {
    stopHookActive: boolean
    backgroundTasks: boolean
    closingText?: string | undefined
    wokenSince?: string | undefined
    wokenAt?: string | undefined
  },
): Promise<string | undefined> {
  try {
    const response = await fetch(`http://localhost/sessions/${encodeURIComponent(session)}/stop-check`, {
      unix: socket,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(STOP_CHECK_TIMEOUT_MS),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return undefined
    }
    const answer = (await response.json()) as { sendBack?: unknown; message?: unknown }
    return answer.sendBack === true && typeof answer.message === 'string' && answer.message ? answer.message : undefined
  } catch {
    return undefined
  }
}

/**
 * Counts the spool and appends the session's next line, or returns what was built when the append failed. The spool and
 * the post are independent: a spool that cannot be written (disk full, a name too long) still lets the line go to the
 * server, whenever it was built; undefined only when nothing could be built.
 */
async function spool(input: {
  dir: string
  file: string
  session: string
  mapped: { kind: SpoolLine['kind']; payload?: Record<string, unknown> }
  now: number
  lockBudgetMs: number
}): Promise<SpoolLine | undefined> {
  const { dir, file, session, mapped, lockBudgetMs } = input
  let line: SpoolLine | undefined
  try {
    // Counting the spool and appending are one step: two overlapping hooks of a session must not write the same key.
    // A directory or lock that cannot be had still lets the line be built (the append below then fails, and the post goes).
    let release: Awaited<ReturnType<typeof tryLock>>
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      release = await tryLock(file, lockBudgetMs)
    } catch {
      // handled by the append
    }
    try {
      const summary = readSummary(file)
      // Without the lock the count may be stale: a random suffix keeps the key unique, and the line is still counted later.
      const key = nextKey(summary, session, mapped.kind) + (release ? '' : `:${Math.random().toString(36).slice(2, 8)}`)
      line = {
        key,
        session,
        kind: mapped.kind,
        at: nextAt(summary, input.now),
        ...(mapped.payload ? { payload: mapped.payload } : {}),
      }
      append(file, line)
    } finally {
      release?.()
    }
  } catch {
    // the post still tells the server
  }
  return line
}

/**
 * Never throws a failure into the session. The result is the one line the hook prints on stderr when a `Stop` is sent
 * back (exit 2), else nothing: every other outcome is a silent exit 0. Stdout stays empty but for the compaction line of an Issue's lead.
 */
export async function runHook(event: string, io: HookIo): Promise<string | undefined> {
  const session = io.env.FACTORY_SESSION
  if (!session) return undefined

  let input: Input = {}
  try {
    const parsed: unknown = JSON.parse(await io.stdin())
    if (parsed && typeof parsed === 'object') input = parsed as Input
  } catch {
    // an empty or broken payload still says that the event happened
  }
  sharedGhOnPath(event, io.env)
  const mapped = toEvent(event, input, io.env)
  if (!mapped) return undefined
  if (event === 'save') {
    // only in a lead host's container: there `origin` pushes to the attempt's out repo, on the mini it is GitHub
    const attempt = /^lead-([1-9]\d*-[1-9]\d*)$/.exec(session)?.[1]
    if (!io.save || !attempt || !io.env.FACTORY_LEAD_ACCOUNT) return undefined
    const root = io.env.CLAUDE_PROJECT_DIR || text(input.cwd, 1024)
    mapped.payload = { ...mapped.payload, ...(await io.save({ attempt, root, env: io.env })) }
  }

  const home = io.env.HOME
  const socket = io.env.FACTORY_SOCKET || (home ? defaultHookSocket(home) : '')
  // A stop is asked about before it is recorded: a stop that is sent back is not an end, the turn goes on, and an
  // event that said it ended would show the session idle while it works. `stop_hook_active` is the loop guard: it is
  // passed on, and the server never sends a rule's stop back twice in a turn; an Issue's lead stopping a second time
  // unreported is stalled there (and let through). A server that cannot answer lets the stop through too.
  if (event === 'stop' && socket) {
    const sendBack = await askStopCheck(socket, session, {
      stopHookActive: input.stop_hook_active === true,
      backgroundTasks: backgroundTasks(input),
      closingText: closingText(input, session),
      wokenSince: woken(input, session)?.since,
      wokenAt: woken(input, session)?.at,
    })
    if (sendBack) return sendBack
  }

  const dir = io.env.FACTORY_SPOOL_DIR || (home ? defaultSpoolDir(home) : '')
  // No place to spool is no place to lose an event to a stray relative path.
  if (!dir) return undefined
  const file = `${dir.replace(/\/+$/, '')}/${spoolFileName(session)}`
  const lockBudgetMs = Number(io.env.FACTORY_HOOK_LOCK_MS) || LOCK_BUDGET_MS
  const line = await spool({ dir, file, session, mapped, now: io.now(), lockBudgetMs })

  const reread = compactedLead(event, input, session)
  if (reread) io.out?.(`${reread}\n`)

  if (!socket || !line) return undefined
  try {
    const response = await fetch('http://localhost/events', {
      unix: socket,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(line),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    })
    await response.body?.cancel()
  } catch {
    // the server is down or slow: the spool has the event and the server reads it on its next pass
  }
  return undefined
}

/**
 * The `factory hook` entry point: exit 0 for every event and every failure, except a `Stop` the server sends back: exit 2
 * with its one line on stderr (Claude Code feeds that line to the session and lets it go on).
 */
export async function hookMain(
  argv: string[],
  env: Record<string, string | undefined>,
  stdin: () => Promise<string> = () => (process.stdin.isTTY ? Promise.resolve('') : Bun.stdin.text()),
  err: (text: string) => void = (text) => void process.stderr.write(text),
  out: (text: string) => void = (text) => void process.stdout.write(text),
  save?: SaveWork,
): Promise<number> {
  if (!env.FACTORY_SESSION) return 0
  try {
    const sendBack = await runHook(argv[0] ?? '', { env, stdin, now: Date.now, out, save })
    if (sendBack) {
      err(`${sendBack}\n`)
      return 2
    }
  } catch {
    // a hook that cannot record anything still lets the session go on
  }
  return 0
}
