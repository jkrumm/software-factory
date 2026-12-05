/** Why a port could not do its work. A failing port answers with this, never a throw (`docs/architecture.md` says which classes of ports need no `Result`). */
export interface PortError {
  kind: 'timeout' | 'gone' | 'refused' | 'unreadable'
  detail: string
  /** when the caller that retries should ask again; absent: its own backoff */
  retryAfterMs?: number
}

export type Result<T, E = PortError> = { ok: true; value: T } | { ok: false; error: E }

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value })

export const err = <E>(error: E): Result<never, E> => ({ ok: false, error })

export const portError = (kind: PortError['kind'], detail: string): PortError => ({ kind, detail })
