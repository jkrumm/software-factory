import { pressureThreshold } from '../../src/kernel/remote-pressure.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  accountOf,
  admissionPass,
  type CapacityDeps,
  claimStalled,
  moveWalled,
  queueView,
  readMachine,
  releaseClaim,
  resumeClaim,
} from '../../src/app/capacity-admit.ts'
import { projectStates } from '../../src/app/planning-views.ts'
import { setLending } from '../../src/app/queue-places.ts'
import { capacityForLeads } from '../../src/app/capacity-leads.ts'
import { loopReads } from '../../src/read/loops.ts'
import { queueMovedAt } from '../../src/read/queue.ts'
import { setQueueState } from '../../src/app/capacity-queue.ts'
import { setPrio } from '../../src/app/planning-chain.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { WAKE_RETRY_MS } from '../../src/domains/capacity/claims.ts'
import { LEAD_PACE_WINDOW_MS } from '../../src/domains/capacity/admission.ts'
import { issueId, issueNumber } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import type { SlotRow } from '../../src/domains/capacity/slots.ts'
import { account, closedAccount, startWorld, value, type World } from '../planning/support.ts'

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

const PROJECT = (name: string, leads = 1, lanes: Record<string, number | object> = {}) => ({
  state: 'text' as const,
  sha: `sha-${name}`,
  value: { apiVersion: 'factory/v2', name, leads, lanes },
})

beforeEach(async () => {
  await world.reset()
  world.source.add('app', { project: PROJECT('app', 2) })
  world.source.add('solo', { project: PROJECT('solo', 1) })
  world.source.add('lab', { project: PROJECT('lab', 2, { apple: 1 }) })
  world.source.add('listed', {
    project: {
      state: 'text' as const,
      sha: 'sha-listed',
      value: { apiVersion: 'factory/v2', name: 'listed', leads: 2, accounts: ['me', 'third'] },
    },
  })
  value(await syncProjects(world.deps, { fetch: false }))
})

/** what a wall marked limit-hit: the account and until when */
const exhausted: { account: string; until: Date }[] = []
const exhaust = (account: string, until: Date) => {
  exhausted.push({ account, until })
  return ok(undefined)
}

const pass = async () => value(await admissionPass(world.deps))
/** The picker is polled once a minute and an account takes one new lead per sample: a later pass sees a later sample. */
const nextSample = () => world.clock.advance(61_000)
/** Past the pace of lead starts (`LEAD_PACE_WINDOW_MS`), and so past a sample too. */
const nextStart = () => world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
const state = async (n: number) => {
  const [row] = await world.db.sql`SELECT state FROM factory.issues WHERE id = ${`issue_${n}`}`
  return row?.state as string
}
const reasons = (result: Awaited<ReturnType<typeof pass>>) =>
  Object.fromEntries(result.queue.map((e) => [e.issue, e.reason?.kind ?? null]))

