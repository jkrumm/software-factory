import { describe, expect, test } from 'bun:test'
import type { RunProcess } from '../../src/adapters/intake/process.ts'
import { parseProbe, sshProbe } from '../../src/adapters/remote/probe.ts'
import {
  DISK_CEILING_PCT,
  TRIM_EVERY_MS,
  decideRemote,
  expectedMiniWaitMs,
  grantedCores,
  memoryCeilingMib,
  heldMibOf,
  type RemoteReading,
  slowerThanMini,
  tooSmallWhy,
  worthTheVps,
} from '../../src/domains/capacity/remote.ts'
import { loadGateOver } from '../../src/domains/capacity/slots.ts'
import { pressureThreshold } from '../../src/kernel/remote-pressure.ts'

const AT = new Date('2026-11-17T12:00:00Z')
const GIB = 1024 ** 3
const reading = (over: Partial<RemoteReading> = {}): RemoteReading => ({
  at: AT,
  cores: 12,
  load1: 2,
  ramMib: 24_000,
  availableMib: 18_000,
  diskSizeBytes: 177 * GIB,
  diskUsedBytes: 124 * GIB,
  memoryPressure: 0,
  ioPressure: 0,
  ...over,
})
const step = { peakMib: 2500, cores: 1.4 }
const PROBE_STDOUT = [
  '12',
  '0.81 1.02 1.20 2/900 12345',
  'MemTotal:       24607744 kB',
  'MemAvailable:   18874368 kB',
  '190052302848 133136662528',
  'psi-memory some avg10=0.00',
  'psi-io some avg10=0.00',
  'copies ',
].join('\n')
// no baseline yet: the default line of 1 %
const AT_REST = pressureThreshold(null)

describe('the VPS has room for a step', () => {
  test('a calm VPS takes it', () => {
    expect(
      decideRemote({ reading: reading(), now: AT, holders: [], step, copyExists: false, pressure: AT_REST }),
    ).toEqual({ grant: true })
  })

  test('a 4 GB host is too small for a step that needs 8 GiB; its swap counts beside its RAM', () => {
    const small = reading({ ramMib: 3900, swapTotalMib: 0 })
    expect(tooSmallWhy(small, 8192, 'vps')).toBe('the VPS has 3.8 GiB of RAM and swap, the step needs 8.0 GiB')
    expect(tooSmallWhy(reading({ ...small, swapTotalMib: 8192 }), 8192, 'vps')).toBeNull()
    expect(tooSmallWhy(small, null, 'vps')).toBeNull()
  })

  test('no reading, or one older than 90 s, takes nothing', () => {
    expect(decideRemote({ reading: null, now: AT, holders: [], step, copyExists: true, pressure: AT_REST }).grant).toBe(
      false,
    )
    const old = decideRemote({
      reading: reading({ at: new Date(AT.getTime() - 120_000) }),
      now: AT,
      holders: [],
      step,
      copyExists: true,
      pressure: AT_REST,
    })
    expect(old).toEqual({ grant: false, kind: 'probe', why: 'the VPS has not answered its probe for 120 s' })
  })

  test("a new copy that would push the disk over the alert's line is refused; an existing copy is not counted", () => {
    const near = reading({ diskUsedBytes: Math.floor(177 * GIB * (DISK_CEILING_PCT / 100)) - GIB })
    expect(
      decideRemote({ reading: near, now: AT, holders: [], step, copyExists: false, pressure: AT_REST }).grant,
    ).toBe(false)
    expect(decideRemote({ reading: near, now: AT, holders: [], step, copyExists: true, pressure: AT_REST }).grant).toBe(
      true,
    )
  })

  test("production's own memory or io stall holds every new step", () => {
    const squeezed = decideRemote({
      reading: reading({ memoryPressure: 12.5 }),
      now: AT,
      holders: [],
      step,
      copyExists: true,
      pressure: AT_REST,
    })
    expect(squeezed).toEqual({
      grant: false,
      kind: 'pressure',
      why: 'production on the VPS is stalled on memory (12.5 % of the last 10 s, over 1 %)',
    })
  })

  test('the line moves with the baseline: a calm host refuses a stall the default line lets through', () => {
    const stalled = reading({ ioPressure: 0.7 })
    expect(
      decideRemote({ reading: stalled, now: AT, holders: [], step, copyExists: true, pressure: AT_REST }).grant,
    ).toBe(true)
    const calm = pressureThreshold({ samples: 2000, spanMs: 25 * 3_600_000, memoryP99: 0, ioP99: 0 })
    expect(calm).toEqual({ memory: 0.5, io: 0.5, from: 'baseline' })
    expect(decideRemote({ reading: stalled, now: AT, holders: [], step, copyExists: true, pressure: calm })).toEqual({
      grant: false,
      kind: 'pressure',
      why: 'production on the VPS is stalled on io (0.7 % of the last 10 s, over 0.5 %)',
    })
  })

  test('a VPS whose production pressure cannot be read takes no step (the tripwire fails closed)', () => {
    const blind = decideRemote({
      reading: reading({ ioPressure: null }),
      now: AT,
      holders: [],
      step,
      copyExists: true,
      pressure: AT_REST,
    })
    expect(blind.grant).toBe(false)
  })

  test('the running steps count at their whole peak, beside the headroom', () => {
    const holders = [
      { peakMib: 7000, cores: 2 },
      { peakMib: 7000, cores: 2 },
    ]
    // 18000 available, 2048 headroom, 14000 held: 1952 left, the step needs 2500
    const full = decideRemote({ reading: reading(), now: AT, holders, step, copyExists: true, pressure: AT_REST })
    expect(full.grant).toBe(false)
    expect(!full.grant && full.why).toContain('the step needs 2.4 GiB')
  })

  test('beside a running step, the step waits for idle cores', () => {
    const busy = decideRemote({
      reading: reading({ load1: 11.5 }),
      now: AT,
      holders: [{ peakMib: 500, cores: 1 }],
      step,
      copyExists: true,
      pressure: AT_REST,
    })
    expect(!busy.grant && busy.why).toContain('idle cores')
  })
})

