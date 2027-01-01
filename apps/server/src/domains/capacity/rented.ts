/**
 * A rented machine that pauses itself, as a step host (issue 13778): what its provider says of it decides whether it serves,
 * how many steps it takes and whether its ssh certificate wants renewing. Pure; `adapters/remote/rented.ts` asks and acts.
 */
import { whenWords } from '@software-factory/contract'
import type { RemoteOffer } from '../../kernel/step-hosts.ts'

/** The machine as the provider reports it; reading it never wakes it. */
export interface RentedMachine {
  id: string
  /** `running`, `suspended` (paused), `stopped`, or a state on the way between them */
  state: string
  /** it paused itself (idle, its longest run), so ssh resumes it; a pause somebody asked for it does not */
  pausedItself: boolean
  cooldownUntil: Date | null
  runStartedAt: Date | null
  maxRunMinutes: number | null
  vcpus: number
  memMib: number
  dataGib: number
}

/** One sample of the machine's own figures; it has none while paused. */
export interface RentedSample {
  at: Date
  cpuUsedPct: number
  cpuCount: number
  memUsedBytes: number
  memTotalBytes: number
  dataUsedBytes?: number
  dataSizeBytes: number
}

/** The samples are 30 s apart while the machine runs. */
const SAMPLE_MS = 30_000
/** How far back the longer duty window reaches, and so how far the samples are asked for. */
export const DUTY_HOUR_MS = 3_600_000
const DUTY_SHORT_MS = 900_000
/** Over this many cores busy on average in the last quarter hour it takes no new step: the provider throttles past one. */
const DUTY_SHORT_CORES = 1
/** Over this many cores over the last hour: half of four cores for the hour, well short of an hour of full load. */
const DUTY_HOUR_CORES = 2
/** A run with less than this left of its longest run takes no new step: the pause would cut it. */
const RUN_LEFT_MS = 15 * 60_000
/** A certificate with less than this left is renewed while the machine runs. */
const CERT_RENEW_MS = 12 * 3_600_000
/** With less than this left a paused machine is resumed for a new one: only a running machine gives one out. */
const CERT_LOW_MS = 2 * 3_600_000
/** A step is sent only with a certificate that outlives it. */
const CERT_USABLE_MS = 3_600_000

/** The cores busy on average over the last `windowMs`; time without a sample (paused, stopped) counts as idle. */
export function meanCores(samples: readonly RentedSample[], windowMs: number, now: Date): number {
  const from = now.getTime() - windowMs
  const busy = samples
    .filter((s) => s.at.getTime() > from)
    .reduce((sum, s) => sum + (s.cpuUsedPct / 100) * s.cpuCount, 0)
  return busy / (windowMs / SAMPLE_MS)
}

const coolingDown = (m: RentedMachine, now: Date): boolean =>
  m.cooldownUntil !== null && m.cooldownUntil.getTime() > now.getTime()

const paused = (m: RentedMachine): boolean => m.state === 'suspended' && m.pausedItself

/** What the certificate wants now: nothing, a new one, or the machine resumed first. */
export function certAction(input: {
  machine: RentedMachine
  /** when the certificate on disk ends; null: there is none */
  expiresAt: Date | null
  now: Date
}): 'none' | 'issue' | 'resume' {
  const { machine, expiresAt, now } = input
  const left = expiresAt === null ? 0 : expiresAt.getTime() - now.getTime()
  if (machine.state === 'running') return left < CERT_RENEW_MS ? 'issue' : 'none'
  return paused(machine) && !coolingDown(machine, now) && left < CERT_LOW_MS ? 'resume' : 'none'
}

const away = (why: string): RemoteOffer => ({ serving: false, offered: 0, why })
const none = (why: string): RemoteOffer => ({ serving: true, offered: 0, why })
/** No step for a while by a limit of its own: a screen calls it resting and says `rests`, once. */
const rest = (offer: RemoteOffer, rests: string): RemoteOffer => ({ ...offer, rests })

/** Whether it serves and takes a step now: one at a time, within its duty limit. A step already running goes on. */
export function rentedOffer(input: {
  machine: RentedMachine
  /** the samples of the last hour; null: they could not be read */
  samples: readonly RentedSample[] | null
  certExpiresAt: Date | null
  now: Date
}): RemoteOffer {
  const { machine, samples, certExpiresAt, now } = input
  if (machine.cooldownUntil !== null && coolingDown(machine, now)) {
    const until = whenWords(machine.cooldownUntil)
    return rest(away(`it rests until ${until}`), `it takes no new step until ${until}, so it stays in the free plan`)
  }
  if (machine.state === 'stopped') return away('it is stopped')
  if (machine.state === 'suspended' && !machine.pausedItself) return away('it was paused by hand')
  if (machine.state !== 'running' && !paused(machine)) return away(`its state is ${machine.state}`)
  if (certExpiresAt === null || certExpiresAt.getTime() - now.getTime() < CERT_USABLE_MS)
    return none('it waits for a new ssh certificate')
  if (samples === null) return none('its CPU use could not be read')
  if (meanCores(samples, DUTY_SHORT_MS, now) > DUTY_SHORT_CORES)
    return rest(
      none('its CPU use over the last 15 minutes is above one core'),
      'it ran over one core for 15 minutes, so it takes no new step and stays in the free plan',
    )
  if (meanCores(samples, DUTY_HOUR_MS, now) > DUTY_HOUR_CORES)
    return rest(
      none('it is near an hour of full load'),
      'it ran over two cores for an hour, so it takes no new step and stays in the free plan',
    )
  if (machine.state === 'running' && machine.runStartedAt !== null && machine.maxRunMinutes !== null) {
    const ends = new Date(machine.runStartedAt.getTime() + machine.maxRunMinutes * 60_000)
    if (ends.getTime() - now.getTime() < RUN_LEFT_MS)
      return rest(
        none(`its run ends at ${whenWords(ends)}`),
        `it takes no new step before ${whenWords(ends)}, when its longest run ends`,
      )
  }
  return { serving: true, offered: 1, why: machine.state === 'running' ? 'offers 1' : 'offers 1, paused' }
}
