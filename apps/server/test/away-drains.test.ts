import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { endAway, getAway, reconcileAway, setAway } from '../src/app/away.ts'
import { admissionPass } from '../src/app/capacity-admit.ts'
import { getQueueStates, setQueueState } from '../src/app/capacity-queue.ts'
import { syncProjects } from '../src/app/planning-sync.ts'
import { startWorld, value, type World } from './planning/support.ts'

/** The away record's drains through the real stores and the test clock. */
const TODAY = new Date('2026-12-09T09:00:00Z')
const DAY_MS = 86_400_000
const FROM = new Date('2026-12-10T09:00:00Z')
const UNTIL = new Date('2027-01-20T09:00:00Z')
const REASON = 'away until 2027-01-20'

let world: World
const awayDeps = () => ({ ...world.deps, spend: async () => null })

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

const project = (name: string, extra: object = {}) => ({
  state: 'text' as const,
  sha: `sha-${name}`,
  value: { apiVersion: 'factory/v2', name, ...extra },
})

beforeEach(async () => {
  await world.reset()
  world.clock.set(TODAY)
  world.source.add('software-factory', { project: project('software-factory') })
  world.source.add('app', { project: project('app') })
  world.source.add('work-repo-1', { project: project('work-repo-1', { work: true }) })
  world.source.add('weatherorb', { project: project('weatherorb', { work: true }) })
  value(await syncProjects(world.deps, { fetch: false }))
})

const away = (workRepos: 'park' | 'run' = 'park') =>
  setAway(awayDeps(), {
    from: FROM.toISOString(),
    until: UNTIL.toISOString(),
    reach: 'letter',
    workRepos,
    freeze: ['software-factory'],
    letterTz: 'Europe/Berlin',
    creditCapUsd: null,
    reason: null,
    by: 'owner',
  })
const reconcile = async () => value(await reconcileAway(world.deps))
const states = async () => value(await getQueueStates(world.deps))
const draining = async () =>
  [...(await states()).projects]
    .filter(([, state]) => state === 'drain')
    .map(([name]) => name)
    .sort()
const log = async () =>
  (value(await getAway(awayDeps(), { log: true })).log ?? []).filter((l) => l.kind === 'drain' || l.kind === 'lift')
const goActive = () => world.clock.set(new Date(FROM.getTime() + 60_000))

describe('the away drains', () => {
  test('a scheduled record drains nothing today and the right projects once it is active', async () => {
    value(await away())
    expect(await reconcile()).toEqual({ drained: [], lifted: [] })
    expect(await draining()).toEqual([])
    goActive()
    expect((await reconcile()).drained.sort()).toEqual(['software-factory', 'weatherorb', 'work-repo-1'])
    expect(await draining()).toEqual(['software-factory', 'weatherorb', 'work-repo-1'])
    expect((await states()).switches.get('work-repo-1')).toMatchObject({ setBy: 'owner', reason: REASON, until: UNTIL })
  })

  test('workRepos run drains only the frozen projects', async () => {
    value(await away('run'))
    goActive()
    await reconcile()
    expect(await draining()).toEqual(['software-factory'])
  })

  test('a drain set by hand is neither touched nor lifted', async () => {
    value(await setQueueState(world.deps, { project: 'weatherorb', state: 'drain', by: 'owner', reason: 'old plan' }))
    value(await away())
    goActive()
    expect((await reconcile()).drained.sort()).toEqual(['software-factory', 'work-repo-1'])
    expect((await states()).switches.get('weatherorb')).toMatchObject({ reason: 'old plan', until: null })
    value(await endAway(awayDeps(), { by: 'owner' }))
    expect((await reconcile()).lifted.sort()).toEqual(['software-factory', 'work-repo-1'])
    expect(await draining()).toEqual(['weatherorb'])
  })

  test('an end lifts exactly the logged names, and a second pass changes nothing', async () => {
    value(await away())
    goActive()
    await reconcile()
    expect(await reconcile()).toEqual({ drained: [], lifted: [] })
    expect(await log()).toHaveLength(1)
    world.clock.advance(DAY_MS)
    value(await endAway(awayDeps(), { by: 'orchestrator' }))
    const lifted = await reconcile()
    expect(lifted.lifted.sort()).toEqual(['software-factory', 'weatherorb', 'work-repo-1'])
    expect(await draining()).toEqual([])
    const [lift, drain] = await log()
    expect(lift).toMatchObject({ kind: 'lift', by: 'orchestrator' })
    expect([...(lift?.projects ?? [])].sort()).toEqual(lifted.lifted.sort())
    expect(drain).toMatchObject({ kind: 'drain', by: 'owner' })
    expect(await reconcile()).toEqual({ drained: [], lifted: [] })
    expect(await log()).toHaveLength(2)
  })

  test('the until date lifts what the away drained and logs it once', async () => {
    value(await away())
    goActive()
    await reconcile()
    world.clock.set(new Date(UNTIL.getTime() + 1000))
    expect(await draining()).toEqual([])
    expect((await reconcile()).lifted.sort()).toEqual(['software-factory', 'weatherorb', 'work-repo-1'])
    expect(await reconcile()).toEqual({ drained: [], lifted: [] })
    expect((await log()).map((l) => l.kind)).toEqual(['lift', 'drain'])
  })

  test('a record replaced by another actor still lifts what the earlier one drained', async () => {
    value(await away())
    goActive()
    await reconcile()
    value(
      await setAway(awayDeps(), {
        from: FROM.toISOString(),
        until: UNTIL.toISOString(),
        reach: 'letter',
        workRepos: 'run',
        freeze: ['software-factory'],
        letterTz: 'Europe/Berlin',
        creditCapUsd: null,
        reason: null,
        by: 'orchestrator',
      }),
    )
    const second = await reconcile()
    expect(second.lifted.sort()).toEqual(['weatherorb', 'work-repo-1'])
    expect(second.drained).toEqual(['software-factory'])
    expect(await draining()).toEqual(['software-factory'])
    expect((await states()).switches.get('software-factory')?.setBy).toBe('orchestrator')
  })

  test('a frozen name that is no project is skipped, so a sync never makes it drain again', async () => {
    value(
      await setAway(awayDeps(), {
        from: FROM.toISOString(),
        until: UNTIL.toISOString(),
        reach: 'letter',
        workRepos: 'run',
        freeze: ['software-factory', 'typo-name'],
        letterTz: 'Europe/Berlin',
        creditCapUsd: null,
        reason: null,
        by: 'owner',
      }),
    )
    goActive()
    expect((await reconcile()).drained).toEqual(['software-factory'])
  })

  test('a work repo that appears after the set is drained at the next pass', async () => {
    value(await away())
    goActive()
    await reconcile()
    world.source.add('work-repo-2', { project: project('work-repo-2', { work: true }) })
    value(await syncProjects(world.deps, { fetch: false }))
    expect((await reconcile()).drained).toEqual(['work-repo-2'])
  })

  test('an incident in a drained project still starts, and the queue says why the rest waits', async () => {
    value(await away())
    goActive()
    await reconcile()
    world.clock.advance(61_000)
    const feature = await world.queued({ repo: 'work-repo-1' })
    const fix = await world.queued({ repo: 'software-factory', kind: 'incident' })
    const result = value(await admissionPass(world.deps))
    expect(result.admitted.map((a) => a.issue)).toEqual([fix])
    const held = result.queue.find((e) => e.issue === feature)
    expect(held?.reason?.kind).toBe('drain')
    expect(held?.reason?.message).toContain(REASON)
  })
})