describe('what the running steps still take', () => {
  // room for a step: 18 000 MiB available less a headroom of 2048 is 15 952
  const room = (holders: { peakMib: number; cores: number; heldMib?: number }[], peakMib: number): boolean =>
    decideRemote({
      reading: reading(),
      now: AT,
      holders,
      step: { peakMib, cores: 1 },
      copyExists: true,
      pressure: AT_REST,
    }).grant

  test('a holder at its peak takes nothing more, one just started or unread its whole peak', () => {
    const peak = { peakMib: 8000, cores: 1 }
    expect(room([{ ...peak, heldMib: 8000 }], 15_952)).toBe(true)
    expect(room([{ ...peak, heldMib: 9000 }], 15_952)).toBe(true)
    expect(room([{ ...peak, heldMib: 0 }], 7952)).toBe(true)
    expect(room([{ ...peak, heldMib: 0 }], 7953)).toBe(false)
    expect(room([peak], 7952)).toBe(true)
    expect(room([peak], 7953)).toBe(false)
  })

  const holder = (id: string, cwd: string, grantedAt = new Date(AT.getTime() - 60_000)) => ({ id, cwd, grantedAt })

  test("a holder holds what its own container does, else its worktree's box, each box once", () => {
    const probed = {
      reading: { at: AT },
      steps: [{ id: 'own', heldMib: 700 }, { id: 'unread' }],
      boxes: [
        { worktree: '/w/a', heldMib: 100 },
        { worktree: '/w/a', heldMib: 900 },
        { worktree: '/w/ab', heldMib: 5 },
      ],
    }
    const holders = [
      holder('own', '/w/a'),
      holder('unread', '/w/a'),
      holder('boxed', '/w/a/apps/server'),
      holder('second', '/w/a'),
      holder('third', '/w/a'),
    ]
    expect([...heldMibOf(holders, probed)]).toEqual([
      ['own', 700],
      ['boxed', 900],
      ['second', 100],
    ])
  })

  test("the main checkout's box serves no worktree nested in it", () => {
    const probed = { reading: { at: AT }, steps: [], boxes: [{ worktree: '/r', heldMib: 6000 }] }
    expect(heldMibOf([holder('nested', '/r/.claude/worktrees/x')], probed).size).toBe(0)
    expect(heldMibOf([holder('main', '/r/apps')], probed).get('main')).toBe(6000)
  })

  test("a reading older than the step's start, or none, counts the whole peak", () => {
    const probed = { reading: { at: AT }, steps: [{ id: 'new', heldMib: 500 }], boxes: [] }
    expect(heldMibOf([holder('new', '/w', new Date(AT.getTime() + 1000))], probed).size).toBe(0)
    expect(heldMibOf([holder('new', '/w')], null).size).toBe(0)
  })
})

