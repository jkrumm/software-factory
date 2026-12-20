import type { MarkStore } from '../domains/marks/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import type { IssueId } from '../kernel/ids.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import type { MarksSend } from './marks-send.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** How many marks of closed Issues one pass takes; the rest wait for the next. */
const PASS_LIMIT = 1_000

export interface MarksPassDeps {
  uow: UnitOfWork<{ marks: MarkStore }>
  clock: Clock
  send: Pick<MarksSend, 'refileMarks' | 'routeUnrouted'>
}

function failed(step: string, detail: string): void {
  reportLine('warn', `marks: ${step} failed: ${detail}`, 'marks.pass_failed', { step })
}

/** Runs one step of the pass: its failure is logged and the steps after it still run. */
async function attempt<T>(step: string, run: () => Promise<Result<T, PortError>>): Promise<T | null> {
  try {
    const result = await run()
    if (result.ok) return result.value
    failed(step, result.error.detail)
  } catch (error) {
    failed(step, error instanceof Error ? error.message : String(error))
  }
  return null
}

/**
 * What becomes of the marks an Issue left open when it closed (plan marks D11, D12). Setting `closed_at` is what takes
 * the marker off the owner's page: the answered marks of an Issue that shipped and closed done, and the deferred and
 * declined marks of any other closed Issue, on which nothing waits. A mark with no answer, or `applied` with no ship, is
 * filed again (`refileMarks`). Then every sent batch that reached nobody is routed (`routeUnrouted`). Each step is safe
 * to repeat.
 */
export async function marksPass({ uow, clock, send }: MarksPassDeps): Promise<void> {
  const owed = await attempt('close', () =>
    uow.run(async ({ marks }) => {
      const refile = new Set<IssueId>()
      const at = clock.now()
      for (const { mark, shipped } of await marks.ofClosedIssues(PASS_LIMIT)) {
        const answered = mark.disposition !== null && (shipped || mark.disposition !== 'applied')
        if (answered) await marks.close(mark.n, at)
        else if (mark.issueId !== null) refile.add(mark.issueId)
      }
      return ok([...refile])
    }),
  )
  for (const issue of owed ?? []) await attempt(`refile of ${issue}`, () => send.refileMarks(issue))
  await attempt('routing', () => send.routeUnrouted())
}
