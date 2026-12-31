import type { SQL } from 'bun'
import { turns } from '../kernel/turns.ts'

/**
 * The connections of the pool (8, `adapters/postgres/connection.ts`) the reads on `stoppingSql` may hold together. One
 * planning context asks 15 queries side by side, so without this four of them hold every connection and a loop waits.
 */
const connections = turns({ atOnce: 4 })

/** A transaction such a read opens through the unit of work (the projects with their plans), counted among the same four. */
export const onReadConnection = <T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> =>
  connections.take(work, signal)

/**
 * The pool as one computed read may use it: a query or a transaction waits for one of the `connections`, and once
 * `signal` has aborted (every caller left) the next query is not sent; it rejects with the signal's reason.
 */
export function stoppingSql(sql: SQL, signal: AbortSignal): SQL {
  return stopping(sql, signal, true)
}

type Fn = (...args: unknown[]) => unknown

/** `pool`: not inside a transaction, so each query takes a connection of its own. */
function stopping(sql: SQL, signal: AbortSignal, pool: boolean): SQL {
  const ended = () => {
    const rejected = Promise.reject(signal.reason)
    // a fragment is never awaited itself, only the query it is part of
    rejected.catch(() => {})
    return rejected
  }
  /** Bun sends a query when it is awaited and never sends a fragment, so the wait for a connection goes there. */
  const queued = (query: unknown): unknown => {
    if (!pool || !(query instanceof Promise)) return query
    const send = query.then.bind(query)
    // oxlint-disable-next-line unicorn/no-thenable -- the query is a promise already; only when it is sent changes
    query.then = (resolved, rejected) =>
      connections
        .take(() => new Promise<unknown>((resolve, reject) => void send(resolve, reject)), signal)
        .then(resolved, rejected)
    return query
  }
  return new Proxy(sql, {
    apply: (target, _self, args: unknown[]) =>
      signal.aborted ? ended() : queued(Reflect.apply(target as unknown as Fn, undefined, args)),
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name)
      if (typeof value !== 'function') return value
      const call: Fn = (...args) => Reflect.apply(value as Fn, target, args)
      if (name === 'unsafe') return (...args: unknown[]) => (signal.aborted ? ended() : queued(call(...args)))
      if (name !== 'begin' && name !== 'savepoint') return call
      return (...args: unknown[]) => {
        if (signal.aborted) return ended()
        const inside = args.map((arg) =>
          typeof arg === 'function' ? (tx: SQL) => (arg as Fn)(stopping(tx, signal, false)) : arg,
        )
        const open = () => call(...inside) as Promise<unknown>
        return pool ? connections.take(open, signal) : open()
      }
    },
  })
}

/**
 * Runs `fn` in a read-only transaction whose statements may take `timeoutMs` each, so a slow query over a table another
 * component owns ends in an error the caller turns into "unmeasured" instead of holding a connection. The one place in
 * `read/` that opens a transaction (`scripts/boundaries.ts`). Inside a transaction already (a caller's) it opens a
 * savepoint, so a timeout or an error undoes only this work.
 */
export function boundedRead<T>(sql: SQL, timeoutMs: number, fn: (tx: SQL) => Promise<T>): Promise<T> {
  const run = async (tx: SQL): Promise<T> => {
    const rows: { previous: string }[] = await tx`SELECT current_setting('statement_timeout') AS previous`
    const previous = rows[0]?.previous
    if (previous === undefined) throw new Error('statement_timeout cannot be read')
    await tx`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`
    const value = await fn(tx)
    // SET LOCAL outlives a released savepoint: a caller's later statements keep this limit unless it is put back
    await tx`SELECT set_config('statement_timeout', ${previous}, true)`
    return value
  }
  const outer = sql as unknown as {
    begin?: (mode: string, f: (tx: SQL) => Promise<T>) => Promise<T>
    savepoint?: (f: (tx: SQL) => Promise<T>) => Promise<T>
  }
  // a transaction has a `begin` too, and it throws: inside one, only the savepoint opens
  if (typeof outer.savepoint === 'function') return outer.savepoint(run)
  if (typeof outer.begin === 'function') return outer.begin('read only', run)
  throw new Error('boundedRead needs a pool or a transaction')
}
