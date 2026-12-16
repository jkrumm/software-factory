/**
 * The exit-code table, copied from agent-workflows (`packages/cli/src/exit.ts`). It is the contract every caller
 * branches on, shared by both CLIs: a code is never added or changed here alone.
 */
export const EXIT = {
  ok: 0,
  general: 1,
  usage: 2,
  auth: 3,
  not_found: 4,
  conflict: 5,
  confirmation_required: 6,
  network: 7,
  rate_limited: 8,
  contract_mismatch: 9,
  pending: 10,
} as const

export type ExitKind = keyof typeof EXIT
export type ErrorKind = Exclude<ExitKind, 'ok'>

export interface ErrorFields {
  code?: string | null
  hint?: string
  fix?: string
  details?: Record<string, unknown>
}

/** Every failure leaves through this: one JSON line on stderr and the kind's exit code. */
export class FactoryError extends Error {
  readonly code: string | null
  readonly hint: string
  /** a command line the caller can run as it is, or empty when none is known */
  readonly fix: string
  readonly details: Record<string, unknown>

  constructor(
    readonly kind: ErrorKind,
    message: string,
    fields: ErrorFields = {},
  ) {
    super(message)
    this.name = 'FactoryError'
    this.code = fields.code ?? null
    this.hint = fields.hint ?? ''
    this.fix = fields.fix ?? ''
    this.details = fields.details ?? {}
  }

  // fallow-ignore-next-line unused-class-member -- read in run.ts on a FactoryError narrowed from a union
  get exitCode(): number {
    return EXIT[this.kind]
  }

  /** The same error with a fix, when it has none: a fix already set by the place that knew best is kept. */
  withFix(fix: string): FactoryError {
    if (this.fix !== '' || fix === '') return this
    const { kind, code, message, hint, details } = this
    return new FactoryError(kind, message, { code, hint, fix, details })
  }

  // fallow-ignore-next-line unused-class-member -- called in run.ts on a FactoryError narrowed from a union
  toErrorLine(): string {
    const { kind, code, message, hint, fix, details } = this
    const shortMessage = cut(message, MESSAGE_HEAD)
    const shortHint = cut(hint, HINT_HEAD)
    const whole = {
      ...(shortMessage === message ? {} : { message }),
      ...(shortHint === hint ? {} : { hint }),
    }
    // whole keeps its keys first in details, and its text wins over a caller's detail of the same name
    const detailsOut = { ...whole, ...details, ...whole }
    return JSON.stringify({
      error: { kind, code, message: shortMessage, hint: shortHint, fix, details: detailsOut },
    })
  }
}

/**
 * Head sizes of an error line, agent-workflows' (packages/cli/src/exit.ts): an agent reads the first few hundred bytes of
 * an output, so kind, message and hint are kept inside them. A longer message or hint is cut there, and its whole text
 * moves into details.
 */
const MESSAGE_HEAD = 170
const HINT_HEAD = 150

/** Bytes a string takes inside a JSON string literal: multi-byte characters and escapes count in full. */
const escapedBytes = (text: string): number => new TextEncoder().encode(JSON.stringify(text)).length - 2

/** The text when it fits `max` bytes; else its longest prefix on a character boundary within `max - 3` bytes and `…`. */
const cut = (text: string, max: number): string => {
  if (escapedBytes(text) <= max) return text
  let out = ''
  let bytes = 0
  for (const char of text) {
    bytes += escapedBytes(char)
    if (bytes > max - 3) break
    out += char
  }
  return `${out}…`
}

export const usage = (message: string, hint = '', fix = '') => new FactoryError('usage', message, { hint, fix })

/** What a notice is about: an answer given despite a flaw in the call. */
export type NoticeKind = 'correction' | 'alias'

export interface Notice {
  kind: NoticeKind
  message: string
  /** the command line the caller should have written, or empty */
  fix: string
}

/** A notice is one JSON line on stderr beside an answer on stdout; the exit stays 0. */
export const noticeLine = (notice: Notice): string => JSON.stringify({ notice })

/** HTTP status → error kind, agw's table. */
export function kindForStatus(status: number): ErrorKind {
  if (status === 412) return 'contract_mismatch'
  if (status === 401 || status === 403) return 'auth'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 429) return 'rate_limited'
  if (status === 400 || status === 422) return 'usage'
  return 'general'
}
