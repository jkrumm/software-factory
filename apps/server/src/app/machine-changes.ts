import {
  CHANGE_AHEAD_MS,
  CHANGE_DAYS,
  type ChangeAddBody,
  type ChangeJudgeBody,
  type ChangeAsk,
  type ChangeView,
  CURE_LIMITS,
  parseCure,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { type ChangeStore, judgmentOf, type MachineChange } from '../domains/improve/changes.ts'
import type { Clock } from '../kernel/clock.ts'
import { secondReadingDue, valueOf, wordOfAct } from '../kernel/machine-change.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { readMachineChanges } from '../read/machine-changes.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface MachineChangesDeps {
  uow: UnitOfWork<{ changes: ChangeStore }>
  sql: SQL
  clock: Clock
}

export type ChangeError = { kind: 'unknown_change'; id: number } | { kind: 'ahead_of_read'; at: string; readAt: string }

/** Only `<limit>[:<project>]` makes an act the waiting repair of a limit; other text is kept and the writer is told. */
const limitNotice = (limit: string | null): string | null =>
  limit === null || parseCure(limit) !== null
    ? null
    : `stored, but not as the waiting repair of any limit: --limit takes <limit>[:<project>], the limit one of ${CURE_LIMITS.join(', ')}; a target belongs in --figure`

export interface Written {
  change: ChangeView
  stored: boolean
  notice: string | null
}

const viewOf = (
  { at, judgedAt, endedAt, verdict, firstVerdict, firstAfter, firstJudgedAt, ...change }: MachineChange,
  now: Date,
): ChangeView => ({
  ...change,
  first:
    firstVerdict === null || firstJudgedAt === null
      ? null
      : { verdict: firstVerdict, after: firstAfter, judgedAt: firstJudgedAt.toISOString() },
  origin: 'hand',
  at: at.toISOString(),
  judgedAt: judgedAt?.toISOString() ?? null,
  endedAt: endedAt?.toISOString() ?? null,
  verdict: wordOfAct({ verdict, at, kind: change.kind }, now),
})

/** The changes to the machine: written and judged by hand, read together with the throughput loop's findings. */
export function machineChanges({ uow, sql, clock }: MachineChangesDeps) {
  return {
    async add(body: ChangeAddBody, by: string): Promise<Result<Written, ChangeError | PortError>> {
      const now = clock.now()
      if (body.at !== undefined && Date.parse(body.at) > now.getTime() + CHANGE_AHEAD_MS)
        return err({ kind: 'ahead_of_read' as const, at: body.at, readAt: now.toISOString() })
      return uow.run(async ({ changes }) => {
        const added = await changes.insert({
          key: body.key,
          at: body.at === undefined ? now : new Date(body.at),
          what: body.what,
          project: body.project ?? null,
          issue: body.issue ?? null,
          ref: body.ref ?? null,
          by,
          figure: body.figure,
          limit: body.limit ?? null,
          before: body.before === undefined ? null : valueOf(body.before),
          source: body.source ?? null,
        })
        const change = added ?? (await changes.byKey(body.key))
        // a key that conflicts and cannot be read is a database that contradicts itself
        if (!change) throw new Error(`the change of key ${body.key} is neither new nor stored`)
        return ok({ change: viewOf(change, now), stored: added !== null, notice: limitNotice(change.limit) })
      })
    },

    async judge(id: number, body: ChangeJudgeBody): Promise<Result<Written, ChangeError | PortError>> {
      return uow.run(async ({ changes }) => {
        const now = clock.now()
        const act = await changes.byId(id)
        if (!act) return err({ kind: 'unknown_change' as const, id })
        const second = secondReadingDue(act, now)
        // a second reading takes its own figure: the first one's says nothing about today
        const judgment = judgmentOf(
          second ? { after: null } : act,
          body.verdict,
          body.after === undefined ? null : valueOf(body.after),
        )
        const { verdict, after } = judgment
        const change = await changes.judge(id, { verdict, after, at: now, keepFirst: second })
        if (!change) return err({ kind: 'unknown_change' as const, id })
        const notice = judgment.missingAfter
          ? `worked needs the figure after: stored as never measured; factory change judge ${id} --verdict worked --after <figure>`
          : null
        return ok({ change: viewOf(change, now), stored: true, notice })
      })
    },

    async list(
      days: number = CHANGE_DAYS,
      kind: ChangeAsk = 'tuning',
    ): Promise<{ days: number; readAt: string; changes: ChangeView[] }> {
      const now = clock.now()
      return { days, readAt: now.toISOString(), changes: await readMachineChanges(sql, { now, days, kind }) }
    },
  }
}

export type MachineChanges = ReturnType<typeof machineChanges>
