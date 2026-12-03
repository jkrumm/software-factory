import type { SQL } from 'bun'
import type { EndeavourWordsStore } from '../../app/endeavour-words.ts'

export function postgresEndeavourWordsStore(tx: SQL): EndeavourWordsStore {
  return {
    async save(entries) {
      for (const entry of entries) {
        await tx`
          INSERT INTO factory.endeavour_words (id, figures_sha, words, written_at)
          VALUES (${entry.id}, ${entry.sha}, ${entry.words}, ${entry.at})
          ON CONFLICT (id) DO UPDATE
          SET figures_sha = EXCLUDED.figures_sha, words = EXCLUDED.words, written_at = EXCLUDED.written_at`
      }
    },
  }
}
