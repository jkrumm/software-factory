import type { ActKind, ChangeValue, ChangeVerdict, ChangeWord } from '@software-factory/contract'
import { WORD_OF_VERDICT } from '../../kernel/machine-change.ts'

/** One act on the machine, written by hand (`factory.machine_changes`). */
export interface MachineChange {
  id: number
  key: string
  at: Date
  what: string
  project: string | null
  issue: string | null
  ref: string | null
  by: string
  figure: string
  limit: string | null
  before: ChangeValue | null
  after: ChangeValue | null
  verdict: ChangeWord | null
  judgedAt: Date | null
  /** the first reading, once a second one was written; null before */
  firstVerdict: ChangeWord | null
  firstAfter: ChangeValue | null
  firstJudgedAt: Date | null
  source: string | null
  /** `order`: an entry of `queue next`, with no figure; `tuning`: every other act */
  kind: ActKind
  /** when an order ended; null for a tuning, and while it stands */
  endedAt: Date | null
}

export type NewChange = Omit<
  MachineChange,
  'id' | 'after' | 'verdict' | 'judgedAt' | 'firstVerdict' | 'firstAfter' | 'firstJudgedAt' | 'kind' | 'endedAt'
> & {
  /** absent: `tuning` */
  kind?: ActKind
}

export interface ChangeStore {
  /** null: the key is there already, and nothing changed */
  insert(change: NewChange): Promise<MachineChange | null>
  byKey(key: string): Promise<MachineChange | null>
  /** locks the row for the transaction */
  byId(id: number): Promise<MachineChange | null>
  /** `keepFirst`: the reading stored so far moves to `first…` */
  judge(
    id: number,
    reading: { verdict: ChangeWord; after: ChangeValue | null; at: Date; keepFirst: boolean },
  ): Promise<MachineChange | null>
  /** ends the order of this key; `verdict` null leaves it unjudged */
  end(key: string, at: Date, verdict: ChangeWord | null): Promise<void>
  /** ends every standing order of this source, bar one whose words start with `keep`: a new one replaces it */
  endSource(source: string, at: Date, keep?: string): Promise<void>
  /** the order of this key counts again */
  reopen(key: string): Promise<void>
}

/**
 * What a judgment stores. A later one replaces the verdict and keeps the earlier after when it names none. `worked` needs
 * an after: without one the act is stored as never measured, and `missingAfter` says so. Nothing is refused.
 */
export function judgmentOf(
  act: Pick<MachineChange, 'after'>,
  verdict: ChangeVerdict,
  after: ChangeValue | null,
): { verdict: ChangeWord; after: ChangeValue | null; missingAfter: boolean } {
  const kept = after ?? act.after
  const missingAfter = verdict === 'worked' && kept === null
  return { verdict: missingAfter ? 'never measured' : WORD_OF_VERDICT[verdict], after: kept, missingAfter }
}
