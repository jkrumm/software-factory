import * as z from 'zod'
import { type Message, type PageAction, SITTING_NOTICE } from '../../domains/checkpoints/page.ts'
import type { Line, Notifier } from '../../domains/checkpoints/ports.ts'
import { loadConsoleSettings } from '../../console-settings.ts'
import { parseEnv } from '../../kernel/env.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'

/** Longest one publish may take before it is abandoned: a plain HTTP request, not an agent run. */
const SEND_TIMEOUT_MS = 10_000
/** ntfy turns a longer message into an attachment. */
const MAX_BODY_BYTES = 4000

const TOPIC = /^[A-Za-z0-9_-]{1,64}$/
const SEQUENCE_ID = /^[-_A-Za-z0-9]{1,64}$/

const Env = z.object({
  /** the ntfy server the owner's line posts to; unset, nothing is pushed */
  FACTORY_NTFY_URL: z.string().optional(),
  /** the ntfy topic the owner's line posts to (letters, digits, - and _) */
  FACTORY_NTFY_TOPIC: z.string().regex(TOPIC).default('factory'),
  /** the bearer token for the ntfy server; unset, nothing is pushed */
  NTFY_TOKEN: z.string().optional(),
  /** the Console's base URL, where a checkpoint is answered; unset, it is the Console listener on loopback (FACTORY_CONSOLE_PORT) */
  FACTORY_CONSOLE_URL: z.string().min(1).optional(),
})

type Clearer = Pick<Notifier, 'clear'>

export interface OwnersLine {
  url: string | null
  topic: string
  token: string | null
  consoleUrl: string
}

/** The Console listener on loopback: where a checkpoint links when FACTORY_CONSOLE_URL is unset. */
const loopbackUrl = (port: number): string => `http://127.0.0.1:${port}`

/** The owner's line from the environment; throws one message when a setting is malformed. */
export function loadOwnersLine(env: Record<string, string | undefined>): OwnersLine {
  const e = parseEnv(Env, env)
  const url = e.FACTORY_NTFY_URL?.trim().replace(/\/+$/, '') || null
  return {
    url,
    topic: e.FACTORY_NTFY_TOPIC,
    token: e.NTFY_TOKEN?.trim() || null,
    consoleUrl: e.FACTORY_CONSOLE_URL ?? loopbackUrl(loadConsoleSettings(env).port),
  }
}

/** The text cut to at most `MAX_BODY_BYTES` UTF-8 bytes on a character boundary, ending with `…` when cut. */
function fitBody(message: string): string {
  const encoder = new TextEncoder()
  if (encoder.encode(message).length <= MAX_BODY_BYTES) return message
  const budget = MAX_BODY_BYTES - encoder.encode('…').length
  let out = ''
  let bytes = 0
  for (const char of message) {
    const size = encoder.encode(char).length
    if (bytes + size > budget) break
    out += char
    bytes += size
  }
  return `${out}…`
}

/** HTTP header values are Latin-1: anything else would make `fetch` throw. */
const headerSafe = (value: string): string => value.replace(/[^\x20-\x7e]/g, '?')

/**
 * The `Actions` header as ntfy's JSON array, every character past ASCII as a `\u` escape: Latin-1 safe, and a button's
 * label and answer arrive as written.
 */
const actionsHeader = (actions: PageAction[]): string =>
  JSON.stringify(
    actions.map(({ label, url, body }) => ({
      action: 'http',
      label,
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      clear: true,
    })),
  ).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

/**
 * What makes a page stay on the phone and the Mac, and a repeat replace it: a question or a step for him at priority 4
 * (high), a review and the sitting notice at 3, each in its checkpoint's sequence. A letter has neither.
 */
function standingHeaders({ kind, checkpoint }: Message): Record<string, string> {
  if (kind === 'letter') return {}
  return {
    Priority: kind === 'review' || checkpoint === SITTING_NOTICE ? '3' : '4',
    ...(checkpoint !== undefined && SEQUENCE_ID.test(checkpoint) && { 'X-Sequence-ID': checkpoint }),
  }
}

/**
 * Publishes a page to `<url>/<topic>` with a bearer token; the `Click` header is the deep link and `Actions` its buttons.
 * `clear` withdraws a sequence with `PUT <url>/<topic>/<sequence>/clear`. The token never appears in an error.
 * At-least-once: the outbox may send a page again after a crash between the send and its record.
 */
function ntfyNotifier(line: OwnersLine & { url: string; token: string }, timeoutMs = SEND_TIMEOUT_MS): Line & Clearer {
  const call = async (
    what: string,
    path: string,
    { headers, ...init }: { method: string; body?: string; headers?: Record<string, string> },
  ): Promise<Result<void>> => {
    try {
      const response = await fetch(`${line.url}/${line.topic}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${line.token}`, ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      })
      await response.body?.cancel()
      if (response.ok) return ok(undefined)
      return err(portError(response.status >= 500 ? 'gone' : 'refused', `ntfy answered ${response.status}`))
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        return err(portError('timeout', `ntfy ${what} timed out after ${timeoutMs} ms`))
      }
      const reason = error instanceof Error ? error.message : String(error)
      return err(portError('gone', `ntfy ${what} failed: ${reason.replaceAll(line.token, '[redacted]')}`))
    }
  }
  return {
    send: (page) =>
      call('publish', '', {
        method: 'POST',
        body: fitBody(page.body),
        headers: {
          Title: headerSafe(page.title),
          Click: headerSafe(page.link),
          Tags: page.kind,
          ...standingHeaders(page),
          ...(page.actions.length > 0 && { Actions: actionsHeader(page.actions) }),
        },
      }),
    clear: (sequence) => call('clear', `/${encodeURIComponent(sequence)}/clear`, { method: 'PUT' }),
  }
}

/** Honest about being one: with no URL or token the page waits in the outbox and the error says why. */
function stubNotifier(reason: string): Line & Clearer {
  const refuse = () => Promise.resolve(err(portError('refused', reason)))
  return { send: refuse, clear: refuse }
}

export function makeNotifier(line: OwnersLine): Line & Clearer {
  if (!line.url) return stubNotifier('FACTORY_NTFY_URL is not set')
  if (!line.token) return stubNotifier('NTFY_TOKEN is not set')
  return ntfyNotifier({ ...line, url: line.url, token: line.token })
}
