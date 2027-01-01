import { quietUntil } from '../domains/intake/quiet.ts'
import {
  type IntakeSink,
  type RedBranch,
  type SubjectState,
  type TakeBack,
  type Writeback,
} from '../domains/intake/ports.ts'
import { leadBranch } from '../domains/leads/names.ts'
import { replay } from '../domains/work/machine.ts'
import { issueId, issueNumber } from '../kernel/ids.ts'
import { key as keyOf } from '../kernel/keys.ts'
import { err, ok, portError, type PortError } from '../kernel/result.ts'
import { recordIn } from './issues.ts'
import { closingReason, type IntakeError, isOpen, loadIssue, type Out, type IntakeDeps } from './intake-kit.ts'
import { type Receive } from './intake-receive.ts'

/** A write error as the port error a poller logs. */
function failureOf(error: IntakeError): PortError {
  if (error.kind === 'timeout' || error.kind === 'gone' || error.kind === 'refused' || error.kind === 'unreadable') {
    return error
  }
  return portError('refused', `${error.kind}: ${'detail' in error ? error.detail : JSON.stringify(error)}`)
}

/** A `down` filed after a heal rule's grace holds its own facts under `details` (`intake-alerts.ts`). */
const downShaOf = (facts: unknown): { downSha?: string } => {
  const held = facts as { sha?: unknown; details?: { sha?: unknown } | null } | null | undefined
  const sha = held?.sha ?? held?.details?.sha
  return typeof sha === 'string' ? { downSha: sha } : {}
}

