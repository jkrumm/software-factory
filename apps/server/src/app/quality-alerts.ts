import { alertWindowMs, alertWindowStart } from '../domains/intake/evidence.ts'
import type { IntakeStore } from '../domains/intake/ports.ts'
import type { AlertState } from '../domains/quality/watch.ts'
import type { IssueId } from '../kernel/ids.ts'
import { ok } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/**
 * The alert subjects an Issue was born from, for its Watch (`WatchDeps.alerts`): each subject an alert's `down` filed or joined
 * it with, when it last reported `up` and its own window (`alertWindowMs` of the newest `down`'s facts, and where that window began). A loop's finding has
 * a subject row and no alert: it is no one's to wait for. A read that fails is none: a monitor that cannot be read never holds
 * a watch. `unread` says why the checks of a repo could not be read (`githubPoller`): a subject of that source carries it.
 */
export async function alertStatesOf(
  uow: UnitOfWork<{ intake: IntakeStore }>,
  issueId: IssueId,
  unread: (repo: string) => string | null = () => null,
): Promise<readonly AlertState[]> {
  const read = await uow.run(async ({ intake }) =>
    ok({ rows: await intake.subjectsOfIssue(issueId), alerts: await intake.alertFacts(issueId) }),
  )
  if (!read.ok) return []
  const facts = new Map(read.value.alerts.map((alert) => [alert.subject, alert.facts]))
  // the newest row of a subject is its current episode
  const newest = new Map(read.value.rows.map((row) => [row.subject, row]))
  return [...newest.values()]
    .filter((row) => facts.has(row.subject))
    .map((row) => {
      const why = row.source === 'checks' ? unread(row.subject.slice(0, row.subject.indexOf(':'))) : null
      const downFrom = alertWindowStart(facts.get(row.subject))
      return {
        subject: row.subject,
        upAt: row.upAt,
        windowMs: alertWindowMs(facts.get(row.subject)),
        ...(downFrom ? { downFrom } : {}),
        ...(why ? { unread: why } : {}),
      }
    })
}

/**
 * The Issue's alert subjects that read `down` now (`ShipDeps.alertsDown`). A request's own subject row never reports `up`
 * and is no alert, so it holds no ship.
 */
export async function alertsDownOf(
  uow: UnitOfWork<{ intake: IntakeStore }>,
  issueId: IssueId,
): Promise<readonly string[]> {
  return (await alertStatesOf(uow, issueId)).filter((alert) => alert.upAt === null).map((alert) => alert.subject)
}
