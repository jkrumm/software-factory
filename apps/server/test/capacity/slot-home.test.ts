import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { slotHomeReader } from '../../src/adapters/host/slot-home.ts'
import { forgetStepReads, slotHomeView, type StepHostDep, touchSlot } from '../../src/app/capacity-slots.ts'
import type { RemoteProbeAnswer, SlotHome } from '../../src/domains/capacity/ports.ts'
import { startWorld, value, type World } from '../planning/support.ts'

const AT = new Date('2027-01-01T12:00:00Z')
const UNTIL = new Date('2027-01-03T12:00:00Z')
const WORKTREE = '/src/p/.claude/worktrees/factory-1-1'
const GIB = 1024 ** 3

const ANSWER: RemoteProbeAnswer = {
  reading: {
    at: AT,
    cores: 12,
    load1: 2,
    ramMib: 24_000,
    availableMib: 18_000,
    diskSizeBytes: 177 * GIB,
    diskUsedBytes: 124 * GIB,
    memoryPressure: 0,
    ioPressure: 0,
  },
  copies: [],
  steps: [],
}

const PROJECT = {
  apiVersion: 'factory/v2',
  name: 'p',
  steps: {
    unit: { make: 'test', remote: true, bun: '1.4.3' },
    lint: { make: 'lint', remote: false },
    vault: { make: 'vault', needs: ['secrets'] },
    ios: { make: 'ios', needs: ['mac'], native: true },
    a: { make: 'a', dockerfile: 'a.Dockerfile' },
    b: { make: 'b', dockerfile: 'b.Dockerfile' },
    shots: { make: 'shots', needs: ['browser'] },
  },
}

describe('the switch that keeps test steps off the mini', () => {
  let world: World
  let silentSince: Date | null
  let home: SlotHome
  beforeAll(async () => {
    world = await startWorld()
  })
  afterAll(async () => {
    await world.stop()
  })
  beforeEach(async () => {
    await world.reset()
    world.clock.set(AT)
    forgetStepReads(world.deps.uow)
    silentSince = null
    home = { until: UNTIL, since: AT }
    await world.db.sql`
      INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES ('p', '/src/p', 'file', ${JSON.stringify(PROJECT)}::text::jsonb),
        ('q', '/src/q', 'file', ${JSON.stringify({
          apiVersion: 'factory/v2',
          name: 'q',
          steps: { shots: { make: 'shots', needs: ['browser'], dockerfile: 'b.Dockerfile' } },
        })}::text::jsonb),
        ('w', '/src/w', 'file', ${JSON.stringify({ ...PROJECT, name: 'w', work: true })}::text::jsonb)`
  })

  const host = (): StepHostDep => ({
    target: 'step-host',
    projects: ['p', 'q'],
    probe: { latest: () => (silentSince === null ? ANSWER : null), silentSince: () => silentSince },
  })
  const deps = () => ({
    ...world.deps,
    slots: 2,
    cores: 12,
    loadCeiling: 36,
    remote: host(),
    slotHome: async () => home,
  })
  const ask = async (name: string, extra: Partial<Parameters<typeof touchSlot>[1]> = {}) =>
    value(await touchSlot(deps(), { id: 'c', name, cwd: WORKTREE, remote: true, ...extra }))
  const placements = () => world.db.sql`SELECT name, host, why FROM factory.step_placements ORDER BY id`

  test('a step that may leave waits for a host, with the mini free', async () => {
    const taken = await ask('p unit')
    expect(taken).toMatchObject({ granted: true, host: 'vps' })
  })

  test('without the switch the free mini takes it', async () => {
    home = null
    silentSince = AT
    expect(await ask('p unit')).toMatchObject({ granted: true, host: 'mini' })
  })

  test('a host that refuses leaves it waiting, not on the mini', async () => {
    silentSince = AT
    const waiting = await ask('p unit')
    expect(waiting.granted).toBe(false)
    expect(waiting.why).toContain('test steps are off the mini until')
    expect(await placements()).toHaveLength(0)
  })

  test.each([
    ['an apple step', 'p apple', 'an apple step'],
    ['remote: false', 'p lint', 'remote: false'],
    ['a need only the mini has', 'p vault', 'needs secrets'],
    ['a native step on a server host', 'p ios', 'only a MacBook'],
    ['targets with different images', 'p make a b', 'different images'],
    ['a step the file does not name beside browser steps', 'q other', 'not named in project.yaml steps'],
    ['a browser with no image', 'p shots', 'names no dockerfile'],
  ])('%s still runs on the mini', async (_label, name, why) => {
    expect(await ask(name, { cwd: `/src/${name.split(' ')[0]}` })).toMatchObject({ granted: true, host: 'mini' })
    expect((await placements())[0]?.why).toContain(why)
  })

  test("a work repo's step runs on the mini", async () => {
    expect(await ask('w unit', { cwd: '/src/w' })).toMatchObject({ granted: true, host: 'mini' })
  })

  test('a call that cannot travel runs on the mini, its reason stored', async () => {
    expect(await ask('p unit', { remote: false, stays: 'it reads a secret' })).toMatchObject({ host: 'mini' })
    expect((await placements())[0]?.why).toContain('reads a secret')
  })

  test('hosts silent for less than ten minutes are waited for, longer ones run it here and say so', async () => {
    silentSince = new Date(AT.getTime() - 9 * 60_000)
    expect((await ask('p unit')).granted).toBe(false)
    silentSince = new Date(AT.getTime() - 10 * 60_000)
    const here = await ask('p unit')
    expect(here).toMatchObject({ granted: true, host: 'mini' })
    expect(here.why).toContain('no step host answered for 10 minutes')
    expect((await placements()).at(-1)?.why).toContain('no step host answered')
  })

  test('the end of the time: the marker stops holding by itself', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'slot-home-'))
    try {
      writeFileSync(join(dir, 'slot-home.off'), `off until ${UNTIL.toISOString()}\n`)
      let now = AT
      const read = slotHomeReader(dir, () => now)
      expect(await read()).toMatchObject({ until: UNTIL })
      now = UNTIL
      expect(await read()).toBeNull()
      writeFileSync(join(dir, 'slot-home.off'), 'off tomorrow\n')
      expect(await read()).toHaveProperty('unread')
      rmSync(join(dir, 'slot-home.off'))
      expect(await read()).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('the listing names the steps that stay and what ran here since', async () => {
    await ask('p lint')
    const view = value(await slotHomeView(deps()))
    expect(view.off).toEqual({ until: UNTIL.toISOString() })
    expect(view.stays.map((row) => row.step).toSorted()).toEqual(['p ios', 'p lint', 'p shots', 'p vault', 'w'])
    expect(view.ran).toEqual([{ step: 'p lint', why: expect.stringContaining('remote: false'), runs: 1 }])
  })
})