describe('whether a step is worth the VPS', () => {
  test('a learned VPS run against the wait plus the mini run', () => {
    expect(worthTheVps({ miniRunMs: 412_000, vpsRunMs: 701_000, expectedWaitMs: 200_000, miniShort: false })).toBe(
      false,
    )
    expect(worthTheVps({ miniRunMs: 412_000, vpsRunMs: 701_000, expectedWaitMs: 400_000, miniShort: false })).toBe(true)
  })

  test('an unknown VPS run is taken as 1.7 times the mini run', () => {
    expect(worthTheVps({ miniRunMs: 100_000, vpsRunMs: null, expectedWaitMs: 69_000, miniShort: false })).toBe(false)
    expect(worthTheVps({ miniRunMs: 100_000, vpsRunMs: null, expectedWaitMs: 71_000, miniShort: false })).toBe(true)
  })

  test('with nothing learned anywhere, any wait is reason to go', () => {
    expect(worthTheVps({ miniRunMs: null, vpsRunMs: null, expectedWaitMs: 0, miniShort: false })).toBe(false)
    expect(worthTheVps({ miniRunMs: null, vpsRunMs: null, expectedWaitMs: 1, miniShort: false })).toBe(true)
  })

  test('while queued Issues wait for the mini, the VPS may be up to 1.7 times slower than the free mini slot', () => {
    const free = { miniRunMs: 100_000, expectedWaitMs: 0, miniShort: true }
    expect(worthTheVps({ ...free, vpsRunMs: 160_000 })).toBe(true)
    expect(worthTheVps({ ...free, vpsRunMs: 180_000 })).toBe(false)
    // never run there: exactly the 1.7 times taken for it, so it goes and is learned
    expect(worthTheVps({ ...free, vpsRunMs: null })).toBe(true)
    expect(worthTheVps({ ...free, miniRunMs: null, vpsRunMs: null })).toBe(true)
    // only the VPS run learned: 57 s over 1.7 and back rounds just under 57 s
    expect(worthTheVps({ ...free, miniRunMs: null, vpsRunMs: 57_000 })).toBe(true)
    // a wait on the mini counts into what the VPS may take
    expect(worthTheVps({ ...free, expectedWaitMs: 100_000, vpsRunMs: 330_000 })).toBe(true)
  })

  test('the expected wait is the end of the holder that frees the caller its slot', () => {
    const none = { waitedMs: 0 }
    expect(expectedMiniWaitMs({ remainingMs: [300, 100], ahead: 0, medianRunMs: 1000, ...none })).toBe(100)
    expect(expectedMiniWaitMs({ remainingMs: [300, 100], ahead: 1, medianRunMs: 1000, ...none })).toBe(300)
    expect(expectedMiniWaitMs({ remainingMs: [300, 100], ahead: 2, medianRunMs: 1000, ...none })).toBe(1100)
    expect(expectedMiniWaitMs({ remainingMs: [], ahead: 3, medianRunMs: 1000, ...none })).toBe(0)
  })

  test('the expected wait is never below the time the caller has already waited', () => {
    // holders past their learned run read 0 while the load tripwire keeps their slots closed
    expect(expectedMiniWaitMs({ remainingMs: [0], ahead: 0, medianRunMs: 1000, waitedMs: 236_000 })).toBe(236_000)
    expect(expectedMiniWaitMs({ remainingMs: [0], ahead: 0, medianRunMs: 1000, waitedMs: 0 })).toBe(0)
    expect(expectedMiniWaitMs({ remainingMs: [300], ahead: 0, medianRunMs: 1000, waitedMs: 1000 })).toBe(1000)
  })
})

