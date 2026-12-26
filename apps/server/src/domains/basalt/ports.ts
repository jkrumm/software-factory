import type { Result } from '../../kernel/result.ts'
import type { ReleaseNotes } from './bumps.ts'
import type { Waivers, Library, LibraryState, DriftRecord } from './drift.ts'
import type { PendingAsks } from './release-due.ts'

/** The drift table (`factory.basalt_drift`), one row per run that found a changed hash, inside one transaction. */
export interface DriftStore {
  /** The newest stored run, null with none. */
  latest(): Promise<DriftRecord | null>
  record(run: DriftRecord): Promise<void>
  /** the host-local day of the last finished read, null before the first */
  checkedDay(): Promise<string | null>
  markDay(day: string): Promise<void>
}

/** What one consumer's default branch says about basalt. */
export interface ConsumerRead {
  /** per library the pinned version(s); empty: the repo names no basalt library and is no consumer */
  pins: Partial<Record<Library, string>>
  /** newest commit under the basalt paths, null with none */
  basaltHead: string | null
  waivers: Waivers
}

/** What a bump Issue quotes and the profiles it selects rows by. */
export interface BumpSources {
  /** a library's notes at the release tag of `version`, from the repo that publishes it */
  release(repo: string, library: Library, version: string): Promise<Result<ReleaseNotes>>
  /** the basalt-ui profiles the consumer's own records (`.basalt/`) declare; empty with none */
  profiles(repo: string): Promise<Result<string[]>>
}

/** Read when a packet is built, not by the drift job: that runs once a day, and an ask closes at any hour. */
export interface UnreleasedSource {
  /** the commits of the default branch past the library's newest release tag that its release would carry */
  unreleased(repo: string, library: Library): Promise<Result<string[]>>
}

/** The reads of the drift job, each answering a `Result`: a source that cannot be read keeps its last stored value. */
export interface DriftSources {
  /** npm's newest version of a package */
  newest(library: Library): Promise<Result<string>>
  /** one project's repo (the text intake files on); never a work repo */
  consumer(repo: string): Promise<Result<ConsumerRead>>
  /** the library's own newest release tag and the commits past it; a repo may publish two libraries */
  library(repo: string, library: Library): Promise<Result<LibraryState>>
  /** basalt-ui's pending fragments that name an Issue, with their commit times (read every tick: `release-due.ts`) */
  asked(repo: string): Promise<Result<PendingAsks>>
}
