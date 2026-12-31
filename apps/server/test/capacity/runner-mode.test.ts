import { describe, expect, test } from 'bun:test'
import type { RunProcess } from '../../src/adapters/intake/process.ts'
import { sshProbe } from '../../src/adapters/remote/probe.ts'
import {
  offerOf,
  parseMacDisk,
  parseMacReading,
  parseTrimmed,
  parseRunnerStatus,
  readRunnerStatus,
  runnerScript,
  sshMacbookControl,
  STATUS_COMMAND,
} from '../../src/adapters/remote/runner-mode.ts'
import { macbookRoutes } from '../../src/api/macbook.ts'
import { macbookMode } from '../../src/app/macbook-mode.ts'
import type { NewChange } from '../../src/domains/improve/changes.ts'
import { ok } from '../../src/kernel/result.ts'
import { trimScript } from '../../src/adapters/remote/trim.ts'
import { decideRemote, type RemoteReading } from '../../src/domains/capacity/remote.ts'
import { pressureThreshold } from '../../src/kernel/remote-pressure.ts'
import { DRAIN_MAX_MS, TRIM_OVERDUE_MS, trimDrain } from '../../src/adapters/remote/trim-due.ts'
import { MAC_DISK_REASON, stepHostLineText } from '../../src/kernel/host-lines.ts'
import { diskFullWhy, idleCores } from '../../src/kernel/step-hosts.ts'
import { loadOf } from '../../src/read/machines.ts'

/** The MacBook as a step host (issue 4024): its runner mode's word on whether it serves, and how the probe and the retention treat it. */
const AT = new Date('2026-12-01T12:00:00Z')
const DOCKER = 'unix:///Users/someone/.colima/steps/docker.sock'

/** What ssh wrote on stderr beside a good answer (captured 31 Dec), after the status as `runHelper` joins the two. */
const SHARED_CONNECTION_REFUSED = [
  'mux_client_request_session: session request failed: Session open refused by peer',
  'ControlSocket /Users/someone/.ssh/cm/someone@laptop:22 already exists, disabling multiplexing',
  '',
].join('\n')

const status = (over: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) => ({
  schema: 2,
  at: '2026-12-01T12:00:00Z',
  mode: 'auto',
  state: 'serving',
  eligible: true,
  reasons: [],
  home: true,
  power: 'ac',
  lidClosed: false,
  idleSeconds: 0,
  vm: { profile: 'steps', running: true, cpus: 8, memoryGiB: 16, docker: DOCKER, arch: 'aarch64' },
  slots: { offered: 4, inUse: 1, why: 'idle', ...slots },
  factoryLastSeen: null,
  ...over,
})

