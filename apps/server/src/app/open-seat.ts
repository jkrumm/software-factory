import { claudeShort } from '../domains/capacity/accounts.ts'
import type { CapacityStore } from '../domains/capacity/ports.ts'

/** Whether every Claude account is closed on its weekly window now, off the readings admission reads (`FACTORY_OPEN_WHEN=claude-short`). */
export async function readClaudeShort(store: Pick<CapacityStore, 'latestReadings'>, now: Date): Promise<boolean> {
  return claudeShort(await store.latestReadings(), now)
}
