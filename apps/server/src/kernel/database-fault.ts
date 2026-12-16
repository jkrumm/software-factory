/**
 * What a database error means for a caller, read by shape (no import of `bun`): a server error carries its SQLSTATE in
 * `errno`, a lost connection only Bun's `code`. `timeout` and `gone` are worth a retry; null is a bug of ours (a
 * constraint, a syntax error) or no database error at all.
 */
export type DatabaseFault = 'timeout' | 'gone'

/** 57014: statement_timeout or a cancel; 55P03: lock_timeout; 40P01: deadlock. */
const TIMEOUT_STATES: ReadonlySet<string> = new Set(['57014', '55P03', '40P01'])

/** 57P01: the server is shutting the session down. */
const GONE_STATES: ReadonlySet<string> = new Set(['57P01'])

const GONE_CODES: ReadonlySet<string> = new Set([
  'ERR_POSTGRES_CONNECTION_CLOSED',
  'ERR_POSTGRES_CONNECTION_REFUSED',
  'ERR_POSTGRES_CONNECTION_FAILED',
  'ERR_POSTGRES_CONNECTION_TIMEOUT',
  'ERR_POSTGRES_IDLE_TIMEOUT',
  'ERR_POSTGRES_LIFETIME_TIMEOUT',
  'ERR_POSTGRES_QUERY_CANCELLED',
])

export function databaseFault(error: unknown): DatabaseFault | null {
  if (typeof error !== 'object' || error === null) return null
  const { errno, code } = error as { errno?: unknown; code?: unknown }
  if (typeof errno === 'string') {
    if (TIMEOUT_STATES.has(errno)) return 'timeout'
    if (GONE_STATES.has(errno)) return 'gone'
  }
  return typeof code === 'string' && GONE_CODES.has(code) ? 'gone' : null
}