describe('the status of runner mode', () => {
  test('serving offers what slots.offered says, with the VM socket', () => {
    const parsed = parseRunnerStatus(JSON.stringify(status()))
    expect(parsed).toMatchObject({ state: 'serving', offered: 4, vm: { running: true, cpus: 8, docker: DOCKER } })
    // idle at its keyboard: two native steps, else one
    expect(parsed && offerOf(parsed)).toEqual({
      serving: true,
      offered: 4,
      why: 'offers 4, idle',
      reasons: [],
      native: 2,
    })
    const typing = parseRunnerStatus(JSON.stringify(status({}, { why: 'in-use' })))
    expect(typing && offerOf(typing).native).toBe(1)
  })

  test("a blocked or off host serves nothing and says why in the status's words", () => {
    const blocked = parseRunnerStatus(
      JSON.stringify(status({ state: 'blocked', reasons: ['lid-closed'] }, { offered: 0 })),
    )
    expect(blocked && offerOf(blocked)).toEqual({
      serving: false,
      offered: 0,
      why: 'blocked (lid-closed)',
      reasons: ['lid-closed'],
    })
    const off = parseRunnerStatus(JSON.stringify(status({ state: 'off', reasons: ['mode-off'] }, { offered: 0 })))
    expect(off && offerOf(off).serving).toBe(false)
  })

  test('serving with the VM down serves nothing', () => {
    const down = parseRunnerStatus(
      JSON.stringify(status({ vm: { running: false, cpus: 8, memoryGiB: 16, docker: DOCKER } })),
    )
    expect(down && offerOf(down)).toMatchObject({ serving: false, offered: 0 })
  })

  test.each([
    ['not json', 'nope'],
    ['schema 1', JSON.stringify(status({ schema: 1 }))],
    ['an unknown state', JSON.stringify(status({ state: 'maybe' }))],
    ['no offered count', JSON.stringify(status({}, { offered: 'many' }))],
    ['a negative offer', JSON.stringify(status({}, { offered: -1 }))],
  ])('a reading it cannot trust is none: %s', (_name, text) => {
    expect(parseRunnerStatus(text)).toBeNull()
  })

  test('a socket outside the contract form is dropped, never put into a shell line', () => {
    const parsed = parseRunnerStatus(
      JSON.stringify(status({ vm: { running: true, cpus: 8, memoryGiB: 16, docker: "unix:///a'; rm" } })),
    )
    expect(parsed?.vm.docker).toBeNull()
    expect(parsed && offerOf(parsed).serving).toBe(false)
  })

  test('a key added later is compatible', () => {
    expect(parseRunnerStatus(JSON.stringify({ ...status(), newKey: { a: 1 } }))).not.toBeNull()
  })

  test('what ssh says beside the status does not hide it', () => {
    expect(parseRunnerStatus(`${JSON.stringify(status())}\n${SHARED_CONNECTION_REFUSED}`)).toMatchObject({
      state: 'serving',
      offered: 4,
    })
  })

  test.each([
    ['empty answer', ''],
    ['not JSON', 'nope'],
    ['refused vm.cpus', JSON.stringify(status({ vm: { running: true, cpus: 0, memoryGiB: 16, docker: DOCKER } }))],
    ['refused slots.offered', JSON.stringify(status({}, { offered: -1 }))],
  ])('a refusal names what it refused: %s', (refusal, text) => {
    expect(readRunnerStatus(text)).toBe(refusal)
  })
})

describe('a host that does not serve, or serves what it offers', () => {
  const reading: RemoteReading = {
    at: AT,
    cores: 8,
    load1: 0,
    ramMib: 16_000,
    availableMib: 15_000,
    diskSizeBytes: 900 * 1024 ** 3,
    diskUsedBytes: 500 * 1024 ** 3,
    memoryPressure: 0,
    ioPressure: 0,
  }
  const decide = (offer: Parameters<typeof decideRemote>[0]['offer'], holders: number) =>
    decideRemote({
      reading,
      now: AT,
      holders: Array.from({ length: holders }, () => ({ peakMib: 500, cores: 1 })),
      step: { peakMib: 500, cores: 1 },
      copyExists: true,
      pressure: pressureThreshold(null),
      host: 'laptop',
      offer,
    })

  test('no new grant while it does not serve', () => {
    expect(decide({ serving: false, offered: 0, why: 'blocked (lid-closed)' }, 0)).toMatchObject({
      grant: false,
      kind: 'away',
      why: 'laptop is not serving steps: blocked (lid-closed)',
    })
  })

  test('never more running steps than it offers', () => {
    const offer = { serving: true, offered: 2, why: 'offers 2' }
    expect(decide(offer, 1).grant).toBe(true)
    expect(decide(offer, 2)).toMatchObject({ grant: false, kind: 'offered' })
    // a step already running stays; offered 0 takes no new one
    expect(decide({ ...offer, offered: 0 }, 0)).toMatchObject({ grant: false, kind: 'offered' })
  })

  test('a host with no offer is decided by its reading alone', () => {
    expect(decide(undefined, 5).grant).toBe(true)
  })
})

