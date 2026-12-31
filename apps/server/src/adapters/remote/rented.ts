/**
 * A rented machine as a step host (issue 13778). Its state comes from the provider's API, which never wakes it; ssh
 * (`sshProbe`) asks it only while a step is on it and shortly after, so idle it pauses itself. A step's ssh resumes it. The certificate
 * that ssh uses is renewed here, while the machine runs.
 */
import {
  certAction,
  DUTY_HOUR_MS,
  rentedOffer,
  type RentedMachine,
  type RentedSample,
} from '../../domains/capacity/rented.ts'
import type { RemoteHostProbe, RemoteProbeAnswer } from '../../domains/capacity/ports.ts'
import { hostLabel, REMOTE_READING_MAX_AGE_MS, RENTED_MACHINE, type RemoteOffer } from '../../kernel/step-hosts.ts'
import type { InstaboxApi } from './instabox-api.ts'
import type { RentedAccess } from './instabox-ssh.ts'

/** How often the provider is asked at most. */
const PROBE_EVERY_MS = 30_000
/** How often a resume for a new certificate is asked for at most. */
const RESUME_EVERY_MS = 300_000
/** How long ssh still asks after the last step left: the retention runs only on a machine with no step running. */
const AFTER_STEP_MS = 90_000
const MIB = 1024 ** 2
/** What the idle machine holds of its memory, for a reading of one that is paused. */
const IDLE_USED_MIB = 1024

