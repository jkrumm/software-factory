import { WORK_KINDS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { type StoredEntry, StoryState, type StoryStore } from '../../domains/leads/story.ts'

const Row = z.object({
  n: z.coerce.number().int(),
  key: z.string(),
  kind: z.enum(['sentence', 'stretch', 'helper', 'compaction']),
  from_at: z.date(),
  to_at: z.date(),
  text: z.string().nullable(),
  work: z.enum(WORK_KINDS).nullable(),
  count: z.number().int(),
  names: z.array(z.string()),
  names_cut: z.boolean(),
  parent: z.string().nullable(),
})

function entryOf(raw: unknown): StoredEntry {
  const { from_at, to_at, names_cut, ...row } = Row.parse(raw)
  return { ...row, from: from_at, to: to_at, namesCut: names_cut }
}

const CursorRow = z.object({ file: z.string(), read_to: z.coerce.number().int(), state: z.unknown() })

/** The stories of the sessions and how far their files are read, on one transaction's connection. */
export function postgresStoryStore(tx: SQL): StoryStore {
  return {
    async add({ name, issue }, entries) {
      let added = 0
      for (const e of entries) {
        const rows: unknown[] = await tx`
          INSERT INTO factory.session_story
            (session, issue_id, key, kind, from_at, to_at, text, work, count, names, names_cut, parent)
          VALUES (${name}, ${issue}, ${e.key}, ${e.kind}, ${e.from}, ${e.to}, ${e.text}, ${e.work}, ${e.count},
            ${tx.array(e.names, 'TEXT')}, ${e.namesCut}, ${e.parent})
          ON CONFLICT (session, key) DO NOTHING RETURNING n`
        added += rows.length
      }
      return added
    },

    async entries(session, { after, limit }) {
      const rows: unknown[] =
        after === null
          ? await tx`SELECT * FROM factory.session_story WHERE session = ${session} ORDER BY n DESC LIMIT ${limit + 1}`
          : await tx`
              SELECT * FROM factory.session_story WHERE session = ${session} AND n > ${after} ORDER BY n LIMIT ${limit + 1}`
      const page = rows.slice(0, limit).map(entryOf)
      return { entries: after === null ? page.toReversed() : page, more: rows.length > limit }
    },

    async lastSentence(session) {
      const rows: unknown[] = await tx`
        -- n + 0 keeps the planner on (session, n): in order of n alone it walks the whole table backwards by its key
        SELECT * FROM factory.session_story WHERE session = ${session} AND kind = 'sentence' ORDER BY n + 0 DESC LIMIT 1`
      return rows[0] === undefined ? null : entryOf(rows[0])
    },

    async cursor(session) {
      const rows: unknown[] = await tx`
        SELECT file, read_to, state FROM factory.session_story_cursors WHERE session = ${session}`
      if (rows[0] === undefined) return null
      const row = CursorRow.parse(rows[0])
      const state = StoryState.safeParse(typeof row.state === 'string' ? JSON.parse(row.state) : row.state)
      return state.success ? { file: row.file, readTo: row.read_to, state: state.data } : null
    },

    async saveCursor(session, { file, readTo, state }) {
      await tx`
        INSERT INTO factory.session_story_cursors (session, file, read_to, state)
        VALUES (${session}, ${file}, ${readTo}, ${JSON.stringify(state)}::text::jsonb)
        ON CONFLICT (session) DO UPDATE SET file = EXCLUDED.file, read_to = EXCLUDED.read_to, state = EXCLUDED.state`
    },

    async dropCursor(session) {
      await tx`DELETE FROM factory.session_story_cursors WHERE session = ${session}`
    },

    async prune({ leads, chats }) {
      const ofLeads: unknown[] = await tx`
        DELETE FROM factory.session_story s USING (
          SELECT i.id FROM (SELECT DISTINCT issue_id AS id FROM factory.session_story) told
          JOIN factory.issues i USING (id)
          WHERE i.state = 'closed' AND (SELECT max(e.at) FROM factory.issue_events e
              WHERE e.issue_id = i.id AND e.result = 'applied' AND e.to_state = 'closed') < ${leads}
        ) old WHERE s.issue_id = old.id RETURNING s.n`
      const ofChats: unknown[] = await tx`
        DELETE FROM factory.session_story WHERE issue_id IS NULL AND to_at < ${chats} RETURNING n`
      return ofLeads.length + ofChats.length
    },
  }
}
