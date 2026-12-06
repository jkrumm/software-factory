import type { Result } from '../../kernel/result.ts'
import type { Waivers, Library, LibraryState, DriftRecord } from './drift.ts'

/** The drift table (`factory.basalt_drift`), one row per run that found a changed hash, inside one transaction. */
export interface DriftStore {
  /** The newest stored run, null with none. */
  latest(): Promise<DriftRecord | null>
  record(run: DriftRecord): Promise<void>
}

/** What one consumer's default branch says about basalt. */
export interface ConsumerRead {
  /** per library the pinned version(s); empty: the repo names no basalt library and is no consumer */
  pins: Partial<Record<Library, string>>
  /** newest commit under the basalt paths, null with none */
  basaltHead: string | null
  waivers: Waivers
}

/** The reads of the drift job, each answering a `Result`: a source that cannot be read keeps its last stored value. */
export interface DriftSources {
  /** npm's newest version of a package */
  newest(library: Library): Promise<Result<string>>
  /** one project's repo (the text intake files on); never a work repo */
  consumer(repo: string): Promise<Result<ConsumerRead>>
  library(repo: string): Promise<Result<LibraryState>>
}