describe('the probe of the MacBook', () => {
  const VM_OUT = [
    '8',
    '0.50 0.20 0.10 1/182 1806',
    'MemTotal:       16340440 kB',
    'MemAvailable:   15881996 kB',
    '994662584320 583527256064',
    'psi-memory some avg10=0.00',
    'psi-io some avg10=0.00',
    'copies .factory-steps/p/1',
    'step 11-abc 1764590000',
  ].join('\n')

  function harness(says: string, vm = VM_OUT) {
    const calls: string[] = []
    const asked: { script: string; expected: boolean }[] = []
    let current = says
    let vmOut = vm
    let vmExit = 0
    let trimExit = 0
    let now = AT.getTime()
    const run: RunProcess = async (command, _timeoutMs, _env, options) => {
      const script = String(command.at(-1))
      calls.push(script)
      asked.push({ script, expected: options?.expectedFailure === true })
      if (script.includes('runner-mode status')) return { exit: 0, stdout: current }
      // the trim asks the VM too: only the reading asks for its cores
      const reading = script.includes('nproc')
      return {
        exit: reading ? vmExit : trimExit,
        stdout: reading ? vmOut : 'trim: removed 0 idle slot copies and 0 bun cache entries',
      }
    }
    const logs: string[] = []
    const states: string[] = []
    const probe = sshProbe({
      target: 'laptop',
      name: 'laptop',
      kind: 'runner-mode',
      run,
      now: () => new Date(now),
      log: (l) => logs.push(l),
      state: (l) => states.push(l),
    })
    return {
      calls,
      asked,
      logs,
      states,
      set: (next: string) => {
        current = next
      },
      setVm: (next: string) => {
        vmOut = next
      },
      exitWith(exits: { vm?: number; trim?: number }) {
        vmExit = exits.vm ?? vmExit
        trimExit = exits.trim ?? trimExit
      },
      probe,
      later(ms: number) {
        now += ms
      },
      async ask(live: ReadonlySet<string> | null = null) {
        now += 31_000
        probe.latest(live)
        await Bun.sleep(10)
        return probe.peek?.() ?? null
      },
    }
  }

  // the VM's CPU counters, two readings apart, whose busy share is `pct`
  const busyVm = (pct: number) => `${VM_OUT}\ncpu  0 0 0 0 0 0 0 0 0 0\ncpu  ${pct} 0 0 ${100 - pct} 0 0 0 0 0 0`

  test('a served reading carries the mean of its last busy shares, from three readings under three minutes old', async () => {
    const h = harness(JSON.stringify(status()))
    const mean = async (pct: number) => {
      h.setVm(busyVm(pct))
      return (await h.ask())?.reading.cpuBusyMeanPct
    }
    expect(await mean(20)).toBeUndefined()
    expect(await mean(40)).toBeUndefined()
    expect(await mean(60)).toBe(40)
    expect(await mean(80)).toBe(50)
    // the last four only: 40, 60, 80, 100
    expect(await mean(100)).toBe(70)
    // four readings of 31 s and more: the three minutes have passed for all of them
    h.later(4 * 60_000)
    expect(await mean(10)).toBeUndefined()
  })

  test("a served reading carries the Mac's figures, and null where they did not come", async () => {
    const h = harness(
      JSON.stringify(status()),
      `${VM_OUT}\nmac 12 { 40.00 39.00 41.00 }\nmac-cpu CPU usage: 50.0% user, 20.0% sys, 30.0% idle`,
    )
    expect((await h.ask())?.reading.mac).toEqual({ cores: 12, load1: 40, cpuBusyPct: 70 })
    h.setVm(VM_OUT)
    expect((await h.ask())?.reading.mac).toBeNull()
  })

  test('a host that stops serving empties its busy shares', async () => {
    const h = harness(JSON.stringify(status()))
    for (const pct of [20, 40]) {
      h.setVm(busyVm(pct))
      await h.ask()
    }
    h.setVm(busyVm(60))
    expect((await h.ask())?.reading.cpuBusyMeanPct).toBe(40)
    h.set(JSON.stringify(status({ state: 'blocked', reasons: ['lid-closed'] }, { offered: 0 })))
    expect((await h.ask())?.reading.cpuBusyMeanPct).toBeUndefined()
    // back at one reading: the 60 and 20 of before are gone, so no mean
    h.set(JSON.stringify(status()))
    h.setVm(busyVm(90))
    expect((await h.ask())?.reading.cpuBusyMeanPct).toBeUndefined()
  })

  test('asks the status first, as one sh -c word, and reads the VM only while it serves', async () => {
    const h = harness(JSON.stringify(status()))
    const answer = await h.ask()
    expect(h.calls[0]).toBe(`sh -c '${STATUS_COMMAND}'`)
    expect(answer).toMatchObject({
      offer: { serving: true, offered: 4 },
      docker: DOCKER,
      copies: ['.factory-steps/p/1'],
      steps: [{ id: '11-abc', startedMs: 1_764_590_000_000 }],
      reading: { cores: 8, ramMib: 15_957, memoryPressure: 0, ioPressure: 0 },
    })
    expect(h.calls[1]).toContain('colima ssh -p steps --')
    expect(h.calls[1]).toContain(DOCKER)
  })

  test('a blocked host is answered from the status alone: no VM call, no trim', async () => {
    const h = harness(JSON.stringify(status({ state: 'blocked', reasons: ['lid-closed'] }, { offered: 0 })))
    const answer = await h.ask()
    expect(answer?.offer).toEqual({
      serving: false,
      offered: 0,
      why: 'blocked (lid-closed)',
      reasons: ['lid-closed'],
    })
    expect(h.calls).toHaveLength(1)
  })

  test('an unreadable status keeps the old answer and logs it as a state', async () => {
    const h = harness('nope')
    expect(await h.ask()).toBeNull()
    expect(h.states.some((l) => l.startsWith('runner-mode status of laptop failed'))).toBe(true)
    expect(h.logs).toEqual([])
  })

  test('the line says an answer was empty, or which field was refused, and never the answer', async () => {
    const h = harness('')
    await h.ask()
    h.set(JSON.stringify(status()))
    await h.ask()
    h.set(JSON.stringify(status({}, { offered: 'many' })))
    await h.ask()
    expect(h.states).toEqual([
      'runner-mode status of laptop failed (exit 0): empty answer',
      'runner-mode status of laptop answers again',
      'runner-mode status of laptop failed (exit 0): refused slots.offered',
    ])
  })

  test('an offline MacBook is one state change and back, not a line on every pass', async () => {
    const h = harness('nope')
    await h.ask()
    await h.ask()
    await h.ask()
    expect(h.states).toHaveLength(1)
    expect(h.states[0]?.startsWith('runner-mode status of laptop failed')).toBe(true)
    h.set(JSON.stringify(status()))
    await h.ask()
    expect(h.states).toHaveLength(2)
    expect(h.states[1]).toBe('runner-mode status of laptop answers again')
    expect(h.logs).toEqual([])
  })

  test('a steps VM probe lost once is a state change, three in a row one error', async () => {
    const h = harness(JSON.stringify(status()))
    h.exitWith({ vm: 255 })
    await h.ask()
    await h.ask()
    expect(h.logs).toEqual([])
    expect(h.states).toHaveLength(1)
    await h.ask()
    await h.ask()
    expect(h.logs).toHaveLength(1)
    expect(h.logs[0]).toContain('3 times in a row')
    h.exitWith({ vm: 0 })
    await h.ask()
    expect(h.states.at(-1)).toBe('steps VM probe of laptop answers again')
    h.exitWith({ vm: 255 })
    await h.ask()
    expect(h.logs).toHaveLength(1)
  })

  test('a trim the MacBook left in the middle of is a state, one that fails on it an error', async () => {
    // no running step, so a trim is due
    const h = harness(JSON.stringify(status()), VM_OUT.replace('step 11-abc 1764590000', ''))
    h.exitWith({ trim: 255 })
    await h.ask()
    expect(h.logs).toEqual([])
    expect(h.states.some((l) => l.startsWith('step host trim of laptop failed (exit 255)'))).toBe(true)
    for (let i = 0; i < 2; i++) {
      h.later(3_600_000)
      await h.ask()
    }
    expect(h.logs).toHaveLength(1)
    expect(h.logs[0]).toContain('3 times in a row')
    h.exitWith({ trim: 1 })
    h.later(3_600_000)
    await h.ask()
    expect(h.logs.some((l) => l.startsWith('step host trim of laptop failed (exit 1)'))).toBe(true)
  })

  test('only the status ask of a MacBook is an expected failure', async () => {
    const h = harness(JSON.stringify(status()))
    await h.ask()
    await Bun.sleep(20)
    const asks = h.asked.filter((c) => c.script.includes('runner-mode status'))
    expect(asks).toHaveLength(1)
    expect(asks[0]?.expected).toBe(true)
    expect(h.asked.filter((c) => !c.script.includes('runner-mode status')).some((c) => c.expected)).toBe(false)
  })

  test('a steps VM whose docker disk is 93 % full gives a host that takes nothing, with the reason', async () => {
    const h = harness(JSON.stringify(status()), VM_OUT.replace('994662584320 583527256064', '100000000000 93000000000'))
    const answer = await h.ask()
    if (!answer) throw new Error('no answer')
    expect(
      decideRemote({
        reading: answer.reading,
        now: answer.reading.at,
        holders: [],
        step: { peakMib: 500, cores: 1 },
        copyExists: true,
        pressure: pressureThreshold(null),
        host: 'laptop',
        offer: answer.offer,
      }),
    ).toMatchObject({ grant: false, kind: 'disk', why: 'laptop disk would be 93 % full, over its ceiling of 92 %' })
    expect(diskFullWhy(answer.reading)).toContain('93 % full')
  })

  test('crossing the disk line or a step that found it full trims before the hour is over', async () => {
    const idle = VM_OUT.replace('step 11-abc 1764590000', '')
    const h = harness(JSON.stringify(status()), idle)
    const trims = () => h.calls.filter((c) => c.includes('unregister()')).length
    await h.ask()
    await Bun.sleep(20)
    expect(trims()).toBe(1)
    await h.ask()
    expect(trims()).toBe(1)
    h.probe.trim?.()
    h.later(600_000)
    await h.ask()
    await Bun.sleep(20)
    expect(trims()).toBe(2)
  })

  test('beside a running step only a VM over the disk line is trimmed', async () => {
    const trims = async (vm: string): Promise<number> => {
      const h = harness(JSON.stringify(status()), vm)
      await h.ask()
      await Bun.sleep(20)
      return h.calls.filter((c) => c.includes('unregister()')).length
    }
    expect(await trims(VM_OUT)).toBe(0)
    expect(await trims(VM_OUT.replace('994662584320 583527256064', '100000000000 80000000000'))).toBe(1)
  })

  test('an overdue MacBook takes no new step, and is trimmed once its last one ended', async () => {
    const idle = VM_OUT.replace('step 11-abc 1764590000', '')
    const h = harness(JSON.stringify(status()), `${VM_OUT}\ntrimmed never`)
    const trims = () => h.calls.filter((c) => c.includes('unregister()')).length
    expect((await h.ask())?.offer).toMatchObject({
      serving: true,
      offered: 0,
      why: 'it takes no new step until its caches are trimmed, once a day',
    })
    // a step still runs
    expect(trims()).toBe(0)
    h.setVm(`${idle}\ntrimmed never`)
    await h.ask()
    await Bun.sleep(20)
    expect(trims()).toBe(1)
    h.setVm(`${idle}\ntrimmed ${Math.round((AT.getTime() + 90_000) / 1000)}`)
    expect((await h.ask())?.offer?.offered).toBe(4)
  })

  test('a trim beside steps during the drain does not stand for the whole one', async () => {
    const full = VM_OUT.replace('994662584320 583527256064', '100000000000 80000000000')
    const h = harness(JSON.stringify(status()), `${full}\ntrimmed never`)
    const trims = () => h.calls.filter((c) => c.includes('unregister()')).length
    await h.ask()
    await Bun.sleep(20)
    expect(trims()).toBe(1)
    h.setVm(`${full.replace('step 11-abc 1764590000', '')}\ntrimmed never`)
    await h.ask()
    await Bun.sleep(20)
    expect(trims()).toBe(2)
  })

  test('its retention leaves the home alone, works on the step root, and uses the VM socket', async () => {
    const h = harness(JSON.stringify(status()), VM_OUT.replace('step 11-abc 1764590000', ''))
    await h.ask()
    await Bun.sleep(20)
    const trim = h.calls.find((c) => c.includes('unregister()'))
    expect(trim).toBeDefined()
    expect(trim).toContain(DOCKER)
    expect(trim).toContain('.factory-steps/*/[0-9]*.run')
    expect(trim).not.toContain('exp[0-9]*')
    expect(h.calls.some((c) => c.includes('exp-sweep'))).toBe(false)
  })

  test('removes a container whose slot is gone, through the VM socket', async () => {
    const h = harness(JSON.stringify(status()))
    await h.ask(new Set(['someone-else']))
    expect(h.calls.at(-1)).toContain('docker rm -f factory-step-11-abc')
    expect(h.calls.at(-1)).toContain(DOCKER)
  })
})

