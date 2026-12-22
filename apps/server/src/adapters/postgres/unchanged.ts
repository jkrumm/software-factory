import type { SQL } from 'bun'

/**
 * Keeps the last answer of a whole-table read for as long as no row of the table was written: the stamp is the server, the
 * database, the row count and a hash of every row's `xmin` and `ctid`, which each write changes whoever writes and whatever the
 * clock says. The answer is shared, so no reader may change it. For a small table (thousands of rows): the stamp reads it all.
 */
const stampOf = (table: string): string => `
  SELECT concat_ws('|', pg_postmaster_start_time(), current_database(), count(*), sum(hashtextextended(xmin::text || ctid::text, 0))) AS stamp FROM ${table}`

/**
 * The cheap form for an append-only ledger too large to hash: one answer per `key` is kept while the table's newest `id`
 * and the caller's `stamp` (whatever else the read depends on, such as the minute) are the same.
 */
export function whileNoNewRow<T>(
  table: string,
): (tx: SQL, key: string, stamp: string, read: () => Promise<T>) => Promise<T> {
  const kept = new Map<string, { stamp: string; value: T }>()
  return async (tx, key, stamp, read) => {
    const [row]: { newest: string | null }[] = await tx.unsafe(`SELECT max(id)::text AS newest FROM ${table}`)
    const now = `${row?.newest ?? ''}|${stamp}`
    const hit = kept.get(key)
    if (hit?.stamp === now) return hit.value
    const value = await read()
    kept.set(key, { stamp: now, value })
    return value
  }
}

export function whileUnchanged<T>(table: string, read: (tx: SQL) => Promise<T>): (tx: SQL) => Promise<T> {
  const stampSql = stampOf(table)
  let kept: { stamp: string; value: T } | null = null
  return async (tx) => {
    // taken before the read: a row written between the two is read now and read again next time
    const [row]: { stamp: string }[] = await tx.unsafe(stampSql)
    const stamp = row?.stamp ?? ''
    if (kept?.stamp === stamp) return kept.value
    const value = await read(tx)
    kept = { stamp, value }
    return value
  }
}
