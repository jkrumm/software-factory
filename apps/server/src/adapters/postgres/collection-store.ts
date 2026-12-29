import type { CollectionStore, CollectionRecord, CollectionStats } from '../../domains/checkpoints/ports.ts'
import type { SQL } from 'bun'
import * as z from 'zod'
import type { Key } from '../../kernel/keys.ts'
import type { ArtifactId, CollectionId } from '../../domains/checkpoints/artifact.ts'
import type { ChangeFact } from '../../domains/checkpoints/seen.ts'

const CollectionRow = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  repo: z.string(),
  lead_artifact_id: z.string().nullable(),
  pinned_at: z.date().nullable(),
  created_at: z.date(),
})

const emptyStats = (): CollectionStats => ({
  members: [],
  lastChange: null,
  openComments: 0,
  revisionCount: 0,
  latestRevisionAt: null,
  addresses: [],
  seen: null,
  changes: [],
})

const collectionOf = (raw: unknown): CollectionRecord => {
  const row = CollectionRow.parse(raw)
  return {
    id: row.id as CollectionId,
    key: row.key as Key,
    title: row.title,
    repo: row.repo,
    leadArtifactId: row.lead_artifact_id as ArtifactId | null,
    pinnedAt: row.pinned_at,
    createdAt: row.created_at,
  }
}

/**
 * The owner's mark on each collection and what is newer than it: pages added since, and revisions and replies on pages
 * that already stood at the mark (a page added since is one change, not several).
 */
async function addSeen(
  tx: SQL,
  stats: Map<CollectionId, CollectionStats>,
  ids: readonly CollectionId[],
): Promise<void> {
  const marks: { subject_id: string; seen_at: Date }[] = await tx`
    SELECT subject_id, seen_at FROM factory.artifact_standing WHERE subject_id IN ${tx([...ids] as string[])}`
  if (marks.length === 0) return
  const marked = tx(marks.map((m) => m.subject_id))
  for (const mark of marks) {
    const entry = stats.get(mark.subject_id as CollectionId)
    if (entry) entry.seen = { revision: null, at: mark.seen_at }
  }
  const pages: { collection_id: string; title: string; at: Date }[] = await tx`
    SELECT a.collection_id, a.title, a.created_at AS at
    FROM factory.artifacts a JOIN factory.artifact_seen s ON s.subject_id = a.collection_id
    WHERE a.collection_id IN ${marked} AND a.retired_at IS NULL AND a.created_at > s.seen_at`
  const revised: { collection_id: string; title: string; n: number; note: string | null; at: Date }[] = await tx`
    SELECT a.collection_id, a.title, r.n, r.note, r.created_at AS at
    FROM factory.artifacts a
    JOIN factory.artifact_seen s ON s.subject_id = a.collection_id
    JOIN factory.artifact_revisions r ON r.artifact_id = a.id
    WHERE a.collection_id IN ${marked} AND a.retired_at IS NULL AND a.created_at <= s.seen_at AND r.created_at > s.seen_at`
  const replied: {
    collection_id: string
    title: string
    quote: string
    disposition: string
    disposition_note: string | null
    at: Date
  }[] = await tx`
    SELECT a.collection_id, a.title, n.quote, n.disposition, n.disposition_note, n.disposed_at AS at
    FROM factory.artifacts a
    JOIN factory.artifact_seen s ON s.subject_id = a.collection_id
    JOIN factory.annotations n ON n.artifact_id = a.id
    WHERE a.collection_id IN ${marked} AND a.retired_at IS NULL AND a.created_at <= s.seen_at
      AND n.author = 'owner' AND n.disposition IS NOT NULL AND n.disposed_at > s.seen_at`
  const push = (collection: string, fact: ChangeFact) => stats.get(collection as CollectionId)?.changes.push(fact)
  for (const row of pages) push(row.collection_id, { kind: 'page', title: row.title, at: row.at })
  for (const row of revised) {
    push(row.collection_id, { kind: 'revised', n: row.n, note: row.note, at: row.at, title: row.title })
  }
  for (const row of replied) {
    push(row.collection_id, {
      kind: 'reply',
      quote: row.quote,
      disposition: row.disposition,
      note: row.disposition_note,
      at: row.at,
      title: row.title,
    })
  }
  for (const entry of stats.values()) entry.changes.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0))
}