describe("the Mac's own disk (the steps VM's disk file and the step folder lie on it)", () => {
  const GB = 1000 ** 3
  const reading = (macDiskFreeBytes: number | null): RemoteReading => ({
    at: AT,
    cores: 8,
    load1: 0,
    ramMib: 16_000,
    availableMib: 15_000,
    diskSizeBytes: 100 * GB,
    diskUsedBytes: 50 * GB,
    memoryPressure: 0,
    ioPressure: 0,
    macDiskFreeBytes,
  })
  const decide = (free: number | null) =>
    decideRemote({
      reading: reading(free),
      now: AT,
      holders: [],
      step: { peakMib: 500, cores: 1 },
      copyExists: true,
      pressure: pressureThreshold(null),
      host: 'laptop',
      offer: { serving: true, offered: 4, why: 'offers 4' },
    })

  test('under 50 GB free no step is placed, and the refusal names its disk; over it steps go there', () => {
    expect(decide(42 * GB)).toEqual({
      grant: false,
      kind: 'disk',
      why: 'laptop: its own disk has 42 GB free, under 50 GB: it takes no step',
    })
    expect(diskFullWhy(reading(42 * GB))).toContain('its own disk has 42 GB free')
    expect(decide(51 * GB).grant).toBe(true)
    // unread is said on the machine's page, and holds no step
    expect(decide(null).grant).toBe(true)
  })

  test("is read from the data volume's df line, never zero", () => {
    expect(parseMacDisk('mac-disk /dev/disk3s1 971350180 866305304 80516320 92% /System/Volumes/Data')).toBe(
      80516320 * 1024,
    )
    expect(parseMacDisk('mac-disk ')).toBeNull()
  })

  test('a host state with a low Mac disk is a line at once', () => {
    const state = { host: 'laptop', idleSince: AT, reasons: [MAC_DISK_REASON], answered: true }
    expect(stepHostLineText(state, null, AT)).toContain('its own disk has under 50 GB free')
  })
})

