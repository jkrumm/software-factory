import { BEFORE_ISSUES, type EarlierIssue, type Evidence, HISTORY_EVENTS } from '../domains/intake/evidence.ts'
import { ok } from '../kernel/result.ts'
import { closingReason, loadIssue, type IntakeDeps } from './intake-kit.ts'

const statedCause = (record: { payload: unknown } | undefined): string | null => {
  const cause = (record?.payload as { cause?: unknown } | undefined)?.cause
  return typeof cause === 'string' ? cause : null
}

/**
 * A subject's own record: its events and the last Issues it opened. Read in a transaction of its own, before the one
 * that files: a read that fails says so in the facts and the alert files all the same.
 */
export function createEvidence(deps: IntakeDeps) {
  const { uow, clock } = deps

  async function evidenceOf(source: string, subject: string): Promise<Evidence> {
    // the unit of work throws a statement the server refused: here that too only costs the history
    const read = uow.run(async (s) => {
      const firings = await s.intake.firings(source, subject, clock.now(), HISTORY_EVENTS)
      const opened = await s.intake.openedBy(source, subject, new Date(0))
      const before: EarlierIssue[] = []
      for (const id of opened.slice(-BEFORE_ISSUES).reverse()) {
        const issue = await loadIssue(s.work, id)
        if (!issue) continue
        const history = (await s.work.history(id)) ?? []
        const shipped = history.findLast((record) => record.kind === 'shipped')
        before.push({
          issue: id,
          repo: issue.repo,
          outcome: issue.outcome ?? issue.state,
          shipped: issue.watch > 0,
          reason: closingReason(history),
          cause: statedCause(shipped) ?? statedCause(history.findLast((record) => record.kind === 'closed')),
          shippedAt: shipped?.at.toISOString() ?? null,
        })
      }
      return ok({ firings, before })
    })
    return read.then(
      (result) => (result.ok ? result.value : 'unread'),
      () => 'unread' as const,
    )
  }

  return { evidenceOf }
}