describe('what a step is granted', () => {
  test('a memory ceiling of 1.5 times its peak, at least 2 GiB', () => {
    expect(memoryCeilingMib(2048)).toBe(3072)
    expect(memoryCeilingMib(100)).toBe(2048)
  })

  test('the ceiling is never below the largest peak the step has shown', () => {
    expect(memoryCeilingMib(3370, 4931)).toBe(5055)
    expect(memoryCeilingMib(2000, 4931)).toBe(4931)
  })

  test('a stated minMemory is the floor of the ceiling', () => {
    expect(memoryCeilingMib(2000, 4931, 12_288)).toBe(12_288)
    expect(memoryCeilingMib(10_000, 0, 8192)).toBe(15_000)
    expect(memoryCeilingMib(100, 0, null)).toBe(2048)
  })

  test('the idle cores, at least one', () => {
    expect(grantedCores({ reading: reading(), holders: [], now: AT })).toBe(10)
    expect(grantedCores({ reading: reading({ load1: 14 }), holders: [], now: AT })).toBe(1)
  })
})

describe('the cores a busy MacBook has free', () => {
  // 10 cores at 47 % busy: 5.3 idle, though the load of 10.5 reads as none
  const busy = (over: Partial<RemoteReading> = {}): RemoteReading =>
    reading({ cores: 10, load1: 10.5, cpuBusyMeanPct: 47, ...over })
  const since = (ms: number) => new Date(AT.getTime() - ms)
  const holder = (cores: number, grantedAt: Date | null) => ({ peakMib: 2000, cores, grantedAt })
  const ask = (
    input: RemoteReading,
    holders: { peakMib: number; cores: number; grantedAt: Date | null }[],
    cores: number,
  ) =>
    decideRemote({
      reading: input,
      now: AT,
      holders,
      step: { peakMib: 2500, cores },
      copyExists: true,
      pressure: AT_REST,
    })

  test('a step of 3 cores is granted beside a holder granted 10 minutes ago', () => {
    expect(ask(busy(), [holder(2, since(600_000))], 3).grant).toBe(true)
    expect(grantedCores({ reading: busy(), holders: [holder(2, since(600_000))], now: AT })).toBe(5)
  })

  test('two holders granted a minute ago of 2 cores each leave 1.3 idle, so a step of 3 cores waits', () => {
    const starting = [holder(2, since(60_000)), holder(2, since(60_000))]
    const refused = ask(busy(), starting, 3)
    expect(refused).toMatchObject({ grant: false, kind: 'cores' })
    expect(!refused.grant && refused.why).toContain('idle cores')
    expect(grantedCores({ reading: busy(), holders: starting, now: AT })).toBe(1)
  })

  test('a load over twice the cores is refused whatever the mean says', () => {
    const refused = ask(busy({ load1: 21 }), [holder(2, since(600_000))], 1)
    expect(refused).toMatchObject({ grant: false, kind: 'cores' })
    expect(!refused.grant && refused.why).toContain('has a load of 21 on 10 cores')
  })

  test('with no busy mean the load decides, as before', () => {
    const refused = ask(reading({ cores: 10, load1: 10.5 }), [holder(2, since(600_000))], 3)
    expect(!refused.grant && refused.why).toContain('idle cores')
    expect(grantedCores({ reading: reading({ cores: 10, load1: 10.5 }), holders: [], now: AT })).toBe(1)
  })
})

