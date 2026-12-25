import type { ArtifactTextDue, SearchRow } from '../domains/checkpoints/ports.ts'
import { passageOf, searchableText, searchTerms, sentenceOf, wordCount } from '../domains/checkpoints/search.ts'
import { err, ok } from '../kernel/result.ts'
import type { CheckpointDeps, CheckpointResult } from './checkpoints.ts'

/** How many texts one pass stores: the old documents fill over some passes, the newest first. */
const TEXTS_PER_PASS = 50

/** At most this many hits an answer. */
export const SEARCH_LIMIT = 50

type TextDeps = CheckpointDeps & { productOf?: () => Promise<(repo: string) => string> }

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Stores the text of documents that have none for their newest revision. The blob is read outside any transaction, and each
 * text is stored in one of its own. A text that cannot be read or indexed is stored empty with the reason, so it never
 * blocks the pass; a database that did not answer stores nothing, and the next pass tries again.
 */
export async function fillArtifactTexts(deps: CheckpointDeps): Promise<CheckpointResult<number>> {
  const due = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.artifactTextsDue(TEXTS_PER_PASS)))
  if (!due.ok) return due
  for (const document of due.value) {
    const stored = await storeText(deps, document)
    if (!stored.ok) return stored
  }
  return ok(due.value.length)
}

async function storeText(deps: CheckpointDeps, document: ArtifactTextDue): Promise<CheckpointResult<void>> {
  const { artifactId, revision, title } = document
  const save = (body: string, failed: string | null, sentence = '') =>
    deps.uow.run(async ({ checkpoints }) => {
      await checkpoints.saveArtifactText({
        artifactId,
        revision,
        title,
        body,
        failed,
        sentence,
        words: wordCount(body),
      })
      return ok(undefined)
    })
  const content = await deps.blobs.get(document.blob)
  if (!content.ok) return save('', content.error.detail)
  try {
    return await save(searchableText(content.value, document.format), null, sentenceOf(content.value, document.format))
  } catch (error) {
    // the database refused this text (a tsvector over its limit), or the content is not what its format says
    const stored = await save('', messageOf(error))
    return stored.ok ? stored : err(stored.error)
  }
}

export interface SearchHit extends Omit<SearchRow, 'body' | 'textHit' | 'repo'> {
  product: string | null
  passage: string
}

/** `factory artifact search`: documents and comments by their text, each document once with its best comment. */
export async function searchArtifacts(
  deps: TextDeps,
  input: { query: string; retired: boolean; limit: number },
): Promise<CheckpointResult<SearchHit[]>> {
  const found = await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.searchArtifacts(input)))
  if (!found.ok) return found
  const productOf = await deps.productOf?.()
  const terms = searchTerms(input.query)
  return ok(
    found.value.map(({ body, textHit, repo, ...row }) => ({
      ...row,
      product: repo === null ? null : (productOf?.(repo) ?? repo),
      passage: passageOf(
        textHit || !row.comment ? body : [row.comment.quote, row.comment.comment, row.comment.answer ?? ''].join(' · '),
        terms,
      ),
    })),
  )
}
