import { describe, expect, test } from 'bun:test'
import {
  DEPLOY_MAX_MS,
  FIRST_TICK_GRACE_MS,
  healthOf,
  IDLE_DEAD_MS,
  judgeIdle,
  judgeTick,
  TICK_DEAD_MS,
  type TickInput,
} from '../../src/read/health.ts'
import { readyCount } from '../../src/read/health-idle.ts'

const NOW = new Date('2026-11-12T12:00:00Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const MIN = 60_000

const judge = (input: Partial<TickInput> & Pick<TickInput, 'startedAt' | 'tickAt'>) =>
  judgeTick({ tickMs: 10_000, now: NOW, ...input })

describe('a restart is not an outage', () => {
  test('a fresh start is ok and says starting until the first tick or five minutes', () => {
    expect(judge({ startedAt: ago(30_000), tickAt: null })).toEqual({ failure: null, notice: 'starting' })
    expect(judge({ startedAt: ago(FIRST_TICK_GRACE_MS), tickAt: null })).toEqual({ failure: null, notice: 'starting' })
  })

  test('the first tick ends starting', () => {
    expect(judge({ startedAt: ago(30_000), tickAt: ago(5_000) })).toEqual({ failure: null, notice: null })
  })

  test('a restart that never ticks within five minutes is not ok', () => {
    const verdict = judge({ startedAt: ago(FIRST_TICK_GRACE_MS + 1_000), tickAt: null, load: 3 })
    expect(verdict.notice).toBeNull()
    expect(verdict.failure).toMatch(/^no tick has succeeded yet; /)
  })

  test('on a starved host a first tick that is late is ok until twenty minutes, saying so; an idle host is not given the time', () => {
    const late = FIRST_TICK_GRACE_MS + 60_000
    expect(judge({ startedAt: ago(late), tickAt: null, load: 263.5, cores: 12 })).toEqual({
      failure: null,
      notice: 'starved: no tick has succeeded yet; the process is alive but starved (load 263.5)',
    })
    expect(judge({ startedAt: ago(TICK_DEAD_MS + 1_000), tickAt: null, load: 263.5, cores: 12 }).failure).toStartWith(
      'no tick has succeeded yet; ',
    )
    expect(judge({ startedAt: ago(late), tickAt: null, load: 40, cores: 12, tickError: 'crashed: boom' }).notice).toBe(
      'failing: no tick has succeeded yet; the tick fails: crashed: boom',
    )
    // twice the cores is the line; below it, or with the load or cores unknown, the five minutes stand
    expect(judge({ startedAt: ago(late), tickAt: null, load: 24, cores: 12 }).notice).toStartWith('starved:')
    expect(judge({ startedAt: ago(late), tickAt: null, load: 23.9, cores: 12 }).failure).not.toBeNull()
    expect(judge({ startedAt: ago(late), tickAt: null, load: 263.5 }).failure).not.toBeNull()
    expect(judge({ startedAt: ago(late), tickAt: null, cores: 12 }).failure).not.toBeNull()
  })

  test('a held deploy is ok and says deploying, over a missing tick', () => {
    expect(judge({ startedAt: ago(30 * MIN), tickAt: null, deployingSince: ago(2 * MIN) })).toEqual({
      failure: null,
      notice: 'deploying',
    })
  })

  test('a deploy that has held its lock past the cap is no excuse', () => {
    const verdict = judge({ startedAt: ago(60 * MIN), tickAt: null, deployingSince: ago(DEPLOY_MAX_MS + 1_000) })
    expect(verdict.failure).toContain('no tick has succeeded yet')
  })
})

describe('a slow tick under host load is not a stop', () => {
  test('a tick that is off is never judged', () => {
    expect(judgeTick({ tickMs: 0, now: NOW, startedAt: ago(60 * MIN), tickAt: null })).toEqual({
      failure: null,
      notice: null,
    })
  })

  test('within three intervals and a minute there is nothing to say', () => {
    expect(judge({ startedAt: ago(60 * MIN), tickAt: ago(59_000) })).toEqual({ failure: null, notice: null })
  })

  test('stalled ten minutes is ok and says starved, with the age and the load', () => {
    const verdict = judge({ startedAt: ago(60 * MIN), tickAt: ago(10 * MIN), load: 212.46 })
    expect(verdict.failure).toBeNull()
    expect(verdict.notice).toBe(
      'starved: the last successful tick was 600 s ago; the process is alive but starved (load 212.5)',
    )
  })

  test('stalled ten minutes with the tick failing says the error, not the load', () => {
    const verdict = judge({ startedAt: ago(60 * MIN), tickAt: ago(10 * MIN), load: 1, tickError: 'crashed: boom' })
    expect(verdict.failure).toBeNull()
    expect(verdict.notice).toBe('failing: the last successful tick was 600 s ago; the tick fails: crashed: boom')
  })

  test('twenty minutes is the edge, twenty-one is not ok', () => {
    expect(judge({ startedAt: ago(60 * MIN), tickAt: ago(TICK_DEAD_MS) }).failure).toBeNull()
    const starved = judge({ startedAt: ago(60 * MIN), tickAt: ago(21 * MIN), load: 40 })
    expect(starved.failure).toBe(
      'the last successful tick was 1260 s ago; the process is alive but starved (load 40.0)',
    )
    const failing = judge({ startedAt: ago(60 * MIN), tickAt: ago(21 * MIN), tickError: 'crashed: boom' })
    expect(failing.failure).toBe('the last successful tick was 1260 s ago; the tick fails: crashed: boom')
  })

  test('a limit set for a scenario replaces the twenty minutes and the first-tick grace', () => {
    expect(judge({ startedAt: ago(61_000), tickAt: null, limitMs: 60_000 }).failure).toContain('no tick')
    expect(judge({ startedAt: ago(60 * MIN), tickAt: ago(4_000), limitMs: 3_000 }).failure).toContain(
      'the last successful tick was 4 s ago',
    )
  })
})

describe('the dead-man: ready work waits and nothing starts or ships', () => {
  const idle = (ready: number, lastMoveAt: Date | null) => ({ ready, lastMoveAt: lastMoveAt?.toISOString() ?? null })
  const verdict = (input: Partial<Parameters<typeof judgeIdle>[0]>) => judgeIdle({ tickMs: 10_000, now: NOW, ...input })

  test('3 ready and no start, ship or wake for 3 h is a failure naming both numbers', () => {
    expect(verdict({ idle: idle(3, null) })).toBe(
      'no lead has started and nothing has shipped for 3 h while 3 Issues are ready',
    )
    expect(verdict({ idle: idle(1, ago(IDLE_DEAD_MS + 1_000)) })).toBe(
      'no lead has started and nothing has shipped for 3 h while 1 Issue is ready',
    )
  })

  test('nothing ready is no failure, however long it has been quiet', () => {
    expect(verdict({ idle: idle(0, null) })).toBeNull()
  })

  test('a start, a ship or a wake 2 h ago is no failure', () => {
    expect(verdict({ idle: idle(3, ago(120 * MIN)) })).toBeNull()
    expect(verdict({ idle: { ready: null, lastMoveAt: ago(120 * MIN).toISOString() } })).toBeNull()
  })

  test('a running deploy is no failure; one past its cap is', () => {
    expect(verdict({ idle: idle(3, null), deployingSince: ago(2 * MIN) })).toBeNull()
    expect(verdict({ idle: idle(3, null), deployingSince: ago(DEPLOY_MAX_MS + 1_000) })).not.toBeNull()
  })

  test('unknown facts and a tick that is off are never judged', () => {
    expect(verdict({ idle: null })).toBeNull()
    expect(verdict({})).toBeNull()
    expect(verdict({ tickMs: 0, idle: idle(3, null) })).toBeNull()
  })

  test("ready is the Pulse's: held and self-ending reasons do not count", () => {
    const reason = (kind: string) => ({ kind, message: kind, opensAt: null })
    const queue = new Map<string, never>([
      ['a', reason('window') as never],
      ['b', reason('doctor') as never],
      ['c', reason('boot') as never],
      ['d', reason('drain') as never],
      ['e', reason('date') as never],
      ['f', reason('chain') as never],
      ['g', reason('aim') as never],
    ])
    expect(readyCount(['a', 'b', 'c', 'd', 'e', 'f'], queue)).toBe(0)
    // a limit that waits on capacity and an Issue with no reason are ready
    expect(readyCount(['g', 'h'], queue)).toBe(2)
    // named by the primary hold: a free agent is not all that is missing when a chain holds it too
    const held = new Map([['i', { kind: 'aim' as const, message: '', opensAt: null, kinds: ['aim', 'chain'] }]])
    expect(readyCount(['i'], held)).toBe(0)
  })

  test('the failure makes /health unhealthy; a starved host with a start in the last 3 h stays ok', () => {
    const base = { version: 'v', databaseFailure: null, tickAt: null, queueMovedAt: null }
    const bad = healthOf({ ...base, idleFailure: verdict({ idle: idle(2, null) }) })
    expect(bad.status).toBe('unhealthy')
    expect(bad.heartbeat.ok).toBe(false)
    expect(bad.reason).toContain('2 Issues are ready')
    const starved = healthOf({
      ...base,
      notice: 'starved: the last successful tick was 600 s ago; the process is alive but starved (load 40.0)',
      idleFailure: verdict({ idle: idle(5, ago(60 * MIN)) }),
    })
    expect(starved.status).toBe('ok')
    expect(starved.reason).toStartWith('starved:')
    expect(bad.reason).not.toContain('starved')
  })
})
