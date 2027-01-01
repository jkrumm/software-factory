import { describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RunProcess } from '../../src/adapters/intake/process.ts'
import type { InstaboxApi, RentedConnection } from '../../src/adapters/remote/instabox-api.ts'
import { instaboxApi } from '../../src/adapters/remote/instabox-api.ts'
import { type RentedAccess, rentedAccess } from '../../src/adapters/remote/instabox-ssh.ts'
import { sshProbe } from '../../src/adapters/remote/probe.ts'
import { rentedProbe } from '../../src/adapters/remote/rented.ts'
import { trimScript } from '../../src/adapters/remote/trim.ts'
import { planningSettings } from '../../src/app/planning-settings.ts'
import type { RemoteHostProbe, RemoteProbeAnswer } from '../../src/domains/capacity/ports.ts'
import {
  certAction,
  meanCores,
  rentedOffer,
  type RentedMachine,
  type RentedSample,
} from '../../src/domains/capacity/rented.ts'
import { decideRemote, RENTED_TRIM } from '../../src/domains/capacity/remote.ts'
import { ok } from '../../src/kernel/result.ts'
import { pressureThreshold } from '../../src/kernel/remote-pressure.ts'

/** The rented machine that pauses itself (issue 13778): what keeps a step off it, and what keeps its ssh certificate. */
const NOW = new Date('2026-12-31T12:00:00Z')
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
const GIB = 1024 ** 3

const machine = (over: Partial<RentedMachine> = {}): RentedMachine => ({
  id: 'm_example',
  state: 'running',
  pausedItself: false,
  cooldownUntil: null,
  runStartedAt: at(-10),
  maxRunMinutes: 120,
  vcpus: 4,
  memMib: 8192,
  dataGib: 20,
  ...over,
})
const paused = (over: Partial<RentedMachine> = {}) => machine({ state: 'suspended', pausedItself: true, ...over })

/** Samples 30 s apart over the last `minutes`, each with `pct` of four cores busy. */
const busy = (minutes: number, pct: number): RentedSample[] =>
  Array.from({ length: minutes * 2 }, (_, i) => ({
    at: new Date(NOW.getTime() - i * 30_000),
    cpuUsedPct: pct,
    cpuCount: 4,
    memUsedBytes: GIB,
    memTotalBytes: 8 * GIB,
    dataSizeBytes: 20 * GIB,
    dataUsedBytes: 6 * GIB,
  })).reverse()

const offer = (over: { machine?: RentedMachine; samples?: RentedSample[] | null; cert?: Date | null } = {}) =>
  rentedOffer({
    machine: over.machine ?? machine(),
    samples: over.samples === undefined ? [] : over.samples,
    certExpiresAt: over.cert === undefined ? at(600) : over.cert,
    now: NOW,
  })

describe('what the machine offers', () => {
  test('running or paused by idling, it takes one step', () => {
    expect(offer()).toEqual({ serving: true, offered: 1, why: 'offers 1' })
    expect(offer({ machine: paused() })).toEqual({ serving: true, offered: 1, why: 'offers 1, paused' })
  })

  test('in a cooldown it is away, with the time it rests until', () => {
    const found = offer({ machine: paused({ cooldownUntil: at(10) }) })
    expect(found).toMatchObject({ serving: false, offered: 0 })
    expect(found.why).toStartWith('it rests until ')
    expect(found.rests).toStartWith('it takes no new step until ')
    // the cooldown over, ssh resumes it again
    expect(offer({ machine: paused({ cooldownUntil: at(-1) }) }).offered).toBe(1)
  })

  test('stopped, paused by hand or on the way, it is away', () => {
    expect(offer({ machine: machine({ state: 'stopped' }) })).toMatchObject({ serving: false, why: 'it is stopped' })
    expect(offer({ machine: machine({ state: 'suspended' }) })).toMatchObject({
      serving: false,
      why: 'it was paused by hand',
    })
    expect(offer({ machine: machine({ state: 'starting' }) })).toMatchObject({ serving: false })
  })

  test('over one core for the last quarter hour it takes no new step', () => {
    // 30 percent of four cores is 1.2 of them
    expect(offer({ samples: busy(15, 30) })).toMatchObject({
      serving: true,
      offered: 0,
      rests: 'it ran over one core for 15 minutes, so it takes no new step and stays in the free plan',
    })
    expect(offer({ samples: busy(15, 20) }).offered).toBe(1)
    // a short burst of full load averages out, and paused time counts as idle
    expect(offer({ samples: busy(3, 100) }).offered).toBe(1)
    expect(meanCores(busy(15, 50), 900_000, NOW)).toBeCloseTo(2)
  })

  test('near an hour of full load it takes none, whatever the last quarter hour says', () => {
    const early = busy(60, 100).filter((s) => s.at.getTime() < at(-15).getTime())
    expect(offer({ samples: early })).toMatchObject({ offered: 0, why: 'it is near an hour of full load' })
  })

  test('unread figures, a certificate about to end and a run about to end take no step', () => {
    expect(offer({ samples: null }).offered).toBe(0)
    // what it cannot read or do is no rest
    expect(offer({ samples: null }).rests).toBeUndefined()
    expect(offer({ machine: machine({ state: 'stopped' }) }).rests).toBeUndefined()
    expect(offer({ cert: null }).offered).toBe(0)
    expect(offer({ cert: at(30) }).offered).toBe(0)
    expect(offer({ machine: machine({ runStartedAt: at(-110) }) }).offered).toBe(0)
  })

  test('its one slot taken, placement sends no second step', () => {
    const decided = decideRemote({
      reading: {
        at: NOW,
        cores: 4,
        load1: 0,
        ramMib: 8192,
        availableMib: 7000,
        diskSizeBytes: 20 * GIB,
        diskUsedBytes: 6 * GIB,
        memoryPressure: 0,
        ioPressure: 0,
      },
      now: NOW,
      holders: [{ peakMib: 1000, heldMib: 0, cores: 1 }],
      step: { peakMib: 1000, cores: 1 },
      copyExists: true,
      pressure: pressureThreshold(null),
      host: 'instabox',
      offer: offer(),
    })
    expect(decided).toMatchObject({ grant: false, kind: 'offered' })
  })
})