describe('the lead aim', () => {
  const sample = (level: number | null, ageMs = 0) =>
    world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, kernel_free_pct, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${new Date(world.clock.now().getTime() - ageMs)}, 4, 1000, 800, 57, 35, 0, ${level})`
  const aim = async (target: number) => {
    await world.db.sql`DELETE FROM factory.slot_aim`
    await world.db.sql`
      INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target)
      VALUES (1, 2, NULL, ${world.clock.now()}, ${target})`
  }

  test('no stored count or a count the running leads reach holds a new lead, whatever the memory pressure says; room admits it', async () => {
    world.accounts.rows = [account('a')]
    const one = await world.queued({ repo: 'app' })
    await world.db.sql`DELETE FROM factory.slot_aim`
    await world.db.sql`DELETE FROM factory.host_samples`
    await sample(1)
    const start = value(await admissionPass(world.deps))
    expect(start.admitted).toEqual([])
    expect(start.queue.find((e) => e.issue === one)?.reason).toMatchObject({ kind: 'aim' })

    await aim(1)
    await world.db.sql`DELETE FROM factory.host_samples`
    await sample(2)
    const open = value(await admissionPass(world.deps))
    expect(open.admitted.map((a) => a.issue)).toEqual([one])
    // the claim it took is a lead running: with a count of one a second lead of the repo waits for the aim, not the claim
    const two = await world.queued({ repo: 'app' })
    nextSample()
    await world.db.sql`DELETE FROM factory.host_samples`
    await sample(1)
    const full = value(await admissionPass(world.deps))
    expect(full.queue.find((e) => e.issue === two)?.reason).toMatchObject({ kind: 'aim' })
    const [stored] = await world.db.sql`
      SELECT kind FROM factory.queue_intervals WHERE issue_id = ${two} AND to_at IS NULL`
    expect(stored?.kind).toBe('aim')
  })
})

describe("the drill's scratch project", () => {
  /** A host whose test line is long (3 steps waiting 5 min beside 1 running, a step takes 30 s) and whose reading else is calm. */
  const longLine = (extra: Partial<CapacityDeps> = {}): CapacityDeps => {
    const row = (slot: number | null, requestedAt: Date) =>
      ({ slot, requestedAt, seenAt: world.clock.now(), whyKind: null, host: 'mini' }) as unknown as SlotRow
    const { uow } = world.deps
    const asked = new Date(world.clock.now().getTime() - 5 * 60_000)
    return {
      ...world.deps,
      uow: {
        ...uow,
        run: (work) =>
          uow.run((stores) =>
            work({
              ...stores,
              capacity: {
                ...stores.capacity,
                slots: async () => [row(1, asked), row(null, asked), row(null, asked), row(null, asked)],
                stepMedianMs: async () => 30_000,
                stepShares: async () => [],
              },
            }),
          ),
      },
      ...extra,
    }
  }
  const aim = async (count: number) => {
    await world.db.sql`DELETE FROM factory.slot_aim`
    await world.db.sql`
      INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target)
      VALUES (1, 2, NULL, ${world.clock.now()}, ${count})`
  }
  const setUp = async () => {
    world.source.add('factory-gameday', { project: PROJECT('factory-gameday', 2) })
    value(await syncProjects(world.deps, { fetch: false }))
    world.accounts.rows = [account('a'), account('b')]
    // one lead already runs, and the count is one: the aim binds
    await world.queued({ repo: 'solo' })
    await aim(5)
    expect((await pass()).admitted).toHaveLength(1)
    nextSample()
    await aim(1)
    const normal = await world.queued({ repo: 'app' })
    const scratch = await world.queued({ repo: 'factory-gameday' })
    return { normal, scratch }
  }

  test('its Issue starts past a long test line and a binding lead aim; a normal Issue stays for the line', async () => {
    const { normal, scratch } = await setUp()
    const result = value(await admissionPass(longLine()))
    expect(result.admitted.map((a) => a.issue)).toEqual([scratch])
    expect(result.queue.find((e) => e.issue === normal)?.reason?.kind).toBe('tests')
    // with the line clear the same normal Issue meets the aim: it did bind for the scratch Issue
    expect(value(await admissionPass(world.deps)).queue.find((e) => e.issue === normal)?.reason?.kind).toBe('aim')
  })

  const roomElsewhere = (): Partial<CapacityDeps> => ({
    runsAway: async (_store, probed) => ({
      shares: new Map([['/src/app', 0.7]]),
      hosts: probed.map((host) => ({ ...host, holding: 0, pressure: pressureThreshold(null) })),
    }),
    stepHosts: () => [
      {
        name: 'vps',
        projects: ['app'],
        answer: {
          reading: {
            at: world.clock.now(),
            cores: 16,
            load1: 1,
            ramMib: 32_768,
            availableMib: 20_000,
            diskSizeBytes: 100,
            diskUsedBytes: 10,
            memoryPressure: 0,
            ioPressure: 0,
          },
        },
      },
    ],
  })

  test('a repo whose tests run elsewhere starts behind refused Issues of one that tests on the mini, above the aim', async () => {
    world.accounts.rows = [account('a'), account('b')]
    // one lead runs and the count is one: the aim binds
    await aim(5)
    await world.queued({ repo: 'app' })
    expect(value(await admissionPass(world.deps)).admitted).toHaveLength(1)
    nextSample()
    await aim(1)
    const held = [
      await world.queued({ repo: 'solo' }),
      await world.queued({ repo: 'solo' }),
      await world.queued({ repo: 'solo' }),
    ]
    const away = await world.queued({ repo: 'app' })
    const result = value(await admissionPass(longLine(roomElsewhere())))
    expect(result.admitted.map((a) => [a.issue, a.beside])).toEqual([[away, 'vps']])
    for (const issue of held) expect(result.queue.find((e) => e.issue === issue)?.reason?.kind).toBe('tests')
  })

  test('a lead that tests on the mini starts while the only other one tests elsewhere, at a count of one', async () => {
    world.accounts.rows = [account('a'), account('b')]
    await aim(5)
    await world.queued({ repo: 'app' })
    expect(value(await admissionPass(world.deps)).admitted).toHaveLength(1)
    nextSample()
    await aim(1)
    const home = await world.queued({ repo: 'solo' })
    const calm = roomElsewhere()
    const result = value(await admissionPass({ ...world.deps, ...calm }))
    expect(result.admitted.map((a) => [a.issue, a.beside])).toEqual([[home, undefined]])
  })

  test('the load tripwire and the memory reading still keep it out', async () => {
    const { scratch } = await setUp()
    const loaded = value(await admissionPass(longLine({ limits: { ...world.deps.limits, loadCeiling: 0.5 } })))
    expect(loaded.admitted).toEqual([])
    expect(loaded.queue.find((e) => e.issue === scratch)?.reason?.kind).toBe('load')
    const ceilings = { swapoutMbPer300s: -1, swapUsedPct: -1 }
    const short = value(await admissionPass(longLine({ limits: { ...world.deps.limits, memoryCeilings: ceilings } })))
    expect(short.admitted).toEqual([])
    expect(short.queue.find((e) => e.issue === scratch)?.reason?.kind).toBe('memory')
  })
})

describe('the place in the queue', () => {
  test("a host's reason names the queued Issues that go first, so the queue's order does not read as the host's", async () => {
    world.accounts.rows = [account('a')]
    const first = await world.queued({ repo: 'app' })
    const second = await world.queued({ repo: 'solo' })
    const loaded = value(await queueView({ ...world.deps, limits: { ...world.deps.limits, loadCeiling: 0.5 } }))
    const message = (issue: string) => loaded.queue.find((e) => e.issue === issue)?.reason?.message
    expect(message(first)).toStartWith('the machine is busy')
    expect(message(second)).toStartWith('1 queued Issue goes first (upkeep: 1); the machine is busy')
  })
})

describe('the lead aim with the facts unread', () => {
  test('neither signal is read: no lead beyond what runs, said as the aim', async () => {
    world.accounts.rows = [account('a')]
    const one = await world.queued({ repo: 'app' })
    const { uow } = world.deps
    let reads = 0
    // the first transaction that reads the worktree sizes is the host reading's: it fails, the admission's own go through
    const lost = new Error('unreadable')
    const failing: typeof uow = {
      ...uow,
      run: async (work) => {
        try {
          return await uow.run((stores) =>
            work({
              ...stores,
              capacity: {
                ...stores.capacity,
                worktreeSizes: () => (reads++ === 0 ? Promise.reject(lost) : stores.capacity.worktreeSizes()),
              },
            }),
          )
        } catch (error) {
          if (error !== lost) throw error
          // what the unit of work answers when the database goes away under a statement
          return err(portError('gone', lost.message))
        }
      },
    }
    const result = value(await admissionPass({ ...world.deps, uow: failing }))
    expect(result.admitted).toEqual([])
    const reason = result.queue.find((e) => e.issue === one)?.reason
    expect(reason?.kind).toBe('aim')
    expect(reason?.message).toContain('neither the test line nor the load is read')
  })
})

describe('the disk headroom by worktree size', () => {
  const GIB = 1024
  const measured = async (repo: string, mib: number) => {
    for (const n of [1, 2, 3])
      await world.db.sql`
        INSERT INTO factory.worktree_sizes (worktree, repo, issue, attempt, mib, measured_at)
        VALUES (${`/w/${repo}-${n}`}, ${repo}, ${n}, 1, ${mib}, ${world.clock.now()})`
  }

  test('at 100 GiB free of 894 the small repo starts and the large one waits, naming its own headroom', async () => {
    world.accounts.rows = [account('a'), account('b'), account('c')]
    await measured('app', 600)
    await measured('solo', 11 * GIB)
    const disk = async () => ok({ freeMib: 100 * GIB, totalMib: 894 * GIB })
    // the fake host is a class: spreading it would drop its methods
    const deps = { ...world.deps, host: Object.assign(Object.create(world.host) as World['host'], { disk }) }
    // a host that runs no lead keeps nobody out, so one already runs
    const running = await world.queued({ repo: 'lab' })
    expect(value(await admissionPass(deps)).admitted.map((a) => a.issue)).toEqual([running])
    nextStart()
    const large = await world.queued({ repo: 'solo' })
    const small = await world.queued({ repo: 'app' })
    const result = value(await admissionPass(deps))
    expect(result.admitted.map((a) => a.issue)).toEqual([small])
    const reason = result.queue.find((e) => e.issue === large)?.reason
    expect(reason?.kind).toBe('disk')
    expect(reason?.message).toContain('headroom 107.3 GiB')
  })
})

describe('admission', () => {
  test('leads: 2 admits two leads in one repo, a third waits for a claim, and a close frees it', async () => {
    world.accounts.rows = [account('a'), account('b')]
    const [one, two, three] = [
      await world.queued({ repo: 'app' }),
      await world.queued({ repo: 'app' }),
      await world.queued({ repo: 'app' }),
    ]
    const first = await pass()
    expect(first.admitted.map((a) => a.issue)).toEqual([one, two])
    expect(first.queue.find((e) => e.issue === three)?.reason).toMatchObject({ kind: 'claim' })
    expect(await state(3)).toBe('queued')

    // nothing starts twice, and the third still waits
    expect((await pass()).admitted).toEqual([])
    await world.send(one, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1' })
    await world.send(one, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'done' }, 'lead')
    nextStart()
    const after = await pass()
    expect(after.admitted.map((a) => a.issue)).toEqual([three])
    expect(await state(3)).toBe('working')
  })

  describe('a lead in its watch builds nothing, so it holds no place of the repo (Issue 10306)', () => {
    const setState = (n: number, to: string) =>
      world.db.sql`UPDATE factory.issues SET state = ${to} WHERE id = ${`issue_${n}`}`
    const close = async (id: ReturnType<typeof issueId>) => {
      await world.send(id, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
      await world.send(id, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'done' }, 'lead')
    }

    test('with leads: 2, one Issue working and one watching, a third queued Issue is admitted', async () => {
      world.accounts.rows = [account('a'), account('b'), account('c')]
      const [one, two, three] = [
        await world.queued({ repo: 'app' }),
        await world.queued({ repo: 'app' }),
        await world.queued({ repo: 'app' }),
      ]
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([one, two])
      await setState(issueNumber(two), 'watching')
      nextStart()
      const after = await pass()
      expect(after.admitted.map((a) => a.issue)).toEqual([three])
      expect(await state(issueNumber(three))).toBe('working')
      await close(one)
      await close(two)
      await close(three)
    })

    test('a failed watch resumes at once, and no new lead is admitted until the repo is back within its limit', async () => {
      world.accounts.rows = [account('a'), account('b'), account('c'), account('d')]
      const [one, two, three, four] = [
        await world.queued({ repo: 'app' }),
        await world.queued({ repo: 'app' }),
        await world.queued({ repo: 'app' }),
        await world.queued({ repo: 'app' }),
      ]
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([one, two])
      await setState(issueNumber(two), 'watching')
      nextStart()
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([three])
      // the watch fails: Issue two works again beside one and three, three leads in a repo of two
      await setState(issueNumber(two), 'working')
      expect(value(await resumeClaim(world.deps, two)).result).toBe('held')
      nextStart()
      const full = await pass()
      expect(full.admitted).toEqual([])
      expect(full.queue.find((e) => e.issue === four)?.reason).toMatchObject({ kind: 'claim' })
      await close(three)
      nextStart()
      expect((await pass()).admitted).toEqual([])
      await close(two)
      nextStart()
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([four])
      await close(one)
      await close(four)
    })

    test('a fix of an incident is admitted as before', async () => {
      world.accounts.rows = [account('a'), account('b'), account('c'), account('d')]
      const [one, two, three] = [
        await world.queued({ repo: 'app' }),
        await world.queued({ repo: 'app' }),
        await world.queued({ repo: 'app' }),
      ]
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([one, two])
      await setState(issueNumber(two), 'watching')
      nextStart()
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([three])
      const fix = await world.queued({ repo: 'app', kind: 'incident' })
      nextStart()
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([fix])
      for (const id of [one, two, three, fix]) await close(id)
    })
  })

  test('a repo that states no leads has no cap of its own: with memory and load free, six Issues start where the old default of four stopped at four (NL32)', async () => {
    world.accounts.rows = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => account(name))
    world.source.add('open', {
      project: { state: 'text', sha: 'sha-open', value: { apiVersion: 'factory/v2', name: 'open' } },
    })
    value(await syncProjects(world.deps, { fetch: false }))
    const issues = []
    for (let n = 0; n < 6; n++) issues.push(await world.queued({ repo: 'open' }))
    const admitted = []
    let result = await pass()
    for (let round = 0; round < 3; round++) {
      admitted.push(...result.admitted.map((a) => a.issue))
      if (round === 2) break
      nextStart()
      result = await pass()
    }
    expect(admitted).toEqual(issues)
  })

  test("a red doctor keeps the project's Issues queued with its lines, leaves other projects alone, and the next green reading admits them", async () => {
    world.accounts.rows = [account('a'), account('b'), account('c')]
    world.source.add('gated', {
      project: {
        state: 'text',
        sha: 'sha-gated',
        value: { apiVersion: 'factory/v2', name: 'gated', doctor: 'make doctor' },
      },
    })
    value(await syncProjects(world.deps, { fetch: false }))
    const asked: string[] = []
    let reading: { ok: boolean; lines: string[]; at: Date } | null = {
      ok: false,
      lines: ['lab seed missing; fix: rsync it'],
      at: world.clock.now(),
    }
    world.deps.doctor = {
      async read({ project, command }) {
        asked.push(`${project}: ${command}`)
        return reading
      },
    }
    try {
      const [blocked, free] = [await world.queued({ repo: 'gated' }), await world.queued({ repo: 'app' })]
      const first = await pass()
      expect(first.admitted.map((a) => a.issue)).toEqual([free])
      expect(first.queue.find((e) => e.issue === blocked)?.reason).toMatchObject({
        kind: 'doctor',
        message: 'lab seed missing; fix: rsync it (gated cannot run on this host)',
      })
      // only the project that declares a doctor is asked
      expect([...new Set(asked)]).toEqual(['gated: make doctor'])
      expect(await state(issueNumber(blocked))).toBe('queued')

      // a doctor that cannot run says nothing about the host: the project is admitted
      reading = null
      nextSample()
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([blocked])
    } finally {
      delete world.deps.doctor
    }
  })

  test('lanes: {apple: 1} with leads: 2 starts one apple Issue and the lane-less one, and the second apple Issue waits until the first closes', async () => {
    world.accounts.rows = [account('a'), account('b'), account('c')]
    const [apple1, apple2, plain] = [
      await world.queued({ repo: 'lab', lane: 'apple' }),
      await world.queued({ repo: 'lab', lane: 'apple' }),
      await world.queued({ repo: 'lab' }),
    ]
    const first = await pass()
    expect(first.admitted.map((a) => a.issue)).toEqual([apple1, plain])
    expect(first.queue.find((e) => e.issue === apple2)?.reason).toMatchObject({
      kind: 'lane',
      message: 'lane apple is full (1 of 1): Issue 1',
    })
    expect(await state(2)).toBe('queued')
    // the cap is on the lane, not on the repo: a third lane-less place is not taken by it
    expect((await pass()).admitted).toEqual([])

    await world.send(apple1, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1' })
    await world.send(apple1, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'done' }, 'lead')
    nextStart()
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([apple2])
    expect(await state(2)).toBe('working')
  })

  test("the machine's reading is load and memory alone, with the samples' sustained swapouts", async () => {
    world.host.memoryValue = ok({ swapoutMbPer300s: 10, swapUsedPct: 40 })
    await world.db.sql`
      INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
      VALUES (${new Date(world.clock.now().getTime() - 60_000)}, 4, 1000, 800, 400, 11000, 1)`
    const deps = {
      ...world.deps,
      accounts: { read: () => Promise.reject(new Error('the accounts were polled')) },
      doctor: { read: () => Promise.reject(new Error('a doctor was asked')) },
    }
    expect((await readMachine(deps)).memory).toEqual({ swapoutMbPer300s: 2200, swapUsedPct: 40 })
  })

  test('a lane the project does not declare is unlimited within leads, and a fix is not held by a full lane', async () => {
    world.accounts.rows = [account('a'), account('b'), account('c')]
    const [one, two] = [
      await world.queued({ repo: 'lab', lane: 'web' }),
      await world.queued({ repo: 'lab', lane: 'web' }),
    ]
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([one, two])
    const fix = await world.queued({ repo: 'lab', lane: 'apple', kind: 'incident' })
    const held = await world.queued({ repo: 'lab', lane: 'apple' })
    nextSample()
    // production of lab is red: only the fix runs, and the apple lane is empty anyway
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([fix])
    expect(result.queue.find((e) => e.issue === held)?.reason?.kind).not.toBe('lane')
  })

  test('each lead is admitted on an account; one account takes one new lead per sample', async () => {
    world.accounts.rows = [
      account('a', { weeklyUsed: 10, fiveHourUsed: 80 }),
      account('b', { weeklyUsed: 50, fiveHourUsed: 80 }),
    ]
    await world.queued({ repo: 'app' })
    await world.queued({ repo: 'app' })
    const result = await pass()
    expect(result.admitted.map((a) => a.account)).toEqual(['a', 'b'])
    expect(value(await accountOf(world.deps, issueId(1), 1))).toBe('a')
    expect(value(await accountOf(world.deps, issueId(2), 1))).toBe('b')
    expect(value(await accountOf(world.deps, issueId(2), 2))).toBeNull()
  })

  test('with one account with its 5-hour window above 70 % and leads: 2, the second lead waits for the next sample (window)', async () => {
    world.accounts.rows = [account('me', { fiveHourUsed: 80 })]
    await world.queued({ repo: 'app' })
    const two = await world.queued({ repo: 'app' })
    const result = await pass()
    expect(result.admitted).toHaveLength(1)
    expect(result.queue.find((e) => e.issue === two)?.reason).toMatchObject({
      kind: 'window',
      message: expect.stringContaining('took a lead since their last sample'),
    })
  })

  test('a memory ceiling keeps a queued Issue out, and the reason says memory and the numbers', async () => {
    const issue = await world.queued({ repo: 'app' })
    world.host.memoryValue = ok({ swapoutMbPer300s: 3100, swapUsedPct: 80 })
    const result = await pass()
    expect(result.admitted).toEqual([])
    expect(result.queue.find((e) => e.issue === issue)?.reason).toMatchObject({
      kind: 'memory',
      message: 'the host is short of memory: swapouts 3100 MiB/300s (ceiling 2048), swap 80% of RAM (ceiling 75%)',
    })
    expect(await state(1)).toBe('queued')
    world.host.memoryValue = ok({ swapoutMbPer300s: 10, swapUsedPct: 40 })
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('the load ceiling, a reading that fails (admitted without it, with a note) and a drain', async () => {
    const issue = await world.queued({ repo: 'app' })
    world.host.loadValue = ok(75)
    expect(reasons(await pass())).toEqual({ [issue]: 'load' })
    world.host.loadValue = { ok: false, error: { kind: 'unreadable', detail: 'no loadavg' } }
    value(await setQueueState(world.deps, { project: 'app', state: 'drain', by: 'owner' }))
    expect(reasons(await pass())).toEqual({ [issue]: 'drain' })
    value(await setQueueState(world.deps, { project: 'app', state: 'run', by: 'owner' }))
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([issue])
    expect(result.notes).toEqual(['load reading failed (no loadavg): new leads are admitted without it'])
  })

  test('the load is read again before every admission: a host that got busy since the pass began admits no further lead (Issue 1742)', async () => {
    world.accounts.rows = [account('a'), account('b')]
    const [one, two] = [await world.queued({ repo: 'app' }), await world.queued({ repo: 'app' })]
    // readHost 10, before the first admission 10, before the second 75 (ceiling 60)
    world.host.loadQueue = [ok(10), ok(10), ok(75)]
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([one])
    expect(reasons(result)[two]).toBe('load')
  })

  test('a load reading that fails after one that was over the ceiling keeps that reading: the lead is not admitted without it', async () => {
    const issue = await world.queued({ repo: 'app' })
    world.host.loadQueue = [ok(75), { ok: false, error: { kind: 'timeout', detail: 'slow' } }]
    const result = await pass()
    expect(result.admitted).toEqual([])
    expect(reasons(result)).toEqual({ [issue]: 'load' })
    expect(result.notes).toEqual([])
  })

  test('the load gate is the tripwire: five minutes on end over the ceiling keep a lead out, a peak does not, and a reading back under it does not let it go', async () => {
    const issue = await world.queued({ repo: 'app' })
    const now = world.clock.now()
    const minutes = async (loads: number[]) => {
      await world.db.sql`DELETE FROM factory.host_samples`
      for (const [i, load] of loads.entries())
        await world.db.sql`
          INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
          VALUES (${new Date(now.getTime() - i * 60_000)}, ${load}, 1000, 400, 20, 0, 1)`
    }
    // a peak among quiet minutes, read at 75 over the ceiling of 60: admitted
    await minutes([75, 20, 20, 20, 20])
    world.host.loadValue = ok(75)
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([issue])

    const next = await world.queued({ repo: 'app' })
    nextSample()
    await minutes([75, 70, 68, 66, 64])
    world.host.loadValue = ok(75)
    const shut = await pass()
    // the samples are older than half a minute after `nextSample`: the reading now (75) is the newest of the five (Issue 8013)
    expect(shut.queue.find((e) => e.issue === next)?.reason?.message).toBe(
      'the machine is busy: load over 60 in each of the last 5 minutes (75, 75, 70, 68, 66)',
    )
    // the reading before the admission is back under the ceiling: the trip holds
    world.host.loadQueue = [ok(75), ok(30)]
    const held = await pass()
    expect(held.admitted).toEqual([])
    expect(held.queue.find((e) => e.issue === next)?.reason?.message).toContain('the machine is busy')
    // three minute samples at three quarters of the ceiling or under: it lets go
    nextSample()
    await minutes([40, 44, 30, 66, 64, 70, 75])
    world.host.loadValue = ok(40)
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([next])
  })

  test('the load read again before an admission is the fifth sample of the tripwire: four recorded minutes over the ceiling and a live reading over it keep a lead out (Issue 8013)', async () => {
    const issue = await world.queued({ repo: 'app' })
    const now = world.clock.now()
    await world.db.sql`DELETE FROM factory.host_samples`
    for (const [i, load] of [75, 70, 68, 66].entries())
      await world.db.sql`
        INSERT INTO factory.host_samples (at, load, ram_bytes, memory_used_bytes, swap_used_bytes, swapout_mb_per_300s, pressure_level)
        VALUES (${new Date(now.getTime() - (i + 1) * 60_000)}, ${load}, 1000, 400, 20, 0, 1)`
    // the pass reads the host at 20, and the load read again before the admission is 75 (ceiling 60)
    world.host.loadQueue = [ok(20), ok(75)]
    const result = await pass()
    expect(result.admitted).toEqual([])
    expect(reasons(result)).toEqual({ [issue]: 'load' })
  })

  test('a long test line keeps a new lead out and the pass reads it from the slots; it opens when the line drains', async () => {
    const issue = await world.queued({ repo: 'app' })
    const now = world.clock.now()
    const ago = (ms: number) => new Date(now.getTime() - ms)
    // a step took 30 s over the last day; one runs, three have waited five minutes
    await world.db.sql`
      INSERT INTO factory.step_costs (at, name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code)
      VALUES (${ago(3_600_000)}, 'app unit', '/src/app', 500, 10, 30000, 0, 0)`
    await world.db.sql`
      INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at, slot, leased_until, granted_at)
      VALUES ('h', 'app unit', ${ago(60_000)}, ${now}, 1, ${new Date(now.getTime() + 30_000)}, ${ago(60_000)})`
    for (const id of ['w1', 'w2', 'w3'])
      await world.db.sql`
        INSERT INTO factory.capacity_slots (id, name, requested_at, seen_at) VALUES (${id}, ${id}, ${ago(300_000)}, ${now})`
    const shut = await pass()
    expect(shut.admitted).toEqual([])
    expect(shut.queue.find((e) => e.issue === issue)?.reason).toMatchObject({
      kind: 'tests',
      message:
        'the test line is long: 3 steps wait for a slot beside 1 running, half of them for over 5 min, longer than the 0.5 min a step takes (median of the last day)',
    })
    await world.db.sql`DELETE FROM factory.capacity_slots WHERE id IN ('w2', 'w3')`
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('a host that booted 5 min ago admits nothing new, whatever the load: the reason names the boot', async () => {
    const issue = await world.queued({ repo: 'app' })
    world.host.uptimeValue = ok(5 * 60_000)
    const result = await pass()
    expect(result.admitted).toEqual([])
    expect(result.queue.find((e) => e.issue === issue)?.reason).toMatchObject({ kind: 'boot' })
    expect(result.queue.find((e) => e.issue === issue)?.reason?.message).toContain('host booted 5 min ago')
    world.host.uptimeValue = { ok: false, error: { kind: 'unreadable', detail: 'no boottime' } }
    const unread = await pass()
    expect(unread.admitted.map((a) => a.issue)).toEqual([issue])
    expect(unread.notes).toContain('uptime reading failed (no boottime): the boot grace does not apply this pass')
    world.host.uptimeValue = ok(24 * 3_600_000)
  })

  test('a drain of the whole queue keeps every project out; nothing running is touched', async () => {
    const a = await world.queued({ repo: 'app' })
    await pass()
    const b = await world.queued({ repo: 'solo' })
    value(await setQueueState(world.deps, { project: null, state: 'drain', by: 'owner' }))
    expect(reasons(await pass())).toEqual({ [b]: 'drain' })
    expect(await state(1)).toBe('working')
    expect(a).toBe(issueId(1))
  })

  test('every account closed: never spills, and the reason names when the first one opens', async () => {
    world.accounts.rows = [closedAccount('a')]
    const issue = await world.queued({ repo: 'app' })
    const result = await pass()
    const reason = result.queue.find((e) => e.issue === issue)?.reason
    expect(reason).toMatchObject({ kind: 'window', opensAt: new Date('2026-11-07T15:00:00Z') })
    expect(reason?.message).toContain('5 h window is at 100 %')
  })

  test('prio orders the queue, higher first, before age', async () => {
    world.accounts.rows = [account('a'), account('b'), account('c')]
    await world.queued({ repo: 'app' })
    const second = await world.queued({ repo: 'app' })
    const third = await world.queued({ repo: 'app' })
    value(await setPrio(world.deps, { issue: third, value: 50, key: key('prio', 'p') }))
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([third, issueId(1)])
    expect(result.queue.map((e) => e.issue)).toContain(second)
  })

  test('stop the line: with an incident queued, only the fix is admitted in its project', async () => {
    world.accounts.rows = [account('a'), account('b')]
    const feature = await world.queued({ repo: 'solo' })
    const fix = await world.queued({ repo: 'solo', kind: 'incident' })
    const other = await world.queued({ repo: 'app' })
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([fix, other])
    expect(reasons(result)[feature]).toBe('line')
    // the fix is working: the line stays stopped until it is not queued or working
    expect(reasons(await pass())[feature]).toBe('line')
    await world.send(fix, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    await world.send(fix, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'fixed' }, 'lead')
    nextStart()
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([feature])
  })

  test('a monitor incident whose alerts are up again is admitted beside the rest of its project', async () => {
    world.accounts.rows = [account('a'), account('b')]
    const other = await world.queued({ repo: 'app' })
    const incident = await world.queued({ repo: 'app', kind: 'incident' })
    const at = world.clock.now()
    await world.db.sql`
      UPDATE factory.issue_events SET payload = payload || '{"filer":{"source":"kuma"}}'::jsonb
      WHERE issue_id = ${incident} AND kind = 'filed'`
    await world.db.sql`
      INSERT INTO factory.intake_signals (id, source, kind, origin, trust, repo, title, text, fingerprint, state, received_at, issue_id, alert)
      SELECT 'signal_1', 'kuma', 'alert', 'infrastructure', 'machine', 'app', 'api', '', 'f', 'filed', ${at}, ${incident},
        '{"status":"down","subject":"api"}'::jsonb`
    await world.db.sql`
      INSERT INTO factory.intake_subjects (source, subject, issue_id, filed_at, last_seen)
      VALUES ('kuma', 'api', ${incident}, ${at}, ${at})`
    expect(reasons(value(await queueView(world.deps)) as never)[other]).toBe('line')
    await world.db.sql`UPDATE factory.intake_subjects SET up_at = ${at}`
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([incident, other])
  })

  test('an Issue with an open blocker is not admitted and says what it waits for', async () => {
    const blocker = await world.file({ repo: 'app' })
    const dependent = await world.file({ repo: 'app' })
    const { settleIssue } = await import('../../src/app/planning-chain.ts')
    value(await settleIssue(world.deps, { issue: dependent, after: [blocker] }))
    value(await settleIssue(world.deps, { issue: blocker, after: [] }))
    const result = await pass()
    expect(result.admitted.map((a) => a.issue)).toEqual([blocker])
    expect(result.queue.find((e) => e.issue === dependent)?.reason).toMatchObject({
      kind: 'chain',
      message: 'waits for Issue 1 to close',
    })
    await world.send(blocker, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    await world.send(blocker, 'closed', 'closed', { attempt: 1, outcome: 'dropped', reason: 'not needed' }, 'lead')
    nextSample()
    value(await admissionPass(world.deps))
    expect(await state(2)).toBe('working')
  })

  test('an Issue whose repo is no project the factory has read stays queued with that reason', async () => {
    const issue = await world.queued({ repo: '/src/unknown' })
    expect(reasons(await pass())).toEqual({ [issue]: 'unknown_project' })
  })

  test('the pass is replay-safe: the same pass again admits nothing twice, concurrent passes admit once', async () => {
    world.accounts.rows = [account('a'), account('b')]
    await world.queued({ repo: 'solo' })
    await Promise.all([admissionPass(world.deps), admissionPass(world.deps)])
    const [{ n }] = await world.db.sql`SELECT count(*)::int AS n FROM factory.issue_events WHERE kind = 'admitted'`
    expect(n).toBe(1)
    const [{ claims }] = await world.db.sql`SELECT count(*)::int AS claims FROM factory.capacity_claims`
    expect(claims).toBe(1)
    const effects = await world.db.sql`SELECT key FROM factory.issue_effects WHERE kind = 'start_lead'`
    expect(effects.map((e: { key: string }) => e.key)).toEqual(['start_lead:issue_1:1'])
  })

  test('the queue view shows the order and the reasons without admitting anything', async () => {
    world.accounts.rows = [account('me', { fiveHourUsed: 80 })]
    await world.queued({ repo: 'app' })
    const second = await world.queued({ repo: 'app' })
    const view = value(await queueView(world.deps))
    expect(view.queue.map((e) => [e.issue, e.reason?.kind ?? null])).toEqual([
      [issueId(1), null],
      [second, 'window'],
    ])
    expect(await state(1)).toBe('queued')
  })
})

describe('lending a place while nobody else could start', () => {
  const lend = async (on: boolean, project: string | null = null) =>
    value(await setLending(world.deps, { project, on, why: null, by: 'owner' }))
  const queued = async (repo: string, n: number) => {
    const issues = []
    for (let i = 0; i < n; i++) issues.push(await world.queued({ repo }))
    return issues
  }
  /** One look a pace window: who it admits. */
  const look = async () => {
    const result = await pass()
    nextStart()
    return result.admitted.map((a) => a.issue)
  }
  const lentClaims = async () =>
    ((await world.db.sql`SELECT issue_id FROM factory.capacity_claims WHERE lent`) as { issue_id: string }[]).map(
      (r) => r.issue_id,
    )
  const stretches = async () =>
    (await world.db.sql`
      SELECT ended_at FROM factory.machine_changes WHERE source = 'queue lend' ORDER BY id`) as {
      ended_at: Date | null
    }[]

  beforeEach(() => {
    world.accounts.rows = [account('a'), account('b'), account('c')]
  })

  test('off by default: nobody is let in beyond leads', async () => {
    const [one, two] = await queued('app', 4)
    expect([...(await look()), ...(await look()), ...(await look())]).toEqual([one, two] as never)
  })

  test('on: one a look and two a project, a fix still finds its place, and the stretch ends with the last lent claim', async () => {
    const app = await queued('app', 6)
    await lend(true)
    expect(await look()).toEqual(app.slice(0, 2))
    expect(await look()).toEqual([app[2] as never])
    expect(await look()).toEqual([app[3] as never])
    expect(await look()).toEqual([])
    expect(await lentClaims()).toEqual([app[2], app[3]].map(String).toSorted())
  })

  test('a fix beside two lent leads, and the stretch ends when they are gone', async () => {
    await lend(true, 'app')
    const app = await queued('app', 3)
    expect(await look()).toEqual(app.slice(0, 2))
    expect(await look()).toEqual([app[2] as never])
    expect(await lentClaims()).toEqual([app[2] as string])
    const fix = await world.queued({ repo: 'app', kind: 'incident' })
    expect(await look()).toEqual([fix])
    expect((await stretches()).map((s) => s.ended_at)).toEqual([null])
    value(await releaseClaim(world.deps, app[2] as never))
    await lend(false)
    await look()
    expect((await stretches())[0]?.ended_at).not.toBeNull()
  })

  test("another project's work ends further lending, and a running lead stays", async () => {
    await lend(true)
    const app = await queued('app', 3)
    expect(await look()).toEqual(app.slice(0, 2))
    expect(await look()).toEqual([app[2] as never])
    const [more] = await queued('app', 1)
    const [lab] = await queued('lab', 1)
    expect(await look()).toEqual([lab as string] as never)
    expect(await lentClaims()).toEqual([app[2] as string])
    expect(more).toBeDefined()
  })

  test("another project's dated Issue is nothing to start, so it holds no lending back", async () => {
    await lend(true)
    const app = await queued('app', 3)
    await world.queued({ repo: 'lab', notBefore: '2027-01-01T00:00:00Z' })
    expect(await look()).toEqual(app.slice(0, 2))
    expect(await look()).toEqual([app[2] as never])
  })

  test('never where the file says leads: 1, and never on a loaded host', async () => {
    await lend(true)
    const [solo] = await queued('solo', 2)
    expect(await look()).toEqual([solo as never])
    const [one, two] = await queued('app', 3)
    expect(await look()).toEqual([one, two] as never)
    world.host.loadValue = ok(75)
    expect(await look()).toEqual([])
  })
})

describe('claims and the claim on resume', () => {
  const asked = async () => {
    // a lead that asked the owner a question: the machine waits on a decision
    await world.send(issueId(1), 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    await world.send(issueId(1), 'asked', 'asked', { attempt: 1, decision: { id: 'd1', summary: 'which?' } }, 'lead')
  }

  test('a wait that needs a person gives the claim back at the next pass; the next Issue of a full repo runs meanwhile', async () => {
    const one = await world.queued({ repo: 'solo' })
    const two = await world.queued({ repo: 'solo' })
    await pass()
    expect(await state(1)).toBe('working')
    expect(reasons(await admissionPass(world.deps).then(value))[two]).toBe('claim')
    await asked()
    nextSample()
    const next = await pass()
    expect(next.admitted.map((a) => a.issue)).toEqual([two])
    expect(one).toBe(issueId(1))
  })

  test('the answered lead takes a claim back before it is told: refused while the repo is full, then granted when it frees', async () => {
    const one = await world.queued({ repo: 'solo' })
    const two = await world.queued({ repo: 'solo' })
    await pass()
    await asked()
    nextSample()
    await pass() // gives Issue 1's claim back, admits Issue 2
    expect(await state(2)).toBe('working')

    await world.send(one, 'answered', 'answered', { decision: 'd1', answer: 'the first' }, 'owner')
    expect(await state(1)).toBe('working')
    const refused = await resumeClaim(world.deps, one)
    expect(refused).toMatchObject({ ok: false, error: { kind: 'refused' } })
    expect(!refused.ok && refused.error.detail).toContain('waits for a claim in solo')

    // asked again after a minute, not on the outbox's doubling backoff: a freed place is taken within a minute
    expect(!refused.ok && refused.error.retryAfterMs).toBe(WAKE_RETRY_MS)

    // the owed lead is served before any new one: a third Issue cannot take the place it waits for
    const three = await world.queued({ repo: 'solo' })
    await world.send(two, 'lead_started', 'lead_started', { attempt: 1, terminal: 't2' })
    await world.send(two, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'done' }, 'lead')
    nextSample()
    const result = await pass()
    expect(result.admitted).toEqual([])
    expect(reasons(result)[three]).toBe('claim')
    expect(value(await resumeClaim(world.deps, one))).toEqual({ result: 'taken' })
    expect(value(await resumeClaim(world.deps, one))).toEqual({ result: 'held' })
    // a closed Issue is an answer, not the `gone` of a lost database
    expect(value(await resumeClaim(world.deps, two))).toEqual({ result: 'closed' })
  })

  test("a claim taken inside a Decision wait (the Judge's back) stands past the pass until the lead settles; one from before the wait goes back", async () => {
    const one = await world.queued({ repo: 'solo' })
    const two = await world.queued({ repo: 'solo' })
    await pass()
    await asked()
    const claims = async () =>
      (await world.db.sql`SELECT issue_id FROM factory.capacity_claims ORDER BY issue_id`).map(
        (r: { issue_id: string }) => r.issue_id,
      )
    // the claim from before the wait is no one's: Issue 2 takes the place
    nextSample()
    await pass()
    expect(await claims()).toEqual([issueId(2)])
    await world.send(two, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'done' }, 'lead')

    // the lead the Judge's back woke takes a claim after the wait began: it stands, and counts as a lead at work
    world.clock.advance(1_000)
    expect(value(await resumeClaim(world.deps, one))).toEqual({ result: 'taken' })
    nextSample()
    await pass()
    expect(await claims()).toEqual([one])
    const three = await world.queued({ repo: 'solo' })
    nextSample()
    expect(reasons(await pass())[three]).toBe('claim')

    // it settles: the Issue works again and keeps the place
    await world.send(one, 'answered', 'answered', { decision: 'd1', answer: 'the first' }, 'owner')
    nextSample()
    await pass()
    expect(await claims()).toEqual([one])
    expect(value(await releaseClaim(world.deps, one))).toBe(true)
  })

  test('a lead back from a wait takes its lane place back too: refused while another lead of a capped lane works, granted when it closes', async () => {
    world.accounts.rows = [account('a'), account('b')]
    const one = await world.queued({ repo: 'lab', lane: 'apple' })
    const two = await world.queued({ repo: 'lab', lane: 'apple' })
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([one])
    await asked()
    nextSample()
    // Issue 1 gave its claim, and with it its lane place, back: Issue 2 runs in the lane meanwhile
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([two])

    await world.send(one, 'answered', 'answered', { decision: 'd1', answer: 'the first' }, 'owner')
    const refused = await resumeClaim(world.deps, one)
    expect(refused).toMatchObject({ ok: false, error: { kind: 'refused' } })
    expect(!refused.ok && refused.error.detail).toContain('lane apple is full (1 of 1): Issue 2')

    await world.send(two, 'lead_started', 'lead_started', { attempt: 1, terminal: 't2' })
    await world.send(two, 'closed', 'closed', { attempt: 1, outcome: 'done', reason: 'done' }, 'lead')
    expect(value(await resumeClaim(world.deps, one))).toEqual({ result: 'taken' })
  })

  test('three owed leads and one free claim: the earliest wait end takes it, the others take the following ones, a replay takes nothing twice', async () => {
    const one = await world.queued({ repo: 'solo' })
    const two = await world.queued({ repo: 'solo' })
    const three = await world.queued({ repo: 'solo' })
    const issues = [one, two, three]
    // each lead is admitted in turn, asks the owner and so gives its claim back
    for (const [index, issue] of issues.entries()) {
      nextSample()
      expect((await pass()).admitted.map((a) => a.issue)).toEqual([issue])
      await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: `t${index}` })
      await world.send(
        issue,
        'asked',
        'asked',
        { attempt: 1, decision: { id: `d${index}`, summary: 'which?' } },
        'lead',
      )
    }
    nextSample()
    await pass()
    // answered in the order 3, 1, 2: that is the order the waits ended in, not the Issue numbers
    for (const [index, issue] of [three, one, two].entries()) {
      world.clock.advance(1_000)
      const decision = `d${issues.indexOf(issue)}`
      await world.send(issue, `answered-${index}`, 'answered', { decision, answer: 'the first' }, 'owner')
    }
    const claims = async () =>
      (await world.db.sql`SELECT issue_id FROM factory.capacity_claims ORDER BY issue_id`).map(
        (row: { issue_id: string }) => row.issue_id,
      )

    // a herd waits its turn: only the first in order is a stall, the ones behind it are a rightful wait
    expect(value(await claimStalled(world.deps, [one, two, three]))).toEqual([{ issue: three, account: 'me' }])
    // no owed lead is refused while a claim is free for the first of them: the ones behind wait, the first takes it
    for (const behind of [one, two]) expect(await resumeClaim(world.deps, behind)).toMatchObject({ ok: false })
    expect(value(await resumeClaim(world.deps, three))).toEqual({ result: 'taken' })
    expect(value(await resumeClaim(world.deps, three))).toEqual({ result: 'held' })
    expect(await claims()).toEqual([three])
    expect(value(await claimStalled(world.deps, [one, two]))).toEqual([])
    const behind = await resumeClaim(world.deps, one)
    expect(behind).toMatchObject({ ok: false })
    expect(!behind.ok && behind.error.detail).toContain('resumes on account me, which never holds a resume back')

    // the claim frees when its lead is done: the next in order takes it, and only it
    await world.send(three, 'cancelled-3', 'cancelled', { reason: 'x' }, 'owner')
    expect(await resumeClaim(world.deps, two)).toMatchObject({ ok: false })
    expect(value(await resumeClaim(world.deps, one))).toEqual({ result: 'taken' })
    expect(await claims()).toEqual([one])
    await world.send(one, 'cancelled-1', 'cancelled', { reason: 'x' }, 'owner')
    expect(value(await resumeClaim(world.deps, two))).toEqual({ result: 'taken' })
    expect(await claims()).toEqual([two])
  })

  test('the steward sees a note refused for a claim: the read, and the repos that have one free', async () => {
    const one = await world.queued({ repo: 'solo' })
    const two = await world.queued({ repo: 'solo' })
    await pass()
    await asked()
    nextSample()
    await pass()
    await world.send(one, 'answered', 'answered', { decision: 'd1', answer: 'the first' }, 'owner')
    // the repo's one place is Issue 2's
    expect(value(await claimStalled(world.deps, [one]))).toEqual([])
    const [note] = await world.db
      .sql`SELECT key FROM factory.issue_effects WHERE kind = 'note_lead' AND issue_id = ${one}`
    for (const minute of [0, 5]) {
      await world.db.sql`
        INSERT INTO factory.issue_effect_runs (effect_key, at, ok, error_kind, detail)
        VALUES (${note.key}, ${new Date(world.clock.now().getTime() + minute * 60_000)}, false, 'refused', 'Issue 1 waits for a claim in solo: the repo runs 1 of 1 leads (Issue 2)')`
    }
    const refused = await loopReads(world.db.sql).claimRefusals(10)
    expect(refused).toMatchObject([{ issue: one, repo: 'solo', refusals: 2 }])
    // a run of another kind after them (the lead was mid-turn) ends the run: the claim was taken
    await world.db.sql`
      INSERT INTO factory.issue_effect_runs (effect_key, at, ok, error_kind, detail)
      VALUES (${note.key}, ${world.clock.now()}, false, 'refused', 'the lead is mid-turn')`
    expect(await loopReads(world.db.sql).claimRefusals(10)).toEqual([])
    // Issue 2 closes: the place is free, and the refusal is a stall that names the account the lead resumes on
    await world.send(two, 'cancelled', 'cancelled', { reason: 'x' }, 'owner')
    expect(value(await claimStalled(world.deps, [one]))).toEqual([{ issue: one, account: 'me' }])
  })

  const answered = async (issue: ReturnType<typeof issueId>) => {
    await world.send(issue, 'answered', 'answered', { decision: 'd1', answer: 'the first' }, 'owner')
  }

  test('a woken lead resumes on its own account, however long the wait and whatever the account carries', async () => {
    world.accounts.rows = [account('me', { fiveHourUsed: 80 })]
    const one = await world.queued({ repo: 'app' })
    const two = await world.queued({ repo: 'solo' })
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([one])
    nextSample()
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([two])
    await asked()
    nextSample()
    await pass() // Issue 1 gave its claim back
    // a long wait: more than the newest 200 assignments were written since Issue 1 was admitted
    await world.db.sql`
      INSERT INTO factory.capacity_assignments (issue_id, attempt, account, repo, assigned_at)
      SELECT ${two}, n, 'x', 'solo', ${world.clock.now()} FROM generate_series(2, 250) AS n`
    await answered(one)
    const three = await world.queued({ repo: 'lab' })
    nextStart()
    // the account already carries a lead and owes one: its window is open, so it takes another
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([three])
    expect(value(await resumeClaim(world.deps, one))).toEqual({ result: 'taken' })
    const [claim] = await world.db.sql`SELECT account FROM factory.capacity_claims WHERE issue_id = ${one}`
    expect(claim.account).toBe('me')
  })

  test('the claim of a closed Issue goes back by the sweep or by finalize, idempotently', async () => {
    const one = await world.queued({ repo: 'solo' })
    await pass()
    expect(value(await releaseClaim(world.deps, one))).toBe(true)
    expect(value(await releaseClaim(world.deps, one))).toBe(false)
    // a working Issue without a claim is owed one: resume takes it
    expect(value(await resumeClaim(world.deps, one))).toEqual({ result: 'taken' })
    await world.send(one, 'cancelled', 'cancelled', { reason: 'x' }, 'owner')
    await pass()
    const [{ claims }] = await world.db.sql`SELECT count(*)::int AS claims FROM factory.capacity_claims`
    expect(claims).toBe(0)
  })
})

describe("a project's accounts list", () => {
  test('each candidate gets an account its project allows; a listed project never takes the best account outside its list', async () => {
    world.accounts.rows = [
      account('best', { position: 1 }),
      account('me', { position: 2 }),
      account('third', { position: 3 }),
    ]
    const [listed, free] = [await world.queued({ repo: 'listed' }), await world.queued({ repo: 'solo' })]
    const result = await pass()
    expect(result.admitted).toEqual([
      { issue: listed, attempt: 1, account: 'me', repo: 'listed' },
      { issue: free, attempt: 1, account: 'best', repo: 'solo' },
    ])
  })

  test('with every listed account closed the Issue waits on window naming the list, while an open account outside it stays unused', async () => {
    world.accounts.rows = [closedAccount('me'), closedAccount('third'), account('best')]
    const one = await world.queued({ repo: 'listed' })
    const result = await pass()
    expect(result.admitted).toEqual([])
    const entry = result.queue.find((e) => e.issue === one)
    expect(entry?.reason?.kind).toBe('window')
    expect(entry?.reason?.message).toContain("the project's list (me, third)")
    expect(entry?.reason?.opensAt).not.toBeNull()
  })
})

describe("a project's accounts list: warnings", () => {
  test('a listed name no reading carries is a warning of the project, read at view time and not stored', async () => {
    world.accounts.rows = [account('me')]
    await pass()
    const warnings = async (name: string) =>
      value(await projectStates(world.deps)).find((s) => s.project.name === name)?.project.projectWarnings ?? []
    expect(await warnings('listed')).toEqual([expect.stringContaining('no reading carries third')])
    expect(await warnings('app')).toEqual([])
    world.accounts.rows = [account('me'), account('third')]
    nextSample()
    await pass()
    expect(await warnings('listed')).toEqual([])
  })
})

describe('a walled lead moves to another account', () => {
  const wall = (issue: ReturnType<typeof issueId>) =>
    world.send(issue, 'wall', 'stalled', { attempt: 1, cause: 'wall', detail: 'the account ran out' }, 'factory')
  const claimOf = async (issue: ReturnType<typeof issueId>) =>
    (await world.db.sql`SELECT account FROM factory.capacity_claims WHERE issue_id = ${issue}`)[0]?.account

  test('the attempt and its claim go to another open account; the account it left is never the answer', async () => {
    world.accounts.rows = [account('me'), account('other', { weeklyUsed: 60 })]
    const one = await world.queued({ repo: 'solo' })
    expect((await pass()).admitted).toEqual([{ issue: one, attempt: 1, account: 'me', repo: 'solo' }])
    await wall(one)
    world.accounts.rows = [closedAccount('me'), account('other', { weeklyUsed: 60 })]
    nextSample()
    await pass()
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 1 }))).toEqual({ from: 'me', to: 'other' })
    expect(value(await accountOf(world.deps, one, 1))).toBe('other')
    expect(await claimOf(one)).toBe('other')
    // moved once: the same call finds no other account open (me is closed)
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 1 }))).toBeNull()
  })

  test('a spent account loses its resting lead; one closed by the ceiling alone keeps it', async () => {
    world.accounts.rows = [account('me'), account('other', { weeklyUsed: 60 })]
    const one = await world.queued({ repo: 'solo' })
    await pass()
    const port = capacityForLeads(world.deps, exhaust)
    const move = () => port.seats.moveSpent({ issue: one, attempt: 1 })
    const read = async (me: ReturnType<typeof account>) => {
      world.accounts.rows = [me, account('other', { weeklyUsed: 60 })]
      nextSample()
      await pass()
    }
    await read(account('me', { weeklyUsed: 99, open: false, closedWhy: 'weekly at 99 %, at its ceiling of 98 %' }))
    expect(value(await move())).toBeNull()
    await read(account('me', { weeklyUsed: 100, open: false }))
    expect(value(await move())).toEqual({ from: 'me', to: 'other' })
    expect(value(await accountOf(world.deps, one, 1))).toBe('other')
    expect(await claimOf(one)).toBe('other')
    expect(value(await move())).toBeNull()
  })

  test('a lead of a project with a list moves only to a listed account, else it stays', async () => {
    world.accounts.rows = [account('me', { position: 1 }), account('best', { position: 2 }), closedAccount('third')]
    const one = await world.queued({ repo: 'listed' })
    expect((await pass()).admitted).toEqual([{ issue: one, attempt: 1, account: 'me', repo: 'listed' }])
    await wall(one)
    world.accounts.rows = [closedAccount('me'), account('best', { position: 2 }), closedAccount('third')]
    nextSample()
    await pass()
    // 'best' is open but not listed: the lead stays on its wall
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 1 }))).toBeNull()
    expect(await claimOf(one)).toBe('me')
    world.accounts.rows = [closedAccount('me'), account('best', { position: 1 }), account('third', { position: 2 })]
    nextSample()
    await pass()
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 1 }))).toEqual({ from: 'me', to: 'third' })
    expect(await claimOf(one)).toBe('third')
  })

  test('no other open account, or an Issue that is not on a wall: it stays where it is', async () => {
    world.accounts.rows = [account('me'), account('other', { weeklyUsed: 60 })]
    const one = await world.queued({ repo: 'solo' })
    await pass()
    // not waiting on a wall: nothing moves
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 1 }))).toBeNull()
    await wall(one)
    // the other account is closed too
    world.accounts.rows = [closedAccount('me'), closedAccount('other')]
    nextSample()
    await pass()
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 1 }))).toBeNull()
    // an attempt that is no longer the Issue's newest
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 2 }))).toBeNull()
    expect(await claimOf(one)).toBe('me')
  })
})

describe('the ports other packages take', () => {
  test('the leads get the account an attempt was admitted on, default when it was admitted outside capacity, and give a claim back once', async () => {
    const port = capacityForLeads(world.deps, exhaust)
    const admitted = await world.queued({ repo: 'solo' })
    await pass()
    expect(value(await port.seats.seat({ issue: admitted, attempt: 1 }))).toEqual({ account: 'me' })
    expect(value(await port.seats.seat({ issue: admitted, attempt: 2 }))).toEqual({ account: 'default' })
    expect(value(await port.claims.release({ issue: admitted, attempt: 1 }))).toBeUndefined()
    expect(value(await port.claims.release({ issue: admitted, attempt: 1 }))).toBeUndefined()
    const [{ n }] = await world.db.sql`SELECT count(*)::int AS n FROM factory.capacity_claims`
    expect(n).toBe(0)
    expect(value(await port.claims.resume({ issue: admitted, attempt: 1 }))).toBe('claimed')
    expect(value(await port.claims.resume({ issue: issueId(999), attempt: 1 }))).toBe('closed')
  })

  test('the window of an account is when its newest reading says it opens again; an unknown account or reset has none', async () => {
    const port = capacityForLeads(world.deps, exhaust)
    world.accounts.rows = [
      closedAccount('me'),
      // the wall came before the sample: the window nearest its limit is the one that closes
      account('behind', { fiveHourUsed: 97, weeklyUsed: 40, wallResetAt: new Date('2026-11-07T15:00:00Z') }),
      account('week', { fiveHourUsed: null, weeklyUsed: 98, wallResetAt: new Date('2026-11-10T00:00:00Z') }),
      account('open', { fiveHourResetsAt: null, weeklyResetsAt: null }),
    ]
    value(await admissionPass(world.deps))
    const hit = new Date(world.clock.now().getTime() + 1_000)
    expect(value(await port.windows.wall('me'))).toEqual({ resetAt: new Date('2026-11-07T15:00:00Z') })
    expect(value(await port.windows.wall('behind', hit))).toEqual({ resetAt: new Date('2026-11-07T15:00:00Z') })
    expect(value(await port.windows.wall('week', hit))).toEqual({ resetAt: new Date('2026-11-10T00:00:00Z') })
    // a sample taken after the wall that shows the account open: it is open
    expect(value(await port.windows.wall('behind', new Date(world.clock.now().getTime() - 60_000)))).toEqual({
      resetAt: null,
    })
    expect(value(await port.windows.wall('open', hit))).toEqual({ resetAt: null })
    expect(value(await port.windows.wall('nobody'))).toEqual({ resetAt: null })
  })

  test('no lead is admitted while every account is walled or spent: me and me2 at their 5-hour ceiling, iu at 100 % weekly with no 5-hour window', async () => {
    const one = await world.queued({ repo: 'solo' })
    const walled = (name: string) =>
      closedAccount(name, { fiveHourUsed: 94, closedWhy: 'its 5 h window is at 94 % (limit 90)' })
    const iu = (extra: Parameters<typeof account>[1] = {}) =>
      account('iu', { fiveHourUsed: null, fiveHourResetsAt: null, weeklyUsed: 100, ...extra })
    world.accounts.rows = [
      walled('me'),
      walled('me2'),
      iu({
        open: false,
        closedWhy: 'weekly at 100 %, at its ceiling of 98 %',
        opensAt: new Date('2026-11-09T00:00:00Z'),
      }),
    ]
    expect((await pass()).admitted).toEqual([])
    expect(reasons(await pass())[one]).toBe('window')
    // the verdict lags the weekly figure: iu still reads open at 100 %, and still takes nothing
    nextSample()
    world.accounts.rows = [walled('me'), walled('me2'), iu()]
    expect((await pass()).admitted).toEqual([])
    expect(await state(issueNumber(one))).not.toBe('working')
    const [held] = await world.db.sql`SELECT account FROM factory.capacity_claims WHERE issue_id = ${one}`
    expect(held).toBeUndefined()
  })

  test('a lead walled on an account at 100 % weekly with no 5-hour window is moved to an open account, never woken on it', async () => {
    const spentIu = (extra: Parameters<typeof account>[1] = {}) =>
      account('iu', { fiveHourUsed: null, fiveHourResetsAt: null, weeklyUsed: 100, open: false, ...extra })
    world.accounts.rows = [account('iu'), closedAccount('me')]
    const one = await world.queued({ repo: 'solo' })
    expect((await pass()).admitted).toEqual([{ issue: one, attempt: 1, account: 'iu', repo: 'solo' }])
    await world.send(one, 'wall', 'stalled', { attempt: 1, cause: 'wall', detail: 'the account ran out' }, 'factory')
    const claimOf = async (issue: typeof one) =>
      (await world.db.sql`SELECT account FROM factory.capacity_claims WHERE issue_id = ${issue}`)[0]?.account
    const port = capacityForLeads(world.deps, exhaust)
    // no reset on the reading, no other account open: the window is not open, the lead is not woken on it
    world.accounts.rows = [spentIu(), closedAccount('me')]
    nextSample()
    await pass()
    const reset = value(await port.windows.wall('iu', new Date(world.clock.now().getTime() - 120_000)))
    expect(reset.resetAt).not.toBeNull()
    expect(reset.resetAt?.getTime() ?? 0).toBeGreaterThan(world.clock.now().getTime())
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 1 }))).toBeNull()
    expect(await claimOf(one)).toBe('iu')
    // another account opens: the lead moves there
    world.accounts.rows = [spentIu(), account('me', { weeklyUsed: 60 })]
    nextSample()
    await pass()
    expect(value(await moveWalled(world.deps, { issue: one, attempt: 1 }))).toEqual({ from: 'iu', to: 'me' })
    expect(await claimOf(one)).toBe('me')
  })

  test('a wall marks its account limit-hit until the window it ran into resets, whatever a lagging sample says; a throttle marks nothing', async () => {
    exhausted.length = 0
    const port = capacityForLeads(world.deps, exhaust)
    // iu reads 59 % weekly (a lagging session's figure) while its lead was refused: the weekly window is the one it ran into
    world.accounts.rows = [
      account('iu', {
        fiveHourUsed: null,
        fiveHourResetsAt: null,
        weeklyUsed: 59,
        weeklyResetsAt: new Date('2026-11-09T16:00:00Z'),
      }),
      account('calm', { fiveHourUsed: 10, weeklyUsed: 20 }),
      account('near', { fiveHourUsed: 95, wallResetAt: new Date('2026-11-07T15:00:00Z') }),
    ]
    value(await admissionPass(world.deps))
    expect(value(await port.windows.hit('iu', world.clock.now()))).toEqual({ until: new Date('2026-11-09T16:00:00Z') })
    expect(value(await port.windows.hit('near', world.clock.now()))).toEqual({
      until: new Date('2026-11-07T15:00:00Z'),
    })
    expect(value(await port.windows.hit('calm', world.clock.now()))).toEqual({ until: null })
    expect(value(await port.windows.hit('nobody', world.clock.now()))).toEqual({ until: null })
    // both windows look used and neither is near: the sooner reset is marked
    world.accounts.rows = [
      account('both', {
        fiveHourUsed: 55,
        fiveHourResetsAt: new Date('2026-11-09T16:00:00Z'),
        weeklyUsed: 60,
        weeklyResetsAt: new Date('2026-11-07T15:00:00Z'),
      }),
    ]
    nextSample()
    value(await admissionPass(world.deps))
    expect(value(await port.windows.hit('both', world.clock.now()))).toEqual({
      until: new Date('2026-11-07T15:00:00Z'),
    })
    // a stop recorded long after it happened (a spool replay) marks nothing
    expect(value(await port.windows.hit('both', new Date(world.clock.now().getTime() - 11 * 60_000)))).toEqual({
      until: null,
    })
    expect(exhausted).toEqual([
      { account: 'iu', until: new Date('2026-11-09T16:00:00Z') },
      { account: 'near', until: new Date('2026-11-07T15:00:00Z') },
      { account: 'both', until: new Date('2026-11-07T15:00:00Z') },
    ])
  })

  test('an account is spent only at its own limit: a closed one below it is not', async () => {
    const port = capacityForLeads(world.deps, exhaust)
    world.accounts.rows = [
      // the factory's ceiling: closed at 99 %, the account still takes prompts
      account('ceiling', {
        weeklyUsed: 99,
        fiveHourUsed: 40,
        open: false,
        closedWhy: 'weekly at 99 %, at its ceiling of 98 %',
      }),
      closedAccount('window'),
      account('week', { weeklyUsed: 100, fiveHourUsed: null, open: false }),
      account('hit', { open: false, exhaustedUntil: new Date(world.clock.now().getTime() + 3_600_000) }),
      account('open'),
    ]
    value(await admissionPass(world.deps))
    expect(value(await port.windows.spent('ceiling'))).toBe(false)
    expect(value(await port.windows.spent('window'))).toBe(true)
    expect(value(await port.windows.spent('week'))).toBe(true)
    expect(value(await port.windows.spent('hit'))).toBe(true)
    expect(value(await port.windows.spent('open'))).toBe(false)
    expect(value(await port.windows.spent('nobody'))).toBe(false)
  })

  test('the queue last moved when its newest event happened: none before there is one', async () => {
    expect(await queueMovedAt(world.db.sql)).toBeNull()
    await world.queued({ repo: 'solo' })
    expect(await queueMovedAt(world.db.sql)).toEqual(world.clock.now())
  })
})

describe("the package's order", () => {
  test('the open account first in the order is admitted though another has lower weekly use, and the order is stored', async () => {
    world.accounts.rows = [
      account('a', { weeklyUsed: 60, fiveHourUsed: 80 }),
      account('b', { weeklyUsed: 10, fiveHourUsed: 80 }),
    ]
    await world.queued({ repo: 'solo' })
    const result = await pass()
    expect(result.admitted.map((a) => a.account)).toEqual(['a'])
    expect(result.notes).toEqual([])
    const stored = await world.db
      .sql`SELECT account, bulk_open, bulk_position FROM factory.capacity_readings ORDER BY account`
    expect(stored.map((r: { account: string; bulk_position: number }) => [r.account, r.bulk_position])).toEqual([
      ['a', 1],
      ['b', 2],
    ])
  })

  test('a position the package names decides, not the order of the rows', async () => {
    world.accounts.rows = [account('a', { position: 2 }), account('b', { position: 1 })]
    await world.queued({ repo: 'solo' })
    expect((await pass()).admitted.map((a) => a.account)).toEqual(['b'])
  })

  test('an account the package closes takes no lead, and the refusal says why and when it opens', async () => {
    const opens = new Date('2026-11-07T15:00:00Z')
    world.accounts.rows = [account('a', { open: false, closedWhy: 'paused by its mode', opensAt: opens })]
    await world.queued({ repo: 'solo' })
    const result = await pass()
    expect(result.admitted).toEqual([])
    expect(result.queue[0]?.reason).toMatchObject({ kind: 'window', opensAt: opens })
    expect(result.queue[0]?.reason?.message).toContain('paused by its mode')
  })

  test('readings the poll stopped renewing go stale and admit nothing', async () => {
    world.accounts.rows = [account('a')]
    await world.queued({ repo: 'solo' })
    value(await admissionPass(world.deps, { limit: 0 }))
    world.accounts.fail = true
    world.clock.advance(31 * 60_000)
    const result = await pass()
    expect(result.admitted).toEqual([])
    expect(result.notes).toEqual([expect.stringContaining('account poll failed')])
  })
})

describe('a handed-over landing', () => {
  test('keeps its place while the handover is written: the freed claim admits no new lead', async () => {
    world.accounts.rows = [account('a')]
    const built = await world.queued({ repo: 'solo' })
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([built])
    const seat = { tier: 'sonnet', effort: 'high', role: 'lead' } as const
    await world.send(built, 'lead_started', 'lead_started', { attempt: 1, terminal: 't1', seat })
    await world.send(built, 'handed', 'handed_over', { attempt: 1, why: 'the merge window', ask: 1 })
    value(await releaseClaim(world.deps, built))

    const fresh = await world.queued({ repo: 'solo' })
    nextStart()
    const during = await pass()
    expect(during.admitted).toEqual([])
    expect(reasons(during)[fresh]).toBe('claim')

    await world.db.sql`UPDATE factory.issue_effects SET done_at = ${world.clock.now()} WHERE issue_id = ${built}`
    nextStart()
    expect((await pass()).admitted.map((a) => a.issue)).toEqual([built])
  })
})

describe('every reason that holds a change', () => {
  const samples = async () =>
    (await world.db.sql`
      SELECT kind, project, first_count AS first, any_count AS any FROM factory.wait_samples ORDER BY at, project, kind`) as {
      kind: string
      project: string
      first: number
      any: number
    }[]

  test('a high load and a full project give two reasons, the load first, and the sample counts both', async () => {
    world.accounts.rows = [account('a'), account('b')]
    await world.queued({ repo: 'solo' })
    await pass()
    const waiting = await world.queued({ repo: 'solo' })
    world.host.loadValue = ok(500)
    nextStart()
    await world.db.sql`DELETE FROM factory.wait_samples`
    const held = await pass()
    const entry = held.queue.find((e) => e.issue === waiting)
    expect(entry?.reason?.kind).toBe('load')
    expect(entry?.reasons?.map((r) => r.kind)).toEqual(['load', 'claim'])
    expect(await samples()).toEqual([
      { kind: 'total', project: '', first: 1, any: 1 },
      { kind: 'claim', project: 'solo', first: 0, any: 1 },
      { kind: 'load', project: 'solo', first: 1, any: 1 },
    ])
    // the interval keeps the first reason only
    const open = await world.db
      .sql`SELECT kind FROM factory.queue_intervals WHERE issue_id = ${waiting} AND to_at IS NULL`
    expect(open.map((r: { kind: string }) => r.kind)).toEqual(['load'])
  })

  test('an empty queue stores a total of 0, once in five minutes, and drops rows over 30 days', async () => {
    await world.db.sql`
      INSERT INTO factory.wait_samples (at, kind, project, first_count, any_count)
      VALUES (${new Date(world.clock.now().getTime() - 31 * 86_400_000)}, 'total', '', 3, 3)`
    await pass()
    nextSample()
    await pass()
    expect(await samples()).toEqual([{ kind: 'total', project: '', first: 0, any: 0 }])
    world.clock.advance(5 * 60_000)
    await pass()
    expect(await samples()).toHaveLength(2)
  })
})

describe('a paused product', () => {
  const pause = async () =>
    value(await setQueueState(world.deps, { project: 'app', state: 'drain', by: 'owner', paused: true }))
  /** the ledger row the hygiene loop writes for the dependency finding that names an advisory */
  const advised = (issue: string) =>
    world.db.sql`
      INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at, security)
      VALUES (${issue}, 'hygiene', 'app', 'deps', 'deps', ${world.clock.now()}, true)`

  test('starts no Issue, an incident or upkeep or a plan row included; only the security update, and run ends it', async () => {
    const incident = await world.queued({ repo: 'app', kind: 'incident' })
    const upkeep = await world.queued({ repo: 'app', title: 'Hygiene: dead code', kind: 'chore' })
    const row = await world.queued({ repo: 'app', title: 'A plan row', kind: 'feature' })
    const security = await world.queued({ repo: 'app', title: 'Hygiene: dependency refresh', kind: 'chore' })
    await advised(security)
    await pause()
    const held = await pass()
    expect(held.admitted.map((a) => a.issue)).toEqual([security])
    expect(reasons(held)).toEqual({ [incident]: 'drain', [upkeep]: 'drain', [row]: 'drain' })
    expect(held.queue.find((e) => e.issue === row)?.reason?.message).toMatch(
      /^app is paused since \w{3} \d{1,2} \w{3}(?: \d{4})?, by the owner\. Nothing starts there but security fixes\./,
    )
    value(await setQueueState(world.deps, { project: 'app', state: 'run', by: 'owner' }))
    nextStart()
    expect((await pass()).admitted.map((a) => a.issue)).toContain(incident)
  })

  test('an Issue that carries another finding beside the advisory stays held', async () => {
    const shared = await world.queued({ repo: 'app', title: 'Hygiene: two findings', kind: 'chore' })
    await advised(shared)
    await world.db.sql`
      INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at)
      VALUES (${shared}, 'hygiene', 'app', 'links', 'links:a.md', ${world.clock.now()})`
    await pause()
    expect(reasons(await pass())).toEqual({ [shared]: 'drain' })
  })

  test('the whole queue draining holds the security update too', async () => {
    const security = await world.queued({ repo: 'app', title: 'Hygiene: dependency refresh', kind: 'chore' })
    await advised(security)
    await pause()
    value(await setQueueState(world.deps, { project: null, state: 'drain', by: 'owner' }))
    expect(reasons(await pass())).toEqual({ [security]: 'drain' })
  })

  test('a pause with an end, of the whole queue or without a drain is refused', async () => {
    const until = new Date(world.clock.now().getTime() + 86_400_000).toISOString()
    for (const input of [
      { project: 'app', state: 'drain' as const, until },
      { project: null, state: 'drain' as const },
      { project: 'app', state: 'run' as const },
    ]) {
      const refused = await setQueueState(world.deps, { ...input, by: 'owner', paused: true })
      expect(refused).toMatchObject({ ok: false, error: { kind: 'refused' } })
    }
  })
})
