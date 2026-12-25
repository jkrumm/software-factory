import type { ChangeValue, ChangeVerdict, ChangeWord } from '@software-factory/contract'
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
  source: string | null
}

export type NewChange = Omit<MachineChange, 'id' | 'after' | 'verdict' | 'judgedAt'>

export interface ChangeStore {
  /** null: the key is there already, and nothing changed */
  insert(change: NewChange): Promise<MachineChange | null>
  byKey(key: string): Promise<MachineChange | null>
  /** locks the row for the transaction */
  byId(id: number): Promise<MachineChange | null>
  judge(id: number, verdict: ChangeWord, after: ChangeValue | null, at: Date): Promise<MachineChange | null>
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