describe('a trim that was put off because steps ran', () => {
  const HOUR = 3_600_000
  const at = AT.getTime()

  test('empties the host after a day without a whole trim, and gives up when none comes of it', () => {
    const drain = trimDrain()
    expect(drain.since(at - HOUR, at)).toBeNull()
    expect(drain.since(at - TRIM_OVERDUE_MS, at)).toBe(at)
    // the trim ran: its stamp is fresh
    expect(drain.since(at + 60_000, at + 120_000)).toBeNull()
    // no stamp ever, and nothing comes of the drain: the host takes steps again, and drains again later
    expect(drain.since('never', at + HOUR)).toBe(at + HOUR)
    expect(drain.since('never', at + HOUR + DRAIN_MAX_MS)).toBeNull()
    expect(drain.since('never', at + 2 * HOUR)).toBeNull()
    expect(drain.since('never', at + 6 * HOUR)).toBe(at + 6 * HOUR)
  })

  test('the stamp is read from the probe, and a probe that does not say it holds nothing', () => {
    expect(parseTrimmed('trimmed 1764590000')).toBe(1764590000_000)
    expect(parseTrimmed('trimmed never')).toBe('never')
    expect(parseTrimmed('8')).toBeUndefined()
  })

  test("a whole trim leaves the stamp, and every trim of a MacBook gives the VM's freed blocks back", () => {
    const mac = trimScript({ stepLabel: 'factory.step', volumes: true, root: '.factory-steps', scratch: false })
    expect(mac).toContain('touch .factory-steps/.trimmed')
    expect(mac).toContain('colima ssh -p steps -- sudo -n fstrim /var/lib/docker')
    expect(trimScript({ stepLabel: 'factory.step' })).not.toContain('fstrim')
  })
})