describe('the cores a loaded VPS has free', () => {
  // 12 cores at a load of 10: the load leaves 2, the busy share says what is really idle
  const ask = (cpuBusyMeanPct: number, over: Partial<RemoteReading> = {}) =>
    decideRemote({
      reading: reading({ load1: 10, cpuBusyMeanPct, ...over }),
      now: AT,
      holders: [{ peakMib: 2000, cores: 2, grantedAt: new Date(AT.getTime() - 600_000) }],
      step: { peakMib: 2500, cores: 3 },
      copyExists: true,
      pressure: AT_REST,
    })

  test('40 % idle takes a step of 3 cores, 10 % idle does not', () => {
    expect(ask(60).grant).toBe(true)
    expect(ask(90)).toMatchObject({ grant: false, kind: 'cores' })
  })

  test('production under pressure still refuses', () => {
    expect(ask(60, { memoryPressure: 5 })).toMatchObject({ grant: false, kind: 'pressure' })
  })
})

describe('the probe', () => {
  const out = [
    '12',
    '0.81 1.02 1.20 2/900 12345',
    'MemTotal:       24607744 kB',
    'MemAvailable:   18874368 kB',
    '190052302848 133136662528',
    'psi-memory some avg10=0.00 avg60=0.10 avg300=0.07 total=736923697',
    'psi-io some avg10=3.25 avg60=0.00 avg300=0.01 total=679630926',
    'copies factory-steps/basalt-ui/1 factory-steps/basalt-ui/1.run ',
    'step 123-abc 1763380000',
    'step bad;id 1763380000',
  ].join('\n')

  test('the CPU share between two readings of the counters, and the swap in use', () => {
    const parsed = parseProbe(
      `${out}\nSwapTotal: 2097152 kB\nSwapFree: 1048576 kB\ncpu  100 0 100 700 100 0 0 0 0 0\ncpu  130 0 110 750 110 0 0 0 0 0`,
      AT,
    )
    expect(parsed?.reading).toMatchObject({ cpuBusyPct: 40, swapUsedMib: 1024, swapTotalMib: 2048 })
  })

  test('reads the figures, the copies and the step containers', () => {
    const parsed = parseProbe(out, AT)
    expect(parsed?.reading).toEqual({
      at: AT,
      cores: 12,
      load1: 0.81,
      ramMib: 24_031,
      availableMib: 18_432,
      diskSizeBytes: 190_052_302_848,
      diskUsedBytes: 133_136_662_528,
      memoryPressure: 0,
      ioPressure: 3.25,
    })
    expect(parsed?.copies).toEqual(['factory-steps/basalt-ui/1', 'factory-steps/basalt-ui/1.run'])
    // an id that is not the CLI's own form never reaches a shell line
    expect(parsed?.steps).toEqual([{ id: '123-abc', startedMs: 1_763_380_000_000 }])
  })

  test('what each step container and box holds, its file cache aside; an unread one has none', () => {
    const [step, box, unread] = ['a', 'b', 'c'].map((c) => c.repeat(64)) as [string, string, string]
    const MIB = 1024 ** 2
    const parsed = parseProbe(
      [
        out,
        `cid ${step} 123-abc`,
        `box ${box} /w/a`,
        `box ${unread} /w/b`,
        `mem docker-${step}.scope ${900 * MIB} inactive_file ${300 * MIB} active_file ${100 * MIB} `,
        `mem ${box} ${200 * MIB} active_file 0 inactive_file 0 `,
        `mem ${unread}  `,
      ].join('\n'),
      AT,
    )
    expect(parsed?.steps).toEqual([{ id: '123-abc', startedMs: 1_763_380_000_000, heldMib: 500 }])
    expect(parsed?.boxes).toEqual([{ worktree: '/w/a', heldMib: 200 }])
  })

  test('a missing figure is no reading', () => {
    expect(parseProbe('12\n', AT)).toBeNull()
  })
})

