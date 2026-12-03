import { Database } from 'bun:sqlite'
import { closeSync, mkdirSync, openSync, rmSync, writeSync } from 'node:fs'
import { dirname } from 'node:path'
import { ARCHIVE_SUFFIX } from '../../kernel/transcript-archive.ts'
import { compressFile } from './archive-files.ts'

/**
 * An OpenCode session database's messages (`session_message`) as JSONL at `to`, compressed: one row per line, `data`
 * unpacked. The database is only read and stays where it is. The format is OpenCode's: the factory stores and links.
 */
export async function exportOpenCode(from: string, to: string): Promise<void> {
  // ends in `.partial`: a crash's leftover is the tidy pass's to remove
  const plain = `${to.slice(0, -ARCHIVE_SUFFIX.length)}.partial`
  mkdirSync(dirname(to), { recursive: true })
  const database = new Database(from, { readonly: true })
  try {
    const out = openSync(plain, 'w', 0o600)
    try {
      const rows = database.query<{ data: string }, []>(
        'SELECT id, session_id, type, seq, time_created, data FROM session_message ORDER BY time_created, session_id, seq',
      )
      for (const row of rows.iterate())
        writeSync(out, `${JSON.stringify({ ...row, data: JSON.parse(row.data) as unknown })}\n`)
    } finally {
      closeSync(out)
    }
    await compressFile(plain, to)
  } finally {
    database.close()
    rmSync(plain, { force: true })
  }
}