export function rentedProbe(input: {
  name: string
  /** the probe over ssh, asked only while a step is on the machine */
  inner: RemoteHostProbe
  /** null: no API key is set */
  api: InstaboxApi | null
  access: RentedAccess
  now?: () => Date
  log?: (line: string) => void
  state?: (line: string) => void
}): RemoteHostProbe {
  const now = input.now ?? (() => new Date())
  const label = hostLabel(input.name)
  let answer: RemoteProbeAnswer | null = null
  let askedAt = 0
  let resumedAt = 0
  let steppedAt = 0
  let running: Promise<void> | null = null
  let failed = false
  let held: { ids: readonly string[]; at: number } | null = null
  // the figures of the last samples that had them, for the reading of a paused machine
  let disk: { size: number; used: number } | null = null

  const fail = (why: string): null => {
    if (!failed) input.log?.(`${label}: ${why}`)
    return null
  }
  /** Renews the certificate, or resumes the machine so that the next pass can. */
  const renew = async (machine: RentedMachine, at: Date): Promise<Date | null> => {
    const expiresAt = await input.access.expiresAt(machine.id)
    const action = certAction({ machine, expiresAt, now: at })
    if (action === 'none' || input.api === null) return expiresAt
    if (action === 'resume') {
      if (at.getTime() - resumedAt < RESUME_EVERY_MS) return expiresAt
      resumedAt = at.getTime()
      const resumed = await input.api.resume(machine.id)
      if (!resumed.ok) input.log?.(`${label}: ${resumed.error.detail}`)
      else input.state?.(`${label} is resumed for a new ssh certificate`)
      return expiresAt
    }
    const key = await input.access.publicKey()
    if (!key.ok) {
      input.log?.(`${label}: ${key.error.detail}`)
      return expiresAt
    }
    const connection = await input.api.connect(machine.id, key.value)
    if (!connection.ok) {
      input.log?.(`${label}: ${connection.error.detail}`)
      return expiresAt
    }
    const kept = await input.access.keep(machine.id, connection.value)
    if (!kept.ok) {
      input.log?.(`${label}: ${kept.error.detail}`)
      return expiresAt
    }
    return new Date(connection.value.expiresAt)
  }

  /** The reading of a machine not asked over ssh: what the provider knows, at rest where it is paused. */
  const synthesized = (
    machine: RentedMachine,
    samples: readonly RentedSample[] | null,
    offer: RemoteOffer,
    at: Date,
  ): RemoteProbeAnswer => {
    const latest = machine.state === 'running' ? samples?.at(-1) : undefined
    const sized = samples?.findLast((s) => s.dataUsedBytes !== undefined)
    if (sized?.dataUsedBytes !== undefined) disk = { size: sized.dataSizeBytes, used: sized.dataUsedBytes }
    const ramMib = machine.memMib
    return {
      reading: {
        at,
        cores: machine.vcpus,
        load1: latest ? (latest.cpuUsedPct / 100) * latest.cpuCount : 0,
        ramMib,
        availableMib: latest
          ? Math.round((latest.memTotalBytes - latest.memUsedBytes) / MIB)
          : Math.max(0, ramMib - IDLE_USED_MIB),
        diskSizeBytes: disk?.size ?? machine.dataGib * 1024 * MIB,
        diskUsedBytes: disk?.used ?? 0,
        // no production runs there to squeeze
        memoryPressure: 0,
        ioPressure: 0,
      },
      copies: input.inner.peek?.()?.copies ?? [],
      steps: [],
      offer,
    }
  }

  const unserved = (why: string, at: Date): RemoteProbeAnswer => ({
    reading: {
      at,
      cores: 1,
      load1: 0,
      ramMib: 1,
      availableMib: 0,
      diskSizeBytes: 1,
      diskUsedBytes: 0,
      memoryPressure: 0,
      ioPressure: 0,
    },
    copies: [],
    steps: [],
    offer: { serving: false, offered: 0, why },
  })

  const read = async (live: ReadonlySet<string> | null): Promise<RemoteProbeAnswer | null> => {
    const at = now()
    if (input.api === null) return unserved('FACTORY_INSTABOX_KEY is not set', at)
    const found = await input.api.find(RENTED_MACHINE)
    if (!found.ok) return fail(found.error.detail)
    const machine = found.value
    if (machine === null) return unserved(`there is no machine named ${RENTED_MACHINE}`, at)
    const sampled = await input.api.samples(machine.id, new Date(at.getTime() - DUTY_HOUR_MS))
    if (!sampled.ok) input.log?.(`${label}: ${sampled.error.detail}`)
    const samples = sampled.ok ? sampled.value : null
    const certExpiresAt = await renew(machine, at)
    const offer = rentedOffer({ machine, samples, certExpiresAt, now: at })
    const made = synthesized(machine, samples, offer, at)
    // a step is on it, or one whose slot is gone still has its container there: ssh is asked, which keeps it awake
    const orphan = live !== null && (input.inner.peek?.()?.steps.some((s) => !live.has(s.id)) ?? false)
    if ((live?.size ?? 0) > 0) steppedAt = at.getTime()
    const due = (live?.size ?? 0) > 0 || orphan || at.getTime() - steppedAt < AFTER_STEP_MS
    if (machine.state !== 'running' || !offer.serving || !due) return made
    const asked = input.inner.latest(live)
    const fresh = asked !== null && at.getTime() - asked.reading.at.getTime() <= REMOTE_READING_MAX_AGE_MS
    return fresh ? { ...asked, offer } : made
  }

  const refresh = async (live: ReadonlySet<string> | null): Promise<void> => {
    const next = await read(live)
    if (next === null) {
      failed = true
      return
    }
    if (failed) input.state?.(`${label}: InstaBox answers again`)
    failed = false
    answer = next
  }
  const ask = (live: ReadonlySet<string> | null): RemoteProbeAnswer | null => {
    const t = now().getTime()
    if (running === null && t - askedAt >= PROBE_EVERY_MS) {
      askedAt = t
      running = refresh(live === null ? null : new Set(live))
        .catch((error: unknown) => input.log?.(`${label}: probe failed: ${String(error)}`))
        .finally(() => {
          running = null
        })
    }
    return answer
  }
  return {
    latest(live) {
      if (live !== null) held = { ids: [...live], at: now().getTime() }
      return ask(live)
    },
    peek: () => answer,
    trim: () => input.inner.trim?.(),
    async look() {
      ask(held && now().getTime() - held.at < PROBE_EVERY_MS ? new Set(held.ids) : null)
      const old = answer === null || now().getTime() - answer.reading.at.getTime() > REMOTE_READING_MAX_AGE_MS
      if (old && !failed) await running
      return answer
    },
  }
}