describe('the certificate', () => {
  test('is renewed while the machine runs, half a day before it ends', () => {
    expect(certAction({ machine: machine(), expiresAt: null, now: NOW })).toBe('issue')
    expect(certAction({ machine: machine(), expiresAt: at(11 * 60), now: NOW })).toBe('issue')
    expect(certAction({ machine: machine(), expiresAt: at(13 * 60), now: NOW })).toBe('none')
  })

  test('about to end on a paused machine, the machine is resumed for a new one, never in a cooldown', () => {
    expect(certAction({ machine: paused(), expiresAt: at(3 * 60), now: NOW })).toBe('none')
    expect(certAction({ machine: paused(), expiresAt: at(60), now: NOW })).toBe('resume')
    expect(certAction({ machine: paused({ cooldownUntil: at(10) }), expiresAt: null, now: NOW })).toBe('none')
    expect(certAction({ machine: machine({ state: 'stopped' }), expiresAt: null, now: NOW })).toBe('none')
  })
})

const CONNECTION: RentedConnection = {
  certificate: 'ssh-ed25519-cert-v01@example.com AAAAexample',
  expiresAt: at(24 * 60).toISOString(),
  host: 'ssh.example.com',
  port: 2222,
  username: 'm_example',
  hostTrust: { publicKey: 'ssh-ed25519 AAAAexample' },
}

/** A probe over fakes: `found` is the machine the API reports, `seen` what was asked of it. */
function world(found: () => RentedMachine, options: { cert?: Date | null; asked?: RemoteProbeAnswer } = {}) {
  const seen: string[] = []
  let cert = options.cert === undefined ? at(20 * 60) : options.cert
  const api: InstaboxApi = {
    find: async () => ok(found()),
    samples: async () => ok([]),
    resume: async () => {
      seen.push('resume')
      return ok(undefined)
    },
    connect: async () => {
      seen.push('connect')
      return ok(CONNECTION)
    },
    create: async () => ok(undefined),
    any: async () => ok(true),
  }
  const access: RentedAccess = {
    expiresAt: async () => cert,
    publicKey: async () => ok('ssh-ed25519 AAAAexample'),
    keep: async (_machine, connection) => {
      cert = new Date(connection.expiresAt)
      return ok(undefined)
    },
  }
  const inner: RemoteHostProbe = {
    latest: () => {
      seen.push('ssh')
      return options.asked ?? null
    },
    peek: () => null,
  }
  const probe = rentedProbe({ name: 'instabox', inner, api, access, now: () => NOW })
  return { probe, seen }
}

