import { type HostLeads, type RemoteOffer } from '../../kernel/step-hosts.ts'
import type { PressureThreshold } from '../../kernel/remote-pressure.ts'
import { diskPctOf } from '../../kernel/step-hosts.ts'
import { hostRefusal, type RemoteReading } from './remote.ts'

/**
 * Which machine a new lead starts on (`docs/plan/lh/plan.md`). A lead host that passes is always taken before the mini,
 * whose room is kept for work that can run nowhere else; with none passing the mini's own rules decide
 * (`domains/capacity/admission.ts`).
 */

/** A reading older than this says too little about a host to start a lead on it. */
const LEAD_READING_MAX_AGE_MS = 60_000
/** The memory a new lead needs free on a host; a lead started after the reading keeps the same back, since it is not in it. */
const LEAD_ROOM_MIB = 6 * 1024
/** No new lead goes to a host whose disk is over this share used, or has less than `LEAD_MIN_FREE_BYTES` left. */
const LEAD_DISK_PCT = 78
const LEAD_MIN_FREE_BYTES = 10 * 1024 ** 3
/** The lane whose work needs the mini (its simulators and signing keychain). */
const MINI_LANE = 'apple'

/** A step host that says it takes leads, as this look found it. */
export interface LeadHost {
  name: string
  leads: HostLeads
  linkUp: boolean
  /** what `check-room` found for the kit and image a start takes there now; null: not checked */
  check: { ok: boolean; failed: string | null } | null
  /** the owner drained it (`factory host drain`) */
  drained?: boolean
  /** its probe's newest answer; null: none yet */
  reading: RemoteReading | null
  offer?: RemoteOffer | undefined
  /** the lines above which production's pressure refuses it (`pressureThreshold`) */
  pressure: PressureThreshold
}

export interface Placing {
  project: {
    name: string
    source: string
    project: { work?: boolean | undefined; accounts?: readonly string[] | undefined }
  }
  /** the role its lead would start on; null: not known, so a host that lists seats does not take it */
  role: string | null
  lane: string | null
  /** a handed-over landing, or a kept worktree on the mini: its work is there */
  staysOnMini: boolean
}

/** What a host carries now: its leads, and those of them started since its reading was taken. */
export interface OnHost {
  leads: number
  unsampled: number
}

/**
 * The accounts a lead of the project may run on there: the host's, within the project's own list. Empty: none (to
 * `pickAccount` an empty list means every account, so a caller takes no host for an empty answer).
 */
export function accountsOn(project: Placing['project'], hostAccounts: readonly string[]): string[] {
  const listed = project.project.accounts
  return listed && listed.length > 0 ? hostAccounts.filter((id) => listed.includes(id)) : [...hostAccounts]
}

/** Why a new lead of the candidate may not start on the host now, or null. The account's window is judged by the caller. */
export function placementRefusal(host: LeadHost, candidate: Placing, on: OnHost, now: Date): string | null {
  const { name, leads, reading } = host
  const { project } = candidate
  if (host.drained) return 'it is drained: no new lead there until `factory host return`'
  if (leads.atMost === 0) return `${name} takes no new lead (atMost 0)`
  if (!host.linkUp) return `the link to ${name} is down`
  // a work repo (no project.yaml of its own, or `work: true`) never leaves the mini, whatever a host lists
  if (project.source !== 'file' || project.project.work === true) return `${project.name} is a work project`
  if (!leads.projects.includes(project.name)) return `${name} does not take ${project.name}`
  if (leads.seats !== null && (candidate.role === null || !leads.seats.includes(candidate.role))) {
    return `${name} takes no lead on the ${candidate.role ?? 'unknown'} seat`
  }
  if (accountsOn(project, leads.accounts).length === 0) return `no account of ${project.name} is signed in on ${name}`
  if (candidate.lane === MINI_LANE) return 'an apple lead runs on the mini only'
  if (candidate.staysOnMini) return 'its work is on the mini'
  if (on.leads >= leads.atMost) return `${name} runs ${on.leads} of ${leads.atMost} leads`
  if (reading === null || now.getTime() - reading.at.getTime() > LEAD_READING_MAX_AGE_MS) {
    return `${name} has no reading from the last ${LEAD_READING_MAX_AGE_MS / 1000} s`
  }
  if (host.check === null) return `${name}'s newest kit is not checked: factory lead check-room --host ${name}`
  if (!host.check.ok) return `${name}'s check is red: ${host.check.failed ?? 'no probe named'}`
  const closed = hostRefusal({ reading, holding: 0, pressure: host.pressure, label: name, offer: host.offer })
  if (closed) return closed.why
  if (reading.availableMib < LEAD_ROOM_MIB * (1 + on.unsampled)) return `${name} has not enough free memory`
  if (diskPctOf(reading) > LEAD_DISK_PCT) return `${name}'s disk is over ${LEAD_DISK_PCT} % full`
  if (reading.diskSizeBytes - reading.diskUsedBytes < LEAD_MIN_FREE_BYTES) {
    return `${name}'s disk has under ${LEAD_MIN_FREE_BYTES / 1024 ** 3} GiB free`
  }
  return null
}

/** The hosts that would take the candidate's lead now, the one carrying fewest leads first, else as listed. */
export function placements(
  hosts: readonly LeadHost[],
  candidate: Placing,
  on: (host: LeadHost) => OnHost,
  now: Date,
): LeadHost[] {
  return hosts
    .map((host) => ({ host, carried: on(host) }))
    .filter(({ host, carried }) => placementRefusal(host, candidate, carried, now) === null)
    .toSorted((a, b) => a.carried.leads - b.carried.leads)
    .map(({ host }) => host)
}