describe("the Mac's own processors (the VM sees nothing of what runs beside it)", () => {
  // as macOS 26 prints them, read while other work ran beside an idle VM
  const MAC_OUT = ['mac 12 { 40.00 39.00 41.00 }', 'mac-cpu CPU usage: 52.10% user, 15.40% sys, 32.50% idle '].join(
    '\n',
  )
  const mac = parseMacReading(MAC_OUT)
  const reading: RemoteReading = {
    at: AT,
    cores: 8,
    load1: 0.5,
    ramMib: 16_000,
    availableMib: 15_000,
    diskSizeBytes: 900 * 1024 ** 3,
    diskUsedBytes: 500 * 1024 ** 3,
    memoryPressure: 0,
    ioPressure: 0,
    cpuBusyMeanPct: 5,
    mac,
  }
  const decide = (cores: number, over: Partial<RemoteReading> = {}) =>
    decideRemote({
      reading: { ...reading, ...over },
      now: AT,
      holders: [],
      step: { peakMib: 500, cores },
      copyExists: true,
      pressure: pressureThreshold(null),
      host: 'laptop',
      offer: { serving: true, offered: 4, why: 'offers 4' },
    })

  test('are read from their two lines', () => {
    expect(mac).toEqual({ cores: 12, load1: 40, cpuBusyPct: 67.5 })
  })

  test.each([
    ['no line', ''],
    ['a failed sysctl', MAC_OUT.replace('mac 12 { 40.00 39.00 41.00 }', 'mac  ')],
    ['a failed top', MAC_OUT.replace(/CPU usage.*/, '')],
  ])('are not read, never zero, with %s', (_name, text) => {
    expect(parseMacReading(text)).toBeNull()
  })

  test('a VM idle beside a busy Mac takes no step that needs more than the Mac has idle, not even the first', () => {
    expect(decide(6)).toMatchObject({
      grant: false,
      kind: 'cores',
      why: "laptop's Mac has 3.9 idle cores, the step is learned to take 6",
    })
    expect(decide(3).grant).toBe(true)
    // unread, the VM's figures alone judge
    expect(decide(6, { mac: null }).grant).toBe(true)
  })

  test('a native step is counted once: by the Mac where it is read, by the VM where it is not', () => {
    const native = { cores: 3, grantedAt: new Date(AT.getTime() - 600_000), native: true }
    const free = (over: Partial<RemoteReading>, holder = native) =>
      idleCores({ reading: { ...reading, ...over }, holders: [holder], now: AT })
    // the Mac's 3.9 already hold the step; the VM's 7.6 are not charged with it a second time
    expect(free({})).toBeCloseTo(3.9)
    expect(free({ mac: { cores: 12, load1: 1, cpuBusyPct: 10 } })).toBeCloseTo(7.6)
    expect(free({ mac: null })).toBeCloseTo(4.6)
    // one just granted is in no mean yet
    expect(free({}, { ...native, grantedAt: AT })).toBeCloseTo(0.9)
  })

  test("are shown as the host's load, and the VM's never in their place", () => {
    expect(loadOf(reading)).toEqual({ load: 40, cores: 12, busyPct: 67.5 })
    expect(loadOf({ ...reading, mac: null })).toEqual({})
    expect(loadOf({ ...reading, mac: undefined, cpuBusyPct: 5 })).toEqual({ load: 0.5, cores: 8, busyPct: 5 })
  })
})