describe('the probe', () => {
  test('a paused machine is read from the API alone, and nothing wakes it', async () => {
    const { probe, seen } = world(() => paused())
    const answer = await probe.look?.()
    expect(answer?.offer).toMatchObject({ serving: true, offered: 1 })
    expect(answer?.reading).toMatchObject({ cores: 4, load1: 0, ramMib: 8192, memoryPressure: 0 })
    expect(seen).toEqual([])
  })

  test('a machine that paused under a running step is not woken by the probe', async () => {
    const { probe, seen } = world(() => paused())
    probe.latest(new Set(['1-slot']))
    await probe.look?.()
    expect(seen).toEqual([])
  })

  test('a full disk has it asked once an hour with no step on it, paused or not, so it is trimmed', async () => {
    let time = NOW.getTime()
    let asks = 0
    let trims = 0
    const probe = rentedProbe({
      name: 'instabox',
      inner: {
        latest: () => {
          asks++
          return null
        },
        trim: () => {
          trims++
        },
      },
      api: {
        find: async () => ok(paused()),
        samples: async () => ok(busy(1, 0).map((s) => ({ ...s, dataUsedBytes: 19 * GIB }))),
        resume: async () => ok(undefined),
        connect: async () => ok(CONNECTION),
        create: async () => ok(undefined),
        any: async () => ok(true),
      },
      access: { expiresAt: async () => at(20 * 60), publicKey: async () => ok(''), keep: async () => ok(undefined) },
      now: () => new Date(time),
    })
    const pass = async (after: number) => {
      time = NOW.getTime() + after
      probe.latest(new Set())
      await probe.look?.()
    }
    await pass(0)
    await pass(10 * 60_000)
    expect([asks, trims]).toEqual([1, 1])
    await pass(61 * 60_000)
    expect([asks, trims]).toEqual([2, 2])
  })

  test('running with a step on it, it is asked over ssh too, and the offer stays the API’s', async () => {
    const asked: RemoteProbeAnswer = {
      reading: {
        at: NOW,
        cores: 4,
        load1: 3,
        ramMib: 8000,
        availableMib: 3000,
        diskSizeBytes: 100,
        diskUsedBytes: 50,
        memoryPressure: 0,
        ioPressure: 0,
      },
      copies: ['a'],
      steps: [],
    }
    const { probe, seen } = world(() => machine(), { asked })
    probe.latest(new Set(['1-slot']))
    const answer = await probe.look?.()
    expect(answer?.reading.load1).toBe(3)
    expect(answer?.offer?.offered).toBe(1)
    expect(seen).toEqual(['ssh'])
  })

  test('just after its last step, ssh is asked once more, for the retention', async () => {
    let time = NOW.getTime()
    const seen: number[] = []
    const probe = rentedProbe({
      name: 'instabox',
      inner: {
        latest: (live) => {
          seen.push(live?.size ?? -1)
          return null
        },
      },
      api: {
        find: async () => ok(machine()),
        samples: async () => ok([]),
        resume: async () => ok(undefined),
        connect: async () => ok(CONNECTION),
        create: async () => ok(undefined),
        any: async () => ok(true),
      },
      access: { expiresAt: async () => at(20 * 60), publicKey: async () => ok(''), keep: async () => ok(undefined) },
      now: () => new Date(time),
    })
    const pass = async (live: string[], after: number) => {
      time = NOW.getTime() + after
      probe.latest(new Set(live))
      await probe.look?.()
    }
    await pass(['1-slot'], 0)
    await pass([], 60_000)
    await pass([], 180_000)
    expect(seen).toEqual([1, 0])
  })

  test('a running machine gets a new certificate before the old one ends', async () => {
    const { probe, seen } = world(() => machine(), { cert: at(60) })
    const answer = await probe.look?.()
    expect(seen).toEqual(['connect'])
    expect(answer?.offer?.offered).toBe(1)
  })

  test('a paused machine whose certificate ends is resumed for a new one', async () => {
    const { probe, seen } = world(() => paused(), { cert: null })
    const answer = await probe.look?.()
    expect(seen).toEqual(['resume'])
    expect(answer?.offer).toMatchObject({ offered: 0, why: 'it waits for a new ssh certificate' })
  })

  test('without an API key it serves nothing and says why', async () => {
    const probe = rentedProbe({
      name: 'instabox',
      inner: { latest: () => null },
      api: null,
      access: { expiresAt: async () => null, publicKey: async () => ok(''), keep: async () => ok(undefined) },
      now: () => NOW,
    })
    expect((await probe.look?.())?.offer).toEqual({
      serving: false,
      offered: 0,
      why: 'FACTORY_INSTABOX_KEY is not set',
    })
  })
})

