import type { SQL } from 'bun'
import type { ArtifactId, ArtifactKind, Disposition, Format } from '../../domains/checkpoints/artifact.ts'
import type { CheckpointStore } from '../../domains/checkpoints/ports.ts'
import type { IssueId } from '../../kernel/ids.ts'

/** The text of each document and the search over it (`factory.artifact_texts`), a part of the checkpoint store. */
export function artifactTextStore(
  tx: SQL,
): Pick<CheckpointStore, 'artifactTextsDue' | 'saveArtifactText' | 'searchArtifacts'> {
  return {
    async artifactTextsDue(limit) {
      const rows: { id: string; title: string; format: Format; n: number; blob: string }[] = await tx`
        SELECT a.id, a.title, a.format, r.n, r.blob
        FROM factory.artifacts a
        CROSS JOIN LATERAL (SELECT r.n, r.blob FROM factory.artifact_revisions r
          WHERE r.artifact_id = a.id ORDER BY r.n DESC LIMIT 1) r
        LEFT JOIN factory.artifact_texts t ON t.artifact_id = a.id
        WHERE t.artifact_id IS NULL OR t.revision < r.n OR t.title <> a.title
        ORDER BY a.created_at DESC, a.id DESC LIMIT ${limit}`
      return rows.map((row) => ({
        artifactId: row.id as ArtifactId,
        title: row.title,
        format: row.format,
        revision: row.n,
        blob: row.blob,
      }))
    },

    async saveArtifactText(text) {
      await tx`
        INSERT INTO factory.artifact_texts (artifact_id, revision, title, body, failed, tsv)
        VALUES (${text.artifactId}, ${text.revision}, ${text.title}, ${text.body}, ${text.failed},
          setweight(to_tsvector('simple', ${text.title}::text), 'A') || setweight(to_tsvector('simple', ${text.body}::text), 'D'))
        ON CONFLICT (artifact_id) DO UPDATE SET revision = EXCLUDED.revision, title = EXCLUDED.title,
          body = EXCLUDED.body, failed = EXCLUDED.failed, tsv = EXCLUDED.tsv
        WHERE factory.artifact_texts.revision <= EXCLUDED.revision`
    },

    async searchArtifacts({ query, retired, limit }) {
      const rows: {
        id: string
        title: string
        kind: ArtifactKind
        issue_id: string | null
        repo: string | null
        created_at: Date
        retired: boolean
        body: string | null
        text_hit: boolean
        comment_id: string | null
        revision: number | null
        quote: string | null
        path: string | null
        author: 'owner' | 'lead' | null
        comment: string | null
        disposition: Disposition | null
        disposition_note: string | null
      }[] = await tx`
        WITH asked AS (SELECT websearch_to_tsquery('simple', ${query}::text) AS q),
        texts AS (
          SELECT t.artifact_id, ts_rank(t.tsv, asked.q, 1) AS rank
          FROM factory.artifact_texts t CROSS JOIN asked WHERE t.tsv @@ asked.q),
        comments AS (
          SELECT DISTINCT ON (n.artifact_id) n.artifact_id, n.id, n.revision, n.quote, n.path, n.author, n.comment,
            n.disposition, n.disposition_note, ts_rank(v.tsv, asked.q, 1) AS rank
          FROM factory.annotations n CROSS JOIN asked
          CROSS JOIN LATERAL (SELECT to_tsvector('simple', concat_ws(' ', n.quote, n.comment, n.disposition_note)) AS tsv) v
          WHERE v.tsv @@ asked.q
          ORDER BY n.artifact_id, rank DESC, n.at DESC, n.id),
        hits AS (
          SELECT a.id, a.title, a.kind, a.issue_id, a.created_at, a.retired_at IS NOT NULL AS retired,
            COALESCE(a.repo, (SELECT i.repo FROM factory.issues i WHERE i.id = a.issue_id)) AS repo,
            -- a title hit is none when the document's text rules it out (a minus word in the body)
            to_tsvector('simple', a.title) @@ asked.q AND (x.artifact_id IS NOT NULL OR t.artifact_id IS NULL) AS title_hit,
            x.artifact_id IS NOT NULL AS indexed_hit,
            GREATEST(COALESCE(x.rank, 0), COALESCE(c.rank, 0))
              * CASE WHEN s.opened_at IS NULL THEN 1 ELSE 2 END AS score,
            t.body, c.id AS comment_id, c.revision, c.quote, c.path, c.author, c.comment, c.disposition, c.disposition_note
          FROM factory.artifacts a CROSS JOIN asked
          LEFT JOIN factory.artifact_texts t ON t.artifact_id = a.id
          LEFT JOIN texts x ON x.artifact_id = a.id
          LEFT JOIN comments c ON c.artifact_id = a.id
          LEFT JOIN factory.artifact_seen s ON s.subject_id = a.id
          WHERE ${retired}::boolean OR a.retired_at IS NULL)
        SELECT hits.*, title_hit OR indexed_hit AS text_hit FROM hits
        WHERE title_hit OR indexed_hit OR comment_id IS NOT NULL
        ORDER BY title_hit DESC, score DESC, created_at DESC, id DESC
        LIMIT ${limit}`
      return rows.map((row) => ({
        id: row.id as ArtifactId,
        title: row.title,
        kind: row.kind,
        issueId: row.issue_id as IssueId | null,
        repo: row.repo,
        createdAt: row.created_at,
        retired: row.retired,
        body: row.body ?? '',
        textHit: row.text_hit,
        comment:
          row.comment_id === null
            ? null
            : {
                id: row.comment_id,
                revision: row.revision ?? 1,
                quote: row.quote ?? '',
                path: row.path,
                author: row.author ?? 'owner',
                comment: row.comment ?? '',
                disposition: row.disposition,
                answer: row.disposition_note,
              },
      }))
    },
  }
}