describe('the probe starts the step host trim', () => {
  const PROBE_OUT = PROBE_STDOUT

  const harness = (probeOut: string) => {
    const calls: string[] = []
    let now = AT.getTime()
    const run: RunProcess = async (command) => {
      const script = command.at(-1) ?? ''
      calls.push(script.startsWith('cd "$HOME"') ? 'trim' : 'probe')
      return {
        exit: 0,
        stdout: script.startsWith('cd "$HOME"') ? 'trim: removed 0 idle slot copies and 0 bun cache entries' : probeOut,
      }
    }
    const probe = sshProbe({ target: 'vps', run, now: () => new Date(now) })
    const tick = async (ms: number): Promise<void> => {
      now += ms
      probe.latest(null)
      await Bun.sleep(5)
    }
    return { calls, tick }
  }

  test('a read waits for the host when the answer is old, not for one that last failed to answer', async () => {
    let now = AT.getTime()
    let up = true
    const run: RunProcess = async (command) => {
      await Bun.sleep(5)
      const script = command.at(-1) ?? ''
      return { exit: up ? 0 : 255, stdout: script.startsWith('cd "$HOME"') ? 'trim: removed 0' : PROBE_OUT }
    }
    const probe = sshProbe({ target: 'vps', run, now: () => new Date(now), log: () => {} })
    expect((await probe.look?.())?.reading.at).toEqual(new Date(now))
    // an hour with no ask: the read gets the new answer, not the old one
    now += 3_600_000
    expect((await probe.look?.())?.reading.at).toEqual(new Date(now))
    up = false
    const last = new Date(now)
    now += 3_600_000
    expect((await probe.look?.())?.reading.at).toEqual(last)
    now += 31_000
    const asked = probe.look?.()
    expect(await Promise.race([asked, Bun.sleep(1).then(() => 'waited')])).not.toBe('waited')
  })

  test('an outage is one line with what ssh said, and one more when the host is back', async () => {
    let now = AT.getTime()
    let up = false
    const run: RunProcess = async (command) => {
      if (command.at(-1)?.startsWith('cd "$HOME"')) return { exit: 0, stdout: 'trim: removed 0' }
      return up
        ? { exit: 0, stdout: PROBE_OUT }
        : { exit: 255, stdout: 'a warning\nssh: connect to host vps port 22: Operation timed out\n' }
    }
    const logs: string[] = []
    const states: string[] = []
    const probe = sshProbe({
      target: 'vps',
      name: 'vps',
      run,
      now: () => new Date(now),
      log: (l) => logs.push(l),
      removed: () => {},
      state: (l) => states.push(l),
    })
    const tick = async (): Promise<void> => {
      now += 31_000
      probe.latest(null)
      await Bun.sleep(5)
    }
    for (let i = 0; i < 3; i++) await tick()
    expect(logs).toEqual([
      expect.stringMatching(/failed \(exit 255\): ssh: connect to host vps port 22: Operation timed out$/),
    ])
    expect(states).toEqual([])
    up = true
    await tick()
    await tick()
    expect(states).toEqual([expect.stringMatching(/^remote probe of .* answers again$/)])
    expect(logs).toHaveLength(1)
  })

  test('a server host carries the mean of its busy shares from the third reading', async () => {
    let now = AT.getTime()
    const counters = 'cpu  0 0 0 0 0 0 0 0 0 0\ncpu  60 0 0 40 0 0 0 0 0 0'
    const run: RunProcess = async (command) => ({
      exit: 0,
      stdout: command.at(-1)?.startsWith('cd "$HOME"') ? 'trim: removed 0' : `${PROBE_OUT}\n${counters}`,
    })
    const probe = sshProbe({ target: 'vps', run, now: () => new Date(now) })
    const means: (number | undefined)[] = []
    for (let i = 0; i < 3; i++) {
      now += 31_000
      probe.latest(null)
      await Bun.sleep(5)
      means.push(probe.peek?.()?.reading.cpuBusyMeanPct)
    }
    expect(means).toEqual([undefined, undefined, 60])
  })

  test('once per interval, after a probe that saw no step container', async () => {
    const { calls, tick } = harness(PROBE_OUT)
    await tick(0)
    await tick(31_000)
    expect(calls.filter((c) => c === 'trim')).toHaveLength(1)
    await tick(TRIM_EVERY_MS)
    expect(calls.filter((c) => c === 'trim')).toHaveLength(2)
  })

  test('sweeps the scratch directories of closed Issues before the idle rules, with the closed ids only', async () => {
    const scripts: string[] = []
    const asked: (readonly number[])[] = []
    let now = AT.getTime()
    const run: RunProcess = async (command) => {
      const script = command.at(-1) ?? ''
      scripts.push(script)
      if (script.includes('echo "scratch $id"')) return { exit: 0, stdout: 'scratch 7\nscratch 9\nscratch 11' }
      if (script.includes('exp-sweep.sh'))
        return { exit: 0, stdout: 'exp-sweep: 2 removed, 0 kept, 0 failed, freed 5 MB' }
      return {
        exit: 0,
        stdout: script.startsWith('cd "$HOME"')
          ? 'trim: removed 0 idle slot copies and 0 bun cache entries'
          : PROBE_OUT,
      }
    }
    const logs: string[] = []
    const probe = sshProbe({
      target: 'vps',
      run,
      now: () => new Date(now),
      log: (line) => logs.push(`failed: ${line}`),
      removed: (line) => logs.push(line),
      closedOf: async (ids) => {
        asked.push(ids)
        return ids.filter((id) => id !== 9)
      },
    })
    now += 1
    probe.latest(null)
    await Bun.sleep(10)
    expect(asked).toEqual([[7, 9, 11]])
    const sweep = scripts.findIndex((s) => s.includes('exp-sweep.sh'))
    expect(scripts[sweep]).toContain('--closed 7 11')
    // the idle rules run after it
    expect(scripts.findIndex((s) => s.includes('removed $exps idle exp dirs'))).toBeGreaterThan(sweep)
    // what a pass that ran to its end said is no failure
    expect(logs).toContain('exp-sweep: 2 removed, 0 kept, 0 failed, freed 5 MB')
    expect(logs).toContain('trim: removed 0 idle slot copies and 0 bun cache entries')
    expect(logs.filter((line) => line.startsWith('failed:'))).toEqual([])
  })

  test('no sweep call when no listed Issue is closed, and a failed sweep leaves the idle rules running', async () => {
    const scripts: string[] = []
    let now = AT.getTime()
    let closed: number[] = []
    const run: RunProcess = async (command) => {
      const script = command.at(-1) ?? ''
      scripts.push(script)
      if (script.includes('echo "scratch $id"')) return { exit: 0, stdout: 'scratch 7' }
      // the script exits 0 on a sweep that failed
      if (script.includes('exp-sweep.sh')) return { exit: 0, stdout: 'trim: exp-sweep.sh did not finish cleanly' }
      return { exit: 0, stdout: script.startsWith('cd "$HOME"') ? '' : PROBE_OUT }
    }
    const logs: string[] = []
    const probe = sshProbe({
      target: 'vps',
      run,
      now: () => new Date(now),
      log: (l) => logs.push(l),
      closedOf: async () => closed,
    })
    now += 1
    probe.latest(null)
    await Bun.sleep(10)
    expect(scripts.some((s) => s.includes('exp-sweep.sh'))).toBe(false)
    expect(scripts.some((s) => s.includes('removed $exps idle exp dirs'))).toBe(true)

    closed = [7]
    now += TRIM_EVERY_MS
    probe.latest(null)
    await Bun.sleep(10)
    expect(scripts.some((s) => s.includes('exp-sweep.sh'))).toBe(true)
    expect(logs).toContain('trim: exp-sweep.sh did not finish cleanly')
    expect(scripts.filter((s) => s.includes('removed $exps idle exp dirs'))).toHaveLength(2)
  })

  // the VPS's warm boxes are never all idle: the script itself leaves what a running step reads
  test('on a server while a step container runs too', async () => {
    const { calls, tick } = harness(`${PROBE_OUT}\nstep 123-abc 1763380000`)
    await tick(0)
    await tick(TRIM_EVERY_MS)
    expect(calls).toContain('trim')
  })
})