describe('the ssh access', () => {
  test('writes an alias that holds the certificate and no secret of the account', async () => {
    const home = await mkdtemp(join(tmpdir(), 'rented-'))
    try {
      const run: RunProcess = async (command) => {
        const path = command.at(-1) ?? ''
        await Bun.write(path, 'private')
        await Bun.write(`${path}.pub`, 'ssh-ed25519 AAAAexample factory\n')
        return { exit: 0, stdout: '' }
      }
      const access = rentedAccess({ home, alias: 'factory-instabox', run })
      expect(await access.expiresAt('m_example')).toBeNull()
      expect(await access.publicKey()).toEqual(ok('ssh-ed25519 AAAAexample factory'))
      await access.keep('m_example', CONNECTION)
      const config = await readFile(join(home, '.ssh/factory-instabox/config'), 'utf8')
      expect(config).toContain('Host factory-instabox')
      expect(config).toContain('User m_example')
      expect(await readFile(join(home, '.ssh/factory-instabox/known_hosts'), 'utf8')).toBe(
        '@cert-authority [ssh.example.com]:2222 ssh-ed25519 AAAAexample\n',
      )
      expect((await stat(join(home, '.ssh/factory-instabox'))).mode & 0o777).toBe(0o700)
      expect(await access.expiresAt('m_example')).toEqual(new Date(CONNECTION.expiresAt))
      // another machine's certificate is none for this one
      expect(await access.expiresAt('m_other')).toBeNull()
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe('the API', () => {
  test('sends the key as a header, and an idempotency key on a change', async () => {
    const sent: { url: string; headers: Record<string, string> }[] = []
    const fake = (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: init.headers as Record<string, string> })
      return new Response(JSON.stringify(init.method === 'POST' ? {} : { machines: [], nextCursor: null }))
    }) as unknown as typeof fetch
    const api = instaboxApi({ key: 'key', fetch: fake, uuid: () => 'once' })
    expect(await api.find('factory-steps')).toEqual(ok(null))
    await api.resume('m_example')
    expect(sent[0]?.headers).toEqual({ Authorization: 'Bearer key' })
    expect(sent[1]?.headers['Idempotency-Key']).toBe('once')
  })

  test('a refused call is an error that names no machine', async () => {
    const fake = (async () => new Response('no', { status: 403 })) as unknown as typeof fetch
    const failed = await instaboxApi({ key: 'key', fetch: fake }).resume('m_example')
    expect(failed).toMatchObject({
      ok: false,
      error: { detail: 'InstaBox POST /machines/<machine>/resume answered 403' },
    })
  })
})

describe('the settings', () => {
  const hosts = (entry: object) => ({
    FACTORY_STEP_HOSTS: JSON.stringify([{ name: 'instabox', target: 'factory-instabox', projects: ['a'], ...entry }]),
    FACTORY_INSTABOX_KEY: 'key',
    HOME: '/home/someone',
  })

  test('take a rented host and its key', () => {
    const settings = planningSettings(hosts({ kind: 'rented' }))
    expect(settings.stepHosts[0]).toMatchObject({ name: 'instabox', kind: 'rented' })
    expect(settings.instaboxKey).toBe('key')
  })

  test('refuse every followed project on it', () => {
    expect(() => planningSettings(hosts({ kind: 'rented', projects: ['*'] }))).toThrow('names its projects one by one')
  })

  test('refuse a lead or a docker endpoint on it', () => {
    expect(() => planningSettings(hosts({ kind: 'rented', docker: 'unix:///var/run/docker.sock' }))).toThrow(
      'a rented host takes no lead',
    )
  })
})

const PROBE_OUT = [
  '12',
  '0.81 1.02 1.20 2/900 12345',
  'MemTotal:       24607744 kB',
  'MemAvailable:   18874368 kB',
  '190052302848 133136662528',
  'psi-memory some avg10=0.00',
  'psi-io some avg10=0.00',
  'copies ',
].join('\n')

describe('what a rented machine keeps on its small disk', () => {
  test('the probe over ssh trims with the lines it is given', async () => {
    const scripts: string[] = []
    const run: RunProcess = async (command) => {
      scripts.push(command.at(-1) ?? '')
      return { exit: 0, stdout: PROBE_OUT }
    }
    const probe = sshProbe({ target: 'rented', smallDisk: true, run })
    await probe.look?.()
    await Bun.sleep(5)
    expect(scripts.join('\n')).toContain('limit=2gb; [ "$tight" = 0 ] || limit=1gb')
  })

  test('its build cache is held far under the VPS ceiling, and trimmed hard from an earlier line', () => {
    const script = trimScript({ stepLabel: 'factory.step', ...RENTED_TRIM })
    expect(script).toContain('limit=2gb; [ "$tight" = 0 ] || limit=1gb')
    expect(script).toContain('-le 60 ] || tight=1')
    expect(script).toContain(`-gt ${RENTED_TRIM.imagesCapGib * 1024 * 1024} ] || break`)
  })
})
