// OpenCode plugin of a factory lead: OpenCode's events become the `factory hook` calls Claude Code's hooks make, with the
// payload `apps/cli/src/hook.ts` reads, so the server derives a lead's turns the same way for both programs. Loaded by
// `oc-lead` from OC_LEAD_PLUGINS (dotfiles scripts/oc-lead). Inert outside a factory session (no FACTORY_SESSION), and a hook
// that fails never fails a turn: every call ends in a result, never a throw.
import { spawn, spawnSync } from 'node:child_process'

/** How long one `factory hook` call may take before it is given up (the hook itself waits 300 ms for the server). */
const HOOK_TIMEOUT_MS = 10_000

/**
 * How often a running shell marks its directory as active. OpenCode 2.0.32 drops a directory's services after 60 minutes
 * without a durable session event that names the directory, and kills their shells with them, so no exit ever reaches the
 * lead (Issue 5275). A running command emits no such event, and the 60 minutes cannot be configured.
 */
const KEEP_ALIVE_MS = 10 * 60_000

/** What `factory hook <event>` answered: its exit code (2: a stop sent back), stdout and stderr; code -1: it did not run. */
function runHook(name, input, env = process.env) {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn('factory', ['hook', name], { stdio: ['pipe', 'pipe', 'pipe'], env })
    } catch {
      resolve({ code: -1, out, err })
      return
    }
    const timer = setTimeout(() => child.kill(), HOOK_TIMEOUT_MS)
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('error', () => {
      clearTimeout(timer)
      resolve({ code: -1, out, err })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, out, err })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(input))
  })
}

/** The error of a failed turn as `stop-failure` reads it: its type and a clipped message. Never `rate_limit`: that word is a Claude Code account's wall. */
export function failureOf(data) {
  const error = data?.error ?? {}
  const type = String(error.type ?? error.name ?? 'error')
  const message = String(error.message ?? error.data?.message ?? '') || JSON.stringify(error)
  return {
    error: (type === 'rate_limit' ? 'provider_rate_limit' : type).slice(0, 64),
    error_details: message.slice(0, 300),
  }
}

/** The event's type and its data, whichever way the stream wraps it. */
const partsOf = (event) => ({
  type: String(event?.type ?? event?.event?.type ?? ''),
  data: event?.data ?? event?.properties ?? event,
})

/**
 * The reporter of one OpenCode process: the root session is the first one that takes a prompt (the `--prompt` of the
 * start); a session a tool opens later (a subagent) is none of the factory's. Calls go out in order, one at a time.
 *
 * - `run(name, input)`: `factory hook <name>` with the JSON on stdin, resolving `{ code, out, err }`.
 * - `reprompt(sessionID, text)`: puts text into the session as a new turn; may be absent.
 * - `touch()`: publishes a durable session event that names the directory, without starting a turn; may be absent.
 * - `transcript`: the session's database (`OPENCODE_DB`, set by `oc-lead`), reported as the transcript path.
 */
