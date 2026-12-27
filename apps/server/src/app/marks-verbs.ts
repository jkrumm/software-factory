import type { MarkDisposition, MarkListState } from '@software-factory/contract'
import { isProbe, type MarkHold, type MarkRecord } from '../domains/marks/mark.ts'
import type { Terminals } from '../domains/leads/ports.ts'
import type { MarkFilter, MarkStore } from '../domains/marks/ports.ts'
import type { PlanningStore } from '../domains/planning/ports.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import type { IssueId } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { issueOf } from './checkpoints.ts'
import { FINISHED, type FiledMarks, type MarkFileError, type MarksSend } from './marks-send.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** How many marks one list answers, newest first. */
const LIST_LIMIT = 500

export interface MarksVerbsDeps {
  uow: UnitOfWork<{ marks: MarkStore; work: WorkStore; planning: Pick<PlanningStore, 'projects'> }>
  clock: Clock
  /** whether an agent in the terminal would hear a typed note; it opens no transaction */
  hears: Terminals['hears']
  /** files the open marks of a batch (`marks-send.ts`) */
  fromChat: MarksSend['fromChat']
}

export type MarkVerbError =
  | MarkFileError
  | { kind: 'unknown_mark'; n: number }
  | { kind: 'unknown_repo'; repo: string }
  /** the agent of a chat answers the marks sent to its chat */
  | { kind: 'not_yours'; n: number }
  /** a draft, or a sent mark that no Issue and no holder has yet */
  | { kind: 'not_routed'; n: number }
  /** the page was told its answer */
  | { kind: 'closed'; n: number }
  | { kind: 'attempt'; detail: string }
  /** the terminal of a hold cannot be typed into: every batch would become an Issue */
  | { kind: 'deaf'; detail: string }

type Answered<T> = Promise<Result<T, MarkVerbError | PortError>>

const filterOf: Record<MarkListState, Pick<MarkFilter, 'state' | 'dispositions'>> = {
  open: { state: 'sent' },
  answered: { dispositions: ['applied', 'declined'] },
  deferred: { dispositions: ['deferred'] },
  all: {},
}

/**
 * The `factory mark` verbs (plan marks D10, D12): a lead reads and answers the marks of its Issue, a planning session
 * those of the batch it holds. The scope of an Issue's mark is that of an annotation reply: the current attempt answers.
 */
export function marksVerbs({ uow, clock, hears, fromChat }: MarksVerbsDeps) {
  /** Why no note would arrive in the terminal; null when one would. A core that does not answer is its own error. */
  async function deafness(terminal: string): Promise<Result<string | null, PortError>> {
    const heard = await hears(terminal)
    if (heard.ok) return ok(null)
    const { kind, detail } = heard.error
    return kind === 'refused' || FINISHED.test(detail) ? ok(detail) : heard
  }

  return {
    list(input: {
      repo?: string
      issueId?: IssueId
      batch?: string
      threadMessage?: number
      state?: MarkListState
    }): Answered<MarkRecord[]> {
      const { state = 'open', ...scope } = input
      return uow.run(async ({ marks }) => ok(await marks.list({ ...scope, ...filterOf[state], limit: LIST_LIMIT })))
    },

    show(n: number): Answered<MarkRecord> {
      return uow.run(async ({ marks }): Promise<Result<MarkRecord, MarkVerbError>> => {
        const mark = await marks.get(n)
        return mark ? ok(mark) : err({ kind: 'unknown_mark', n })
      })
    },

    /**
     * A later reply replaces an earlier one until the page is told, which closes the mark: the reply of a held batch or a
     * probe closes it at once, an Issue's mark stays open. The same words on a closed mark are a replay.
     */
    reply(input: {
      n: number
      disposition: MarkDisposition
      note: string
      attempt: number | null
      /** the chat of a chat's agent: only a mark sent to it */
      thread?: number | undefined
    }): Answered<MarkRecord> {
      const { n, disposition, note, attempt, thread } = input
      return uow.run(async ({ marks, work }): Promise<Result<MarkRecord, MarkVerbError>> => {
        const mark = await marks.get(n)
        if (!mark) return err({ kind: 'unknown_mark', n })
        if (thread !== undefined && mark.thread !== thread) return err({ kind: 'not_yours', n })
        // a probe is never routed (D15): its reply is what tells the page, as a held batch's or a chat's does
        const nobody = mark.issueId === null && mark.holder === null && mark.thread === null
        if (mark.sentAt === null || (nobody && !isProbe(mark.comment))) {
          return err({ kind: 'not_routed', n })
        }
        if (mark.issueId !== null) {
          const issue = await issueOf(work, mark.issueId)
          if (!issue) throw new Error(`mark ${n} names ${mark.issueId}, which has no history`)
          if (issue.attempt !== attempt) {
            const given = attempt === null ? 'no attempt given' : `attempt ${attempt} is not the current one`
            return err({
              kind: 'attempt',
              detail: `${given}: only the lead of the Issue's current attempt (${issue.attempt}) answers, with --attempt`,
            })
          }
        }
        const same = mark.disposition === disposition && mark.note === note
        if (mark.closedAt !== null) return same ? ok(mark) : err({ kind: 'closed', n })
        const at = clock.now()
        const answered = same ? mark : await marks.dispose(n, { disposition, note, at })
        if (!answered) return err({ kind: 'closed', n })
        if (answered.issueId !== null) return ok(answered)
        // a mark of no Issue has no ship to wait for: the page is told now (D12)
        const closed = await marks.close(n, at)
        return closed ? ok(closed) : err({ kind: 'closed', n })
      })
    },

    /** One Issue of a batch's open marks, or of those named; for the agent of a chat, of its chat's alone. */
    file(input: {
      batch: string
      ns?: readonly number[] | undefined
      thread?: number | undefined
    }): Answered<FiledMarks> {
      return fromChat(input)
    },

    /** The terminal takes the repo's next batches for HOLD_HOURS, in place of the repo's live hold. */
    async hold(input: { repo: string; terminal: string }): Answered<MarkHold> {
      const deaf = await deafness(input.terminal)
      if (!deaf.ok) return deaf
      if (deaf.value !== null) return err({ kind: 'deaf', detail: deaf.value })
      return uow.run(async ({ marks, planning }): Promise<Result<MarkHold, MarkVerbError>> => {
        const known = (await planning.projects()).some((project) => project.name === input.repo)
        if (!known) return err({ kind: 'unknown_repo', repo: input.repo })
        return ok(await marks.hold({ ...input, at: clock.now() }))
      })
    },

    /** The repo's live hold, if any, and why a note would not reach it now (null: it would). Types nothing. */
    async holder(repo: string): Answered<{ hold: MarkHold | null; unreachable: string | null }> {
      const found = await uow.run(async ({ marks }) => ok(await marks.liveHold(repo, clock.now())))
      if (!found.ok) return found
      if (found.value === null) return ok({ hold: null, unreachable: null })
      const deaf = await deafness(found.value.terminal)
      return deaf.ok ? ok({ hold: found.value, unreachable: deaf.value }) : deaf
    },

    release(repo: string): Answered<boolean> {
      return uow.run(async ({ marks }) => ok(await marks.release(repo, clock.now())))
    },
  }
}

export type MarksVerbs = ReturnType<typeof marksVerbs>