export function postgresCollectionStore(tx: SQL): CollectionStore {
  return {
    async insertCollection(c) {
      const rows: unknown[] = await tx`
        INSERT INTO factory.artifact_collections (id, key, title, repo, lead_artifact_id, pinned_at, created_at)
        VALUES (${c.id}, ${c.key}, ${c.title}, ${c.repo}, ${c.leadArtifactId}, ${c.pinnedAt}, ${c.createdAt})
        ON CONFLICT DO NOTHING
        RETURNING id`
      return rows.length === 1
    },

    async collection(id) {
      const [row] = await tx`SELECT * FROM factory.artifact_collections WHERE id = ${id}`
      return row ? collectionOf(row) : null
    },

    async collectionByKey(key) {
      const [row] = await tx`SELECT * FROM factory.artifact_collections WHERE key = ${key}`
      return row ? collectionOf(row) : null
    },

    async collections() {
      const rows: unknown[] = await tx`
        SELECT * FROM factory.artifact_collections ORDER BY (pinned_at IS NULL), pinned_at DESC, created_at DESC, id DESC`
      return rows.map(collectionOf)
    },

    async updateCollection(id, change) {
      await tx`
        UPDATE factory.artifact_collections SET
          title = COALESCE(${change.title ?? null}, title),
          lead_artifact_id = CASE WHEN ${change.leadArtifactId !== undefined} THEN ${change.leadArtifactId ?? null} ELSE lead_artifact_id END
        WHERE id = ${id}`
    },

    async setCollectionPin(id, at) {
      const rows: unknown[] = await tx`
        UPDATE factory.artifact_collections SET pinned_at = ${at}
        WHERE id = ${id} AND (pinned_at IS NULL) <> (${at}::timestamptz IS NULL)
        RETURNING id`
      return rows.length === 1
    },

    async setArtifactCollection(artifact, collection, from) {
      const rows: unknown[] = await tx`
        UPDATE factory.artifacts SET collection_id = ${collection}
        WHERE id = ${artifact} AND collection_id IS NOT DISTINCT FROM ${from}
        RETURNING id`
      return rows.length === 1
    },

    async collectionStats(ids) {
      const stats = new Map<CollectionId, CollectionStats>(ids.map((id) => [id, emptyStats()]))
      if (ids.length === 0) return stats
      const rows: {
        collection_id: string
        artifact_id: string
        issue_id: string | null
        kind: string
        last_at: Date
        open_comments: number
        asks: boolean
        revision_count: number
        latest_revision_at: Date | null
      }[] = await tx`
        SELECT a.collection_id, a.id AS artifact_id, a.issue_id, a.kind,
          (a.comments_by IS NOT NULL OR EXISTS
            (SELECT 1 FROM factory.annotations n WHERE n.artifact_id = a.id AND n.author = 'owner')) AS asks,
          (SELECT count(*)::int FROM factory.artifact_revisions r WHERE r.artifact_id = a.id) AS revision_count,
          (SELECT max(r.created_at) FROM factory.artifact_revisions r WHERE r.artifact_id = a.id) AS latest_revision_at,
          GREATEST(a.created_at,
            COALESCE((SELECT max(r.created_at) FROM factory.artifact_revisions r WHERE r.artifact_id = a.id), a.created_at),
            COALESCE((SELECT max(n.at) FROM factory.annotations n WHERE n.artifact_id = a.id), a.created_at),
            COALESCE((SELECT max(v.at) FROM factory.verdicts v WHERE v.artifact_id = a.id), a.created_at)) AS last_at,
          (SELECT count(*)::int FROM factory.annotations n
            WHERE n.artifact_id = a.id AND n.author = 'owner' AND n.disposition IS NULL) AS open_comments
        FROM factory.artifacts a
        WHERE a.collection_id IN ${tx([...ids] as string[])} AND a.retired_at IS NULL
        ORDER BY a.created_at, a.id`
      for (const row of rows) {
        const entry = stats.get(row.collection_id as CollectionId)
        if (!entry) continue
        entry.members.push(row.artifact_id as ArtifactId)
        entry.openComments += row.open_comments
        entry.revisionCount += row.revision_count
        entry.addresses.push({ issueId: row.issue_id, kind: row.kind, retiredAt: null, asks: row.asks })
        if (row.latest_revision_at && (!entry.latestRevisionAt || row.latest_revision_at > entry.latestRevisionAt)) {
          entry.latestRevisionAt = row.latest_revision_at
        }
        if (!entry.lastChange || row.last_at > entry.lastChange) entry.lastChange = row.last_at
      }
      await addSeen(tx, stats, ids)
      return stats
    },

    // A Report that asks for comments and he has never opened gets no mark here: a collection's page lists it without
    // showing it, and its mark is what ends the ask and lets its author take the defaults.
    async markCollectionUnread(id, at) {
      await tx`
        INSERT INTO factory.marked_new (subject_id, marked_by, at)
        SELECT subject, ${id}, ${at} FROM (
          SELECT ${id}::text AS subject
          UNION SELECT a.id FROM factory.artifacts a WHERE a.collection_id = ${id}) marked
        ON CONFLICT DO NOTHING`
    },

    async unmarkCollectionUnread(id) {
      await tx`DELETE FROM factory.marked_new WHERE marked_by = ${id}`
    },

    async markCollectionSeen(id, at) {
      await tx`
        DELETE FROM factory.marked_new
        WHERE subject_id = ${id} OR subject_id IN (SELECT a.id FROM factory.artifacts a WHERE a.collection_id = ${id})`
      await tx`
        INSERT INTO factory.artifact_seen (subject_id, kind, revision_seen, seen_at)
        VALUES (${id}, 'collection', NULL, ${at})
        ON CONFLICT (subject_id) DO UPDATE SET seen_at = GREATEST(factory.artifact_seen.seen_at, EXCLUDED.seen_at)`
      await tx`
        INSERT INTO factory.artifact_seen (subject_id, kind, revision_seen, seen_at)
        SELECT a.id, 'artifact', latest.n, ${at}
        FROM factory.artifacts a
        CROSS JOIN LATERAL (SELECT max(r.n) AS n FROM factory.artifact_revisions r WHERE r.artifact_id = a.id) latest
        WHERE a.collection_id = ${id} AND a.retired_at IS NULL AND latest.n IS NOT NULL
          AND (a.comments_by IS NULL OR EXISTS (SELECT 1 FROM factory.artifact_seen s WHERE s.subject_id = a.id))
        ON CONFLICT (subject_id) DO UPDATE SET
          revision_seen = GREATEST(factory.artifact_seen.revision_seen, EXCLUDED.revision_seen),
          seen_at = GREATEST(factory.artifact_seen.seen_at, EXCLUDED.seen_at),
          relayed_by = NULL`
    },
  }
}