describe('an ended lead checkout whose save the mini cannot take', () => {
  test('the line names the failed step; one failed pass is a warning, the next an error', async () => {
    let now = AT.getTime()
    let failed: string | null = 'copy from the host failed: tar'
    const logs: string[] = []
    const states: string[] = []
    const run: RunProcess = async (command) => {
      const script = command.at(-1) ?? ''
      if (script.startsWith('if [ -d')) return { exit: 0, stdout: '7-1' }
      return { exit: 0, stdout: script.startsWith('cd "$HOME"') ? 'saved 7-1' : PROBE_STDOUT }
    }
    const probe = sshProbe({
      target: 'vps',
      run,
      now: () => new Date(now),
      log: (l) => logs.push(l),
      state: (l) => states.push(l),
      endedLeadsOf: async () => [{ key: '7-1', repo: 'some-repo' }],
      holdLeadSave: async () => failed,
    })
    const pass = async (): Promise<void> => {
      now += TRIM_EVERY_MS
      probe.latest(null)
      await Bun.sleep(5)
    }
    const line = 'lead checkout 7-1 has no save on the mini, kept: copy from the host failed: tar'
    await pass()
    expect(states).toEqual([line])
    expect(logs).not.toContain(line)
    await pass()
    expect(logs).toContain(line)
    // taken once, so the next failure is a first one again
    failed = null
    await pass()
    failed = 'git fetch failed (exit 1): bad'
    await pass()
    expect(states).toHaveLength(2)
  })
})

