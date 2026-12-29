import type { ThreadShownView } from '@software-factory/contract'
import { ARTIFACT_FORMATS } from '@software-factory/contract'
import type { SQL } from 'bun'
import * as z from 'zod'
import { cut, firstSentence } from './plain.ts'
import { type KeptPicture, shipShown } from './ship-shown.ts'
import { namedChange } from './short-name.ts'

/**
 * The cards of a chat's messages (`card`), read as they are when the chat is: the title, a document's first line and
 * reading time, a ship's picture and whether it was tried live. Nothing is copied into the message.
 */

const LINE_MAX = 160

const DocumentRow = z.object({
  id: z.string(),
  title: z.string(),
  retired: z.boolean(),
  format: z.enum(ARTIFACT_FORMATS).nullable(),
  sentence: z.string().nullable(),
  words: z.number().int().nullable(),
})
const ShippedRow = z.object({
  id: z.string(),
  title: z.string().nullable(),
  name: z.string().nullable(),
  repo: z.string(),
  payload: z.unknown(),
})

const gone = (ref: string): ThreadShownView => ({
  ref,
  title: null,
  line: null,
  minutes: null,
  tried: null,
  picture: false,
})

/**
 * A document's card reads what the library stored of its newest revision (`artifact_texts`): the first paragraph and the
 * words. A view is figures, not prose, and a document not yet read has its title alone.
 */
async function documents(sql: SQL, ids: readonly string[], minutesOf: (words: number) => number) {
  if (ids.length === 0) return []
  const rows: unknown[] = await sql`
    SELECT a.id, a.title, a.retired_at IS NOT NULL AS retired, a.format, t.sentence, t.words
    FROM factory.artifacts a LEFT JOIN factory.artifact_texts t ON t.artifact_id = a.id
    WHERE a.id IN ${sql(ids)}`
  return rows.map((raw): ThreadShownView => {
    const row = DocumentRow.parse(raw)
    if (row.retired) return gone(row.id)
    const prose = row.format !== 'view'
    return {
      ...gone(row.id),
      title: row.title,
      line: prose && row.sentence ? cut(firstSentence(row.sentence, LINE_MAX), LINE_MAX) : null,
      minutes: prose && row.words ? minutesOf(row.words) : null,
    }
  })
}

async function shipped(sql: SQL, ids: readonly string[], keptPicture: KeptPicture | undefined) {
  if (ids.length === 0) return []
  // the newest ship that carries a picture answers, else the newest one
  const rows: unknown[] = await sql`
    SELECT DISTINCT ON (e.issue_id) e.issue_id AS id, i.title, i.name, i.repo, e.payload
    FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.issue_id IN ${sql(ids)} AND e.kind = 'shipped' AND e.result = 'applied'
    ORDER BY e.issue_id, (coalesce(e.payload->>'picture', '') <> '') DESC, e.version DESC`
  return Promise.all(
    rows.map(async (raw): Promise<ThreadShownView> => {
      const row = ShippedRow.parse(raw)
      const shown = await shipShown(row.payload, keptPicture)
      return {
        ...gone(row.id),
        ...namedChange(row.name, row.title ?? row.id, row.repo),
        tried: shown.tried,
        picture: shown.picture,
      }
    }),
  )
}

/** A card for every ref asked for: one with no title is no longer there. */
export async function readShownCards(
  sql: SQL,
  refs: readonly string[],
  /** the library's own reading time (`minutesOf`), and whether a picture is still kept */
  stores: { minutesOf: (words: number) => number; keptPicture?: KeptPicture | undefined },
): Promise<ReadonlyMap<string, ThreadShownView>> {
  const found = await Promise.all([
    documents(
      sql,
      refs.filter((ref) => ref.startsWith('artifact_')),
      stores.minutesOf,
    ),
    shipped(
      sql,
      refs.filter((ref) => ref.startsWith('issue_')),
      stores.keptPicture,
    ),
  ])
  const cards = new Map(found.flat().map((card) => [card.ref, card]))
  return new Map(refs.map((ref) => [ref, cards.get(ref) ?? gone(ref)]))
}