export function createReporter({ cwd, run, reprompt, touch, transcript }) {
  let root = null
  let started = false
  let queue = Promise.resolve()
  /** the next stop follows a send-back: the server's loop guard (`stop_hook_active`) */
  let afterSendBack = false
  /** a turn has been reported started and not yet ended: a turn a prompt opened, or one OpenCode opened itself */
  let turnOpen = false
  /**
   * The root session's shells that have not exited, by id. The shell tool says nothing about the background (a command is
   * moved there by its argument or later), but a turn cannot end while it waits on a shell, so one still running at a stop
   * is in the background.
   */
  const runningShells = new Set()
  /** every shell that has not exited, a subagent's included: all of them die with the directory's services */
  const openShells = new Set()

  const later = (step) => {
    queue = queue.then(step).catch(() => {})
    return queue
  }
  const call = (name, input) => run(name, { cwd, ...input }).catch(() => ({ code: -1, out: '', err: '' }))

  /**
   * Puts the server's line into the session as a new turn, never awaited inside the queue: `ctx.session.prompt` runs the
   * `prompt` hook, which waits in this very queue, so an await here deadlocks both and every later report (Issue 4451).
   */
  const feed = (sessionID, line, failed = () => {}) => {
    void Promise.resolve()
      .then(() => reprompt(sessionID, line))
      .catch(failed)
  }

  const sessionStart = (sessionID, source) =>
    call('session-start', {
      hook_event_name: 'SessionStart',
      session_id: sessionID,
      source,
      ...(transcript ? { transcript_path: transcript } : {}),
    })

  const start = async (sessionID, source) => {
    started = true
    await sessionStart(sessionID, source)
  }

  const turnStarted = (sessionID) => {
    turnOpen = true
    return call('user-prompt-submit', { hook_event_name: 'UserPromptSubmit', session_id: sessionID })
  }

  return {
    /** the `prompt` hook: `--prompt`, a note sent into the terminal and a slash command arrive alike */
    prompt: (event) =>
      later(async () => {
        const sessionID = event?.sessionID
        if (!sessionID) return
        root ??= sessionID
        if (sessionID !== root) return
        if (!started) await start(sessionID, 'startup')
        await turnStarted(sessionID)
      }),

    /** one event of OpenCode's stream */
    event: (event) =>
      later(async () => {
        const { type, data } = partsOf(event)
        // A shell's events are not the session's: the start names it in its metadata, the end names only the shell.
        // (`session.shell.*` is the user's own `!` command alone, which emits these too.)
        if (type === 'shell.created') {
          if (data?.info?.id) openShells.add(data.info.id)
          if (root && data?.info?.metadata?.sessionID === root) runningShells.add(data.info.id)
          return
        }
        if (type === 'shell.exited' || type === 'shell.deleted') {
          runningShells.delete(data?.id)
          openShells.delete(data?.id)
          return
        }
        const sessionID = data?.sessionID
        if (!sessionID || sessionID !== root) return
        if (type === 'session.execution.started') {
          // A turn OpenCode opens itself (a background shell completed: a synthetic message) runs no prompt hook: its start is reported here.
          if (!turnOpen) await turnStarted(sessionID)
        } else if (type === 'session.execution.succeeded' || type === 'session.execution.interrupted') {
          const active = afterSendBack
          afterSendBack = false
          turnOpen = false
          const shells = [...runningShells].map((id) => ({ id, status: 'running' }))
          const answer = await call('stop', {
            hook_event_name: 'Stop',
            session_id: sessionID,
            stop_hook_active: active,
            // A shell still in flight: the server does not send the turn back for it (Claude Code's `background_tasks`).
            ...(shells.length ? { background_tasks: shells } : {}),
          })
          // The server turned the stop back (exit 2, its line on stderr): the line is the session's next input, once.
          // A stop sent back is not recorded, so a line that cannot be put back is followed by the stop the server lets
          // through: otherwise the factory reads the turn as open for ever.
          if (answer.code !== 2) return
          const line = answer.err.trim()
          const endTurn = () =>
            later(async () => {
              afterSendBack = false
              await call('stop', { hook_event_name: 'Stop', session_id: sessionID, stop_hook_active: true })
            })
          if (!line || !reprompt) {
            endTurn()
            return
          }
          afterSendBack = true
          feed(sessionID, line, endTurn)
        } else if (type === 'session.execution.failed') {
          afterSendBack = false
          turnOpen = false
          await call('stop-failure', { hook_event_name: 'StopFailure', session_id: sessionID, ...failureOf(data) })
        } else if (type === 'session.compaction.ended') {
          // The context was summarized: the server's one line tells the lead to read its Issue again.
          const answer = await sessionStart(sessionID, 'compact')
          const line = answer.out.trim()
          if (line && reprompt) feed(sessionID, line)
        }
      }),

    /** while a shell runs, keeps OpenCode from dropping the services it lives in; not queued, so a slow hook never delays it */
    keepAlive: async () => {
      if (!root || !touch || openShells.size === 0) return
      await Promise.resolve()
        .then(() => touch())
        .catch(() => {})
    },

    /** the process ends: OpenCode has no session-end event, so the reporter says it, once */
    ended: () => (root && started ? { session_id: root, cwd, hook_event_name: 'SessionEnd', reason: 'other' } : null),
  }
}

export default {
  id: 'factory-lead',
  setup: async (ctx) => {
    if (!process.env.FACTORY_SESSION) return
    const reporter = createReporter({
      cwd: ctx.location?.directory ?? process.cwd(),
      run: runHook,
      transcript: process.env.OPENCODE_DB,
      reprompt:
        typeof ctx.session?.prompt === 'function'
          ? (sessionID, text) => ctx.session.prompt({ sessionID, text })
          : undefined,
      // Only `create` will do: what a plugin updates on a session is published without its directory, which OpenCode's
      // idle check skips. An empty session, removed at once, names it and starts nothing.
      touch:
        typeof ctx.session?.create === 'function' && typeof ctx.session?.remove === 'function'
          ? async () => {
              const made = await ctx.session.create({ title: 'factory keep-alive' })
              await ctx.session.remove({ sessionID: made?.id ?? made?.data?.id })
            }
          : undefined,
    })
    const keepAlive = setInterval(() => void reporter.keepAlive(), KEEP_ALIVE_MS)
    keepAlive.unref?.()
    await ctx.session.hook('prompt', reporter.prompt)
    process.once('exit', () => {
      const input = reporter.ended()
      if (!input) return
      try {
        spawnSync('factory', ['hook', 'session-end'], {
          input: JSON.stringify(input),
          timeout: 3_000,
          stdio: ['pipe', 'ignore', 'ignore'],
        })
      } catch {
        // the process is ending anyway
      }
    })
    const consume = async () => {
      try {
        for await (const event of await ctx.event.subscribe({})) await reporter.event(event)
      } catch {
        // a stream that ends or breaks stops the reports; the turn it was reporting is not touched
      }
    }
    consume()
    // a plugin that is unloaded takes its timer with it
    return () => clearInterval(keepAlive)
  },
}
