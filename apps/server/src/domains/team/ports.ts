import type { TeamEvent } from './record.ts'

/**
 * The team record's one table (`factory.team_events`), inside one transaction. A database failure throws and aborts the
 * transaction; the unit of work turns it into a `PortError`.
 */
export interface TeamStore {
  /** Stores the event; false when its key is stored already (the first one stays). */
  append(event: TeamEvent): Promise<boolean>
  /** Every event, oldest first; `since` keeps those at or after it. */
  events(window?: { since?: Date }): Promise<TeamEvent[]>
}