describe('the scripts', () => {
  test('the VM reading is POSIX sh the zsh login shell never parses', () => {
    const script = runnerScript({
      docker: DOCKER,
      root: '.factory-steps',
      stepLabel: 'factory.step',
      startedLabel: 'factory.started',
    })
    expect(script).toContain('colima ssh -p steps --')
    expect(script).toContain('kern.memorystatus_vm_pressure_level')
    expect(script).toContain('sysctl -n vm.loadavg')
    expect(script).toContain('top -l 2 -n 0 -s 1')
    expect(script).toContain('colima ssh -p steps -- df -Pk /var/lib/docker')
    expect(script).toContain('ls -d .factory-steps/*/[0-9]*')
    expect(script).toContain('factory-steps.slice/*')
    expect(script).toContain('--filter label=factory.box')
  })

  test("the retention can leave the home's exp directories alone", () => {
    expect(trimScript({ stepLabel: 'factory.step', scratch: false })).not.toContain('exp[0-9]*')
    expect(trimScript({ stepLabel: 'factory.step' })).toContain('exp[0-9]*')
  })
})

describe('the runner mode the Machines room reads and switches', () => {
  function mac(start: { mode: string; state?: string; reasons?: string[]; vm?: Record<string, unknown> }) {
    const current = { ...start }
    const commands: string[] = []
    const written: NewChange[] = []
    const ended: string[] = []
    const kept: (string | undefined)[] = []
    let answers: 'yes' | 'away' | 'hangs' = 'yes'
    const run: RunProcess = async (command) => {
      const script = String(command.at(-1))
      commands.push(script)
      if (answers === 'hangs') return { exit: null, stdout: '' }
      if (answers === 'away') return { exit: 255, stdout: 'ssh: connect to host laptop: Operation timed out' }
      const asked = /runner-mode (on|auto|off)'$/.exec(script)?.[1]
      if (asked) {
        current.mode = asked
        current.state = asked === 'off' ? 'off' : 'serving'
        return { exit: 0, stdout: `runner-mode: ${asked}` }
      }
      return { exit: 0, stdout: JSON.stringify(status(current)) }
    }
    const modes = macbookMode({
      control: sshMacbookControl({ target: 'laptop', run }),
      host: 'macbook',
      uow: {
        inTransaction: () => false,
        run: async (work) =>
          await work({
            changes: {
              insert: async (change: NewChange) => {
                written.push(change)
                return null
              },
              endSource: async (source: string, _at: Date, keep?: string) => {
                ended.push(source)
                kept.push(keep)
              },
            } as never,
          }),
      },
      // the read of the last answer is the database's: here it was never heard
      sql: { begin: async () => [{ at: null }] } as never,
      clock: { now: () => AT },
    })
    return {
      modes,
      commands,
      written,
      ended,
      kept,
      goes: (next: typeof answers) => {
        answers = next
      },
    }
  }

  test('each mode is switched, read back and written as an order that ends the one before', async () => {
    const h = mac({ mode: 'auto' })
    for (const mode of ['on', 'off', 'auto'] as const) {
      const done = await h.modes.set(mode, 'owner')
      expect(done).toMatchObject(ok({ reachable: true, mode, changed: true }))
    }
    expect(h.commands).toContain(`sh -c '~/.local/bin/runner-mode off'`)
    expect(h.written.map((c) => [c.what, c.kind, c.source, c.before?.text])).toEqual([
      ['MacBook runner mode: on (was auto)', 'order', 'macbook mode', 'auto'],
      ['MacBook runner mode: off (was on)', 'order', 'macbook mode', 'on'],
      ['MacBook runner mode: auto (was off)', 'order', 'macbook mode', 'off'],
    ])
    expect(h.ended).toEqual(['macbook mode', 'macbook mode', 'macbook mode'])
  })

  test('the mode it has already is switched to nothing and ends only an order for another mode', async () => {
    const h = mac({ mode: 'auto' })
    expect(await h.modes.set('auto', 'owner')).toMatchObject(ok({ mode: 'auto', changed: false }))
    expect(h.written).toEqual([])
    expect(h.kept).toEqual(['MacBook runner mode: auto'])
    expect(h.commands.some((c) => c.includes('runner-mode auto'))).toBe(false)
  })

  test('a serving status with its VM down reads as taking no work, as placement has it', async () => {
    const h = mac({ mode: 'auto', vm: { running: false, cpus: 8, memoryGiB: 16, docker: DOCKER } })
    expect(await h.modes.status()).toMatchObject({ state: 'blocked', offered: 0, reasons: ['vm-down'] })
  })

  test('the read says why automatic takes no work, without marking a factory probe', async () => {
    const h = mac({ mode: 'auto', state: 'off', reasons: ['away'] })
    expect(await h.modes.status()).toMatchObject({ reachable: true, mode: 'auto', state: 'off', reasons: ['away'] })
    expect(h.commands).toEqual([`sh -c '~/.local/bin/runner-mode status --json'`])
  })

  for (const [name, answers] of [
    ['a MacBook away', 'away'],
    ['a command that hangs', 'hangs'],
  ] as const)
    test(`${name} reads as not reachable and switches nothing`, async () => {
      const h = mac({ mode: 'auto' })
      h.goes(answers)
      expect(await h.modes.status()).toMatchObject({ reachable: false, mode: null, since: null })
      expect(await h.modes.set('off', 'owner')).toMatchObject({ ok: false, error: { kind: 'gone' } })
      expect(h.written).toEqual([])
    })

  test('a word that is no mode is refused before the MacBook is asked', async () => {
    const h = mac({ mode: 'auto' })
    const answer = await macbookRoutes(h.modes).handle(
      new Request('http://localhost/v1/machines/macbook/mode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'forever' }),
      }),
    )
    expect(answer.status).toBeGreaterThanOrEqual(400)
    expect(answer.status).toBeLessThan(500)
    expect(h.commands).toEqual([])
  })
})
