import type { MarkAnnotationBody } from '@software-factory/contract'
import { markKey, stateOf, type MarkRecord, type MarkSession } from '../domains/marks/mark.ts'
import type { MarkStore } from '../domains/marks/ports.ts'
import type { PlanningStore } from '../domains/planning/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import type { IdSource } from '../kernel/ids.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** How many closed marks a page's answers list holds. */
const ANSWERS_LIMIT = 50

export interface MarksWireDeps {
  uow: UnitOfWork<{ marks: MarkStore; planning: Pick<PlanningStore, 'projects'> }>
  clock: Clock
  ids: IdSource
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

function componentsOf(named: MarkAnnotationBody['reactComponents']): string[] {
  if (Array.isArray(named)) return named
  return [...(named ?? '').matchAll(/<([^<>]+)>/g)].flatMap((match) => (match[1] ? [match[1]] : []))
}

/** The client's time of a stored mark's annotation, as its key reads it. */
function clientAtOf(payload: unknown): number {
  const at = (payload as { timestamp?: unknown } | null)?.timestamp
  return typeof at === 'number' ? at : 0
}

/**
 * What the toolbar on a page asks of the marks' record (plan marks D3, D4). A session or a mark is answered only under its
 * own repo: under another one it is none.
 */
export function marksWire({ uow, clock, ids }: MarksWireDeps) {
  type Stores = Parameters<Parameters<typeof uow.run>[0]>[0]
  const run = <T>(work: (stores: Stores) => Promise<T>): Promise<Result<T, PortError>> =>
    uow.run(async (stores) => ok(await work(stores)))

  const sessionOf = async (marks: MarkStore, repo: string, id: string): Promise<MarkSession | null> => {
    const session = await marks.page(id)
    return session?.repo === repo ? session : null
  }

  const markOf = async (marks: MarkStore, repo: string, n: number): Promise<MarkRecord | null> => {
    const mark = await marks.get(n)
    return mark?.repo === repo ? mark : null
  }

  return {
    now: () => clock.now(),

    /** whether the repo is a factory project's name */
    knows: (repo: string) => run(async ({ planning }) => (await planning.projects()).some((p) => p.name === repo)),

    /** the page's session, opened when there is none */
    open: (input: { repo: string; url: string; origin: string; pathname: string }) =>
      run(({ marks }) => marks.session({ ...input, id: ids.next('marksession'), at: clock.now() })),

    session: (repo: string, id: string) => run(({ marks }) => sessionOf(marks, repo, id)),

    /** a session with its marks that are not closed */
    read: (repo: string, id: string) =>
      run(async ({ marks }) => {
        const session = await sessionOf(marks, repo, id)
        return session && { session, marks: await marks.ofSession(id) }
      }),

    /** a draft on the session's page; a mark already stored is returned as it is. null: no such session */
    add: (repo: string, sessionId: string, annotation: MarkAnnotationBody, payload: unknown) =>
      run(async ({ marks }) => {
        const session = await sessionOf(marks, repo, sessionId)
        if (!session) return null
        const { comment, element, elementPath, attributes } = annotation
        // a mark on the element of one closed in the last REOPEN_DAYS reopens it (D13): the lead is shown the old words and answer
        const reopened = await marks.reopenCandidate({
          repo,
          pathname: session.pathname,
          elementPath,
          now: clock.now(),
        })
        return marks.add({
          key: markKey({ sessionId, clientAt: clientAtOf(payload), elementPath, comment }),
          sessionId,
          comment,
          element,
          elementPath,
          fullPath: annotation.fullPath ?? null,
          reactComponents: componentsOf(annotation.reactComponents),
          sourceFile: text(attributes?.['data-src-file']),
          sourceLoc: text(attributes?.['data-src-loc']),
          boundingBox: annotation.boundingBox ?? null,
          payload,
          reopens: reopened?.n ?? null,
          at: clock.now(),
        })
      }),

    /** new words on a draft; a mark already sent keeps the words it was sent with. null: no such mark */
    edit: (repo: string, n: number, comment: string) =>
      run(async ({ marks }) => {
        const mark = await markOf(marks, repo, n)
        if (!mark || stateOf(mark) !== 'draft') return mark
        const { sessionId, elementPath, payload } = mark
        // the key follows the words: the toolbar re-posts the edited mark, and that is this one
        const key = markKey({ sessionId, clientAt: clientAtOf(payload), elementPath, comment })
        return (await marks.editComment(n, comment, clock.now(), key)) ?? mark
      }),

    /** removes a draft; a sent mark stays. null: no such mark */
    remove: (repo: string, n: number) =>
      run(async ({ marks }) => ((await markOf(marks, repo, n)) ? { deleted: await marks.deleteDraft(n) } : null)),

    answers: (repo: string, pathname: string) =>
      run(async ({ marks }) => (await marks.answersFor({ repo, pathname, now: clock.now() })).slice(0, ANSWERS_LIMIT)),

    /** a session's marks written after `rev`, in the order written */
    changes: (sessionId: string, rev: number) => run(({ marks }) => marks.changesAfter(sessionId, rev)),
  }
}

export type MarksWire = ReturnType<typeof marksWire>
