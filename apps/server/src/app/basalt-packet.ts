import { pinTable, planBumps } from '../domains/basalt/bumps.ts'
import { diffOf, type DriftRecord } from '../domains/basalt/drift.ts'
import type { BasaltDriftFacts } from '../read/packet-basalt-maintainer.ts'
import { basaltFigure, type TeamFacts } from './team-read.ts'

export { LIBRARIES, MAINTAINER } from '../domains/basalt/drift.ts'
export { libraryProject } from '../domains/basalt/bumps.ts'
export type { UnreleasedSource } from '../domains/basalt/ports.ts'

/** The drift job's stored runs as the Basalt Maintainer's packet prints them; what moved is counted from `seen`, the run that stood at its last shift. */
export function basaltPacketFacts(
  drift: TeamFacts['drift'],
  seen: DriftRecord | null,
  now: Date,
): BasaltDriftFacts | null {
  if (!drift) return null
  const { latest, history } = drift
  const figure = basaltFigure(latest, history, now)
  return {
    at: latest.at,
    libraries: figure.kind === 'basalt_drift' ? figure.libraries : [],
    moved: seen ? diffOf(seen.parts, latest.parts) : latest.diff,
    pins: pinTable(latest.parts),
    majors: planBumps(latest.parts).majors,
    waivers: latest.parts.waivers,
  }
}
