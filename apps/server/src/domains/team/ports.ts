import type { TeamEvent } from './record.ts'

/** One day's letter as stored: `day` is host-local (`YYYY-MM-DD`), `sentAt` null until the owner's line took it, `openedAt` null until he first tapped through to the Console from its link. */
export interface Letter {
  day: string
  text: string
  at: Date
  sentAt: Date | null
  openedAt: Date | null
}

/** The letters' one table (`factory.letters`), inside one transaction. */
export interface LetterStore {
  of(day: string): Promise<Letter | null>
  newest(): Promise<Letter | null>
  /** Stores the day's text unless the day has one; answers the stored letter. */
  keep(letter: { day: string; text: string; at: Date }): Promise<Letter>
  sent(day: string, at: Date): Promise<void>
  /** The owner opened the day's letter at `at`; the first open stands, an unknown day changes nothing. */
  opened(day: string, at: Date): Promise<void>
}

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