describe('slowerThanMini', () => {
  const mini = 57_000
  const host = (times: number, miniShort: boolean, hostRuns = 8) =>
    slowerThanMini({ hostRuns, hostRunMs: mini * times, miniRunMs: mini, miniShort })

  test('a host at 2.3 times the mini is chosen while the mini is short and refused while not', () => {
    expect(host(2.3, true)).toBe(false)
    expect(host(2.3, false)).toBe(true)
  })

  test('a host at 3.5 times the mini is refused in both', () => {
    expect(host(3.5, true)).toBe(true)
    expect(host(3.5, false)).toBe(true)
  })

  test('the 1.2 rule stays while the mini is not short', () => {
    expect(host(1.15, false)).toBe(false)
    expect(host(1.3, false)).toBe(true)
  })

  test('a host with too few runs, or a run unlearned, is tried', () => {
    expect(host(5, true, 4)).toBe(false)
    expect(slowerThanMini({ hostRuns: 8, hostRunMs: null, miniRunMs: mini, miniShort: true })).toBe(false)
    expect(slowerThanMini({ hostRuns: 8, hostRunMs: mini * 5, miniRunMs: null, miniShort: true })).toBe(false)
  })
})

describe('loadGateOver', () => {
  const gate = { holders: 1, base: 1, tripped: false, loadOk: true, load: 10, ceiling: 36, fresh: 0, recent: 0 }
  test.each([
    { name: 'under the ceiling', over: {}, expected: false },
    {
      name: 'a base slot is free and the load is high',
      over: { holders: 0, load: 50, loadOk: false },
      expected: false,
    },
    { name: 'the load is over the ceiling beyond the base', over: { load: 40, loadOk: false }, expected: true },
    { name: 'the load is unread beyond the base', over: { load: null, loadOk: false }, expected: true },
    { name: 'fresh steps not yet in the reading push it over', over: { load: 30, fresh: 1 }, expected: true },
    {
      name: 'the tripwire holds even a base slot',
      over: { holders: 1, base: 2, tripped: true, loadOk: false, recent: 1 },
      expected: true,
    },
    {
      name: 'the tripwire lets a base slot go once the running step is old',
      over: { holders: 1, base: 2, tripped: true, loadOk: false },
      expected: false,
    },
    {
      name: 'the tripwire holds every slot beyond the base',
      over: { holders: 2, base: 2, tripped: true, loadOk: false },
      expected: true,
    },
    {
      name: 'the first step on an empty mini is granted whatever the tripwire says',
      over: { holders: 0, tripped: true, loadOk: false },
      expected: false,
    },
  ])('$name', ({ over, expected }) => {
    expect(loadGateOver({ ...gate, ...over })).toBe(expected)
  })
})