/** What the pollers ask: the red default branch, the subjects of a source, the writebacks, and the receive they push into. */
export function createPollers(d: { deps: IntakeDeps; receive: Receive }) {
  const { deps } = d
  const { uow, clock } = d.deps
  const { receive } = d.receive

  /**
   * The Issues of the project whose lead works or watches on a branch with an open pull request, each noted once: the
   * key is the red Issue and the noted one, so a replay finds the note. The note is typed to no lead: `factory land`
   * names the fix when its merge guard refuses. The pull requests were read before, outside
   * any transaction.
   */
  async function noteRedBranch(red: RedBranch): Out<number> {
    const open = await deps.openIssues.inRepo(red.repo)
    if (!open.ok) return open
    const candidates = open.value.filter(
      (issue) => issue.id !== red.issue && (issue.state === 'working' || issue.state === 'watching'),
    )
    if (candidates.length === 0) return ok(0)
    const pulls = new Set(red.pulls)
    const link = red.link ? ` (${red.link})` : ''
    const text = `the default branch ${red.branch} is red: the check ${JSON.stringify(red.check)} is failing${link}. Your pull request's merge will be refused by merge-guard until it is green; Issue ${issueNumber(red.issue)} is fixing it.`
    return uow.run(async (s) => {
      let told = 0
      for (const candidate of candidates) {
        const issue = await loadIssue(s.work, candidate.id)
        if (!issue || (issue.state !== 'working' && issue.state !== 'watching')) continue
        // An attempt that took over a landing runs on an earlier attempt's branch.
        const branches = issue.landing
          ? Array.from({ length: issue.attempt }, (_, i) => leadBranch(issue.id, i + 1))
          : [leadBranch(issue.id, issue.attempt)]
        if (!branches.some((branch) => pulls.has(branch))) continue
        const noted = await recordIn(s.work, deps, {
          issueId: issue.id,
          key: keyOf('noted', 'red-branch', red.issue, issue.id),
          event: { kind: 'noted', payload: { text, silent: true }, actor: 'factory' },
        })
        if (!noted.ok) return noted
        if (noted.value.result === 'applied') told++
      }
      return ok(told)
    })
  }

  async function noteCause(cause: Parameters<IntakeSink['noteCause']>[0]): Out<number> {
    return uow.run(async (s) => {
      let told = 0
      for (const job of cause.jobs) {
        const subject = await s.intake.latestSubject('checks', `${cause.slug}:${job}`)
        const issue = subject ? await loadIssue(s.work, subject.issueId) : null
        if (!issue || !isOpen(issue)) continue
        const noted = await recordIn(s.work, deps, {
          issueId: issue.id,
          key: keyOf('noted', 'batch-cause', cause.sha, issue.id),
          event: { kind: 'noted', payload: { text: cause.words }, actor: 'factory' },
        })
        if (!noted.ok) return noted
        if (noted.value.result === 'applied') told++
      }
      return ok(told)
    })
  }

  async function noteTakeBack(ask: TakeBack): Out<number> {
    return uow.run(async (s) => {
      const own = ask.issue === null ? null : await loadIssue(s.work, issueId(ask.issue))
      // a lead that waits on something would read it too late, and one whose terminal is gone never does
      const row = own ? await s.leads.attempt(own.id, own.attempt) : null
      const atWork = own && (own.state === 'watching' || (own.state === 'working' && !own.wait))
      let target = atWork && row?.terminal && !row.goneAt ? own : null
      for (const job of target ? [] : ask.jobs) {
        const subject = await s.intake.latestSubject('checks', `${ask.slug}:${job}`)
        const incident = subject ? await loadIssue(s.work, subject.issueId) : null
        if (!incident || !isOpen(incident)) continue
        target = incident
        break
      }
      if (!target) return ok(0)
      const noted = await recordIn(s.work, deps, {
        issueId: target.id,
        key: keyOf('noted', 'take-back', ask.sha, target.id),
        event: { kind: 'noted', payload: { text: ask.words }, actor: 'factory' },
      })
      if (!noted.ok) return noted
      return ok(noted.value.result === 'applied' || noted.value.result === 'replayed' ? 1 : 0)
    })
  }

  const sink: IntakeSink = {
    noteTakeBack: async (ask) => {
      const out = await noteTakeBack(ask)
      return out.ok ? out : err(failureOf(out.error))
    },

    noteCause: async (cause) => {
      const out = await noteCause(cause)
      return out.ok ? out : err(failureOf(out.error))
    },

    receive: async (r) => {
      const out = await receive(r)
      return out.ok ? out : err(failureOf(out.error))
    },

    subjects: async (source, prefix) => {
      const out = await uow.run(async (s) => {
        const states = new Map<string, SubjectState>()
        for (const subject of await s.intake.latestSubjects(source, prefix)) {
          const issue = await loadIssue(s.work, subject.issueId)
          // A quiet subject still wants its `up`: that is what ends the quiet early.
          const quiet = subject.upAt === null && issue !== null && quietUntil(issue, clock.now()) !== null
          const open = quiet || isOpen(issue)
          const facts = open
            ? (await s.intake.alertFacts(subject.issueId)).find((alert) => alert.subject === subject.subject)?.facts
            : undefined
          states.set(subject.subject, { subject: subject.subject, open, since: subject.filedAt, ...downShaOf(facts) })
        }
        for (const subject of await s.intake.pendingSubjects(source, prefix)) {
          const waiting = await s.intake.pendingOf(source, subject.subject)
          states.set(subject.subject, {
            subject: subject.subject,
            open: true,
            since: subject.openedAt,
            ...downShaOf(waiting?.received.alert?.facts),
          })
        }
        return ok([...states.values()])
      })
      return out.ok ? out : err(failureOf(out.error))
    },

    pendingWritebacks: async (limit) => {
      const out = await uow.run(async (s) => {
        const pending: Writeback[] = []
        for (const row of await s.intake.unwrittenBack(limit * 10)) {
          const history = await s.work.history(row.issueId)
          if (!history) continue
          const issue = replay(row.issueId, history)
          if (issue.state !== 'closed' || !issue.outcome) continue
          const reason = closingReason(history)
          pending.push({
            issueId: row.issueId,
            subject: row.subject,
            outcome: issue.outcome,
            admitted: row.admitted,
            summary: reason?.split('\n')[0] ?? null,
          })
          if (pending.length >= limit) break
        }
        return ok(pending)
      })
      return out.ok ? out : err(failureOf(out.error))
    },

    noteRedBranch: async (red) => {
      const out = await noteRedBranch(red)
      return out.ok ? out : err(failureOf(out.error))
    },

    wroteBack: async (issueId, result) => {
      const out = await uow.run(async (s) => {
        await s.intake.recordWriteback(issueId, result, clock.now())
        return ok(undefined)
      })
      return out.ok ? out : err(failureOf(out.error))
    },
  }

  return { sink }
}
