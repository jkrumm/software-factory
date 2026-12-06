import type { TeamStore } from '../../src/domains/team/ports.ts'
import { TeamEventSchema, type TeamEvent } from '../../src/domains/team/record.ts'

/** The team store in memory, for tests of what reads and writes the record: the same contract as `postgresTeamStore`. */
export function memoryTeamStore(): TeamStore & { rows: TeamEvent[] } {
  const rows: TeamEvent[] = []
  return {
    rows,
    async append(candidate) {
      const event = TeamEventSchema.parse(candidate)
      if (rows.some((row) => row.key === event.key)) return false
      rows.push(event)
      return true
    },
    async events(window) {
      const since = window?.since?.getTime()
      return rows
        .filter((row) => since === undefined || row.at.getTime() >= since)
        .map((row, index) => ({ row, index }))
        .sort((a, b) => a.row.at.getTime() - b.row.at.getTime() || a.index - b.index)
        .map(({ row }) => row)
    },
  }
}
