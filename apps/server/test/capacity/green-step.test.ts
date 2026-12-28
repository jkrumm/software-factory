import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { greenStep, recordStepAnswer, recordStepCost } from '../../src/app/capacity-slots.ts'
import { startWorld, value, type World } from '../planning/support.ts'

/** Issue 9923: a call already green on the same tree is answered by that run. */

const AT = new Date('2026-12-03T12:00:00Z')
const TREE = 'a'.repeat(40)
const KEY = 'b'.repeat(64)
const HOUR = 3_600_000

const PROJECT = {
  apiVersion: 'factory/v2',
  name: 'p',
  steps: {
    keys: { make: 'keys', needs: ['secrets'] },
    history: { make: 'history', needs: ['git'] },
    built: { make: 'built', carry: ['dist'] },
    build: { make: 'build', returns: ['out'] },
  },
}

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(() => world.stop())
beforeEach(async () => {
  await world.reset()
  world.clock.set(AT)
  await world.db.sql`
    INSERT INTO factory.planning_projects (name, repo, source, project)
    VALUES ('p', '/src/p', 'file', ${JSON.stringify(PROJECT)}::text::jsonb)`
})

const ran = (name: string, exitCode: number, cwd = '/src/p') =>
  recordStepCost(world.deps, {
    name,
    cwd,
    peakRssMib: 1,
    cpuSeconds: 1,
    durationMs: 1,
    waitMs: 0,
    exitCode,
    tree: TREE,
    commandKey: KEY,
  })

const asked = async (name: string, cwd = '/src/p') =>
  value(await greenStep(world.deps, { name, cwd, tree: TREE, commandKey: KEY })).green

describe('a step already green on the same tree', () => {
  test('the newest run answers when green, and each answer is kept', async () => {
    expect(await asked('p unit')).toBeNull()
    await ran('p unit', 0)
    const green = await asked('p unit')
    expect(green?.at).toBe(AT.toISOString())
    expect(value(await recordStepAnswer(world.deps, green?.run ?? 0))).toBe(true)
    const [row] = await world.db.sql`SELECT name, step_cost_id::int AS run FROM factory.step_answers`
    expect(row).toEqual({ name: 'p unit', run: green?.run })
    world.clock.set(new Date(AT.getTime() + HOUR))
    await ran('p unit', 1)
    expect(await asked('p unit')).toBeNull()
  })

  test('a red answers with its failed tests, unless its code or its host says it judged nothing', async () => {
    const red = async (name: string, exitCode: number, host?: 'vps', redTrusted?: boolean, failing = 'x') => {
      await recordStepCost(world.deps, {
        name,
        cwd: '/src/p',
        peakRssMib: 1,
        cpuSeconds: 1,
        durationMs: 1,
        waitMs: 0,
        exitCode,
        tree: TREE,
        commandKey: KEY,
        host,
        redTrusted,
        tests: failing ? [{ suite: 'a', name: failing, status: 'fail', durationMs: 1 }] : [],
      })
      return value(await greenStep(world.deps, { name, cwd: '/src/p', tree: TREE, commandKey: KEY })).red
    }
    expect(await red('p a', 1)).toMatchObject({ exitCode: 1, failures: 1, failed: [{ suite: 'a', name: 'x' }] })
    expect(await red('p trusted', 2, 'vps', true)).toMatchObject({ exitCode: 2, host: 'vps' })
    expect(await red('p unconfirmed', 1, 'vps')).toBeNull()
    expect(await red('p silent', 1, undefined, undefined, '')).toBeNull()
    for (const code of [75, 124, 137]) expect(await red(`p ${code}`, code)).toBeNull()
  })

  test('a later run on another tree, or one with no command recorded, ends the answering', async () => {
    for (const [name, later] of [
      ['p unit', { tree: 'c'.repeat(40), commandKey: KEY }],
      ['p other', {}],
    ] as const) {
      world.clock.set(AT)
      await ran(name, 0)
      world.clock.set(new Date(AT.getTime() + HOUR))
      await recordStepCost(world.deps, {
        name,
        cwd: '/src/p',
        peakRssMib: 1,
        cpuSeconds: 1,
        durationMs: 1,
        waitMs: 0,
        exitCode: 0,
        ...later,
      })
      expect(await asked(name)).toBeNull()
    }
  })

  test('another directory and a run older than a day do not answer', async () => {
    await ran('p unit', 0)
    expect(await asked('p unit', '/src/p/.claude/worktrees/factory-1-1')).toBeNull()
    world.clock.set(new Date(AT.getTime() + 25 * HOUR))
    expect(await asked('p unit')).toBeNull()
  })

  test('a step with secrets, git history, carried paths or an Apple name always runs; returned files are named', async () => {
    for (const name of ['p keys', 'p history', 'p built', 'p apple', 'p build']) await ran(name, 0)
    expect(await asked('p keys')).toBeNull()
    expect(await asked('p history')).toBeNull()
    expect(await asked('p built')).toBeNull()
    expect(await asked('p apple')).toBeNull()
    expect((await asked('p build'))?.returns).toEqual(['out'])
  })
})
