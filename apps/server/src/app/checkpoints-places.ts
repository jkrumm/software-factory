import type { AnnotationRecord, CheckpointStore, RevisionRecord } from '../domains/checkpoints/ports.ts'
import type { Format } from '../domains/checkpoints/artifact.ts'
import { pathKey, type Doc, type Place, placeComment, readDoc, statedPlace } from '../domains/checkpoints/place.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { kindAttrs, reportLine } from '../kernel/telemetry.ts'
import type { CheckpointDeps, CheckpointError } from './checkpoints.ts'

/** The comments one pass places. */
const PASS_LIMIT = 100

/** The revisions a comment's place in `shown` is read from: its own, the shown one and every one between. */
export function revisionsFor(
  revisions: readonly RevisionRecord[],
  annotations: readonly AnnotationRecord[],
  shown: number,
): RevisionRecord[] {
  const first = Math.min(shown, ...annotations.map((annotation) => annotation.revision))
  const own = new Set(annotations.map((annotation) => annotation.revision))
  return revisions.filter(({ n }) => (n >= first && n <= shown) || own.has(n))
}

/** The revisions read and cut into text, by number. A revision that cannot be read is the answer's failure. */
export async function readDocs(
  deps: CheckpointDeps,
  format: Format,
  revisions: readonly RevisionRecord[],
  known?: { n: number; content: string },
): Promise<Result<Map<number, Doc>, PortError>> {
  const docs = new Map<number, Doc>()
  for (const revision of revisions) {
    if (known?.n === revision.n) {
      docs.set(revision.n, readDoc(known.content, format))
      continue
    }
    const content = await deps.blobs.get(revision.blob)
    if (!content.ok) return content
    docs.set(revision.n, readDoc(content.value, format))
  }
  return ok(docs)
}

export interface PlaceAnswer {
  /** the revision looked at, and the place to store; null: keep what is stored */
  revision: number
  place: Place | null
  notice: string | null
}

/** The heading of `path`, or its closest ancestor, that the document still has; else its first one. */
function nearestHeading(doc: Doc, path: string | null): string | undefined {
  const parts = path?.split(' > ') ?? []
  for (let depth = parts.length; depth > 0; depth -= 1) {
    const wanted = pathKey(parts.slice(0, depth).join(' > '))
    const heading = doc.headings.find((candidate) => pathKey(candidate.path) === wanted)
    if (heading) return heading.text
  }
  return doc.headings[0]?.text
}

/**
 * Where an answer's comment stands in the newest revision: the words the answerer states, else, on an applied one, what the
 * rules find. Stated words that are not in the text change nothing but a notice naming the nearest heading.
 */
export function answeredPlace(
  annotation: AnnotationRecord,
  docs: ReadonlyMap<number, Doc>,
  newest: number,
  answer: { disposition: string; now: string | null },
): PlaceAnswer {
  const ruled = answer.disposition === 'applied' ? placeComment(annotation, annotation.place, docs, newest).now : null
  const doc = docs.get(newest)
  if (answer.now === null || !doc) return { revision: newest, place: ruled, notice: null }
  const stated = statedPlace(doc, answer.now, annotation)
  if (stated) return { revision: newest, place: stated, notice: null }
  const path = ruled?.path ?? placeComment(annotation, annotation.place, docs, newest).now?.path ?? annotation.path
  const nearest = nearestHeading(doc, path)
  return {
    revision: newest,
    place: ruled,
    notice: `--now does not stand in revision ${newest}, so it is not kept as the place; ${nearest ? `the nearest heading is "${nearest}"` : 'the document has no heading'}`,
  }
}

/**
 * Places the comments of documents revised before a place was stored, `PASS_LIMIT` at a time: each is looked for once, up
 * to the newest revision, and what was found (or that nothing was) is stored. Answers how many it looked at.
 */
export async function placesPass(deps: CheckpointDeps): Promise<Result<number, CheckpointError | PortError>> {
  const found = await deps.uow.run(async ({ checkpoints }) => {
    const annotations = await checkpoints.unplacedAnnotations(PASS_LIMIT)
    const ids = [...new Set(annotations.map((annotation) => annotation.artifactId))]
    return ok(await Promise.all(ids.map((id) => documentOf(checkpoints, id, annotations))))
  })
  if (!found.ok) return found
  let looked = 0
  let failure: PortError | null = null
  for (const document of found.value) {
    if (!document) continue
    const { id, format, revisions, newest, annotations } = document
    const docs = await readDocs(deps, format, revisionsFor(revisions, annotations, newest))
    if (!docs.ok) {
      failure = docs.error
      reportLine(
        'error',
        `checkpoints: the comments of ${id} could not be placed: ${JSON.stringify(docs.error)}`,
        'checkpoints.places_failed',
        { ref: id, ...kindAttrs(docs.error) },
      )
      continue
    }
    const stored = await deps.uow.run(async ({ checkpoints }) => {
      for (const annotation of annotations) {
        const { now } = placeComment(annotation, null, docs.value, newest)
        await checkpoints.placeUnplaced(annotation.id, newest, now)
      }
      return ok(null)
    })
    if (!stored.ok) return stored
    looked += annotations.length
  }
  return failure ? { ok: false, error: failure } : ok(looked)
}

async function documentOf(checkpoints: CheckpointStore, id: AnnotationRecord['artifactId'], all: AnnotationRecord[]) {
  const artifact = await checkpoints.artifact(id)
  const revisions = await checkpoints.revisions(id)
  const newest = revisions.at(-1)?.n
  if (!artifact || newest === undefined) return null
  return {
    id,
    newest,
    format: artifact.format,
    revisions,
    annotations: all.filter((annotation) => annotation.artifactId === id),
  }
}
