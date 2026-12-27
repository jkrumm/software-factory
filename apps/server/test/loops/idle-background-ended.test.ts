import { describe, expect, test } from 'bun:test'
import { countLiveWork, type Idle, type LiveWorkDeps } from '../../src/app/loops/steward.ts'
import { decideIdle, DEFAULT_STEWARD_RULES, IDLE_NOTE } from '../../src/domains/planning/stall.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const NOW = new Date('2026-12-06T16:00:00Z')

/** A lead whose last turn ended `minutes` ago with a background shell listed. */
const quiet = (minutes: number): Idle => {
  const since = new Date(NOW.getTime() - minutes * 60_000)
  return {
    work: { repo: 'app', worktree: null, branch: 'factory/5158-1' },
    idle: {
      idleSince: since,
      quietSince: since,
      verdictAt: null,
      attempt: 1,
      pendingRevision: null,
      wakes: 0,
      unheard: 0,
      lastEvent: 'lead_started',
      background: true,
      inMergeLine: false,
    },
    facts: { issue: 'issue_5158', attempt: 1 } as unknown as Idle['facts'],
  }
}

const judged = async (idle: Idle, backgroundEnded?: LiveWorkDeps['backgroundEnded'], ci = false) => {
  await countLiveWork(
    {
      clock: { now: () => NOW },
      rules: DEFAULT_STEWARD_RULES,
      slots: async () => ok([]),
      ciLive: { running: async () => ok(ci) },
      mergeLine: { waiting: async () => ok(false) },
      ...(backgroundEnded ? { backgroundEnded } : {}),
    },
    idle,
  )
  return decideIdle(idle.idle, NOW, DEFAULT_STEWARD_RULES)
}

describe('background work that ended without waking the lead (Issue 5258)', () => {
  test('over 10 minutes: the lead is woken at the usual threshold and told its shell is gone', async () => {
    const asked: string[] = []
    const action = await judged(quiet(12), async (lead) => {
      asked.push(lead)
      return ok(true)
    })
    expect(asked).toEqual(['lead-5158-1'])
    expect(action.kind).toBe('wake')
    if (action.kind !== 'wake') return
    expect(action.detail).toStartWith(IDLE_NOTE)
    expect(action.detail).toContain('no process runs below your session')
  })

  test('a shell that still runs keeps the background threshold', async () => {
    expect((await judged(quiet(12), async () => ok(false))).kind).toBe('wait')
  })

  test('a table that cannot be read changes nothing', async () => {
    expect((await judged(quiet(12), async () => err(portError('timeout', 'ps is down')))).kind).toBe('wait')
  })

  test('under 10 minutes nothing is read', async () => {
    let read = 0
    const action = await judged(quiet(5), async () => {
      read++
      return ok(true)
    })
    expect(action.kind).toBe('wait')
    expect(read).toBe(0)
  })

  test('a CI run of its branch is still a wait, and the lead is not told its shell is gone', async () => {
    const idle = quiet(12)
    expect((await judged(idle, async () => ok(true), true)).kind).toBe('wait')
    expect(idle.idle.backgroundLost).toBeUndefined()
    expect(idle.idle.background).toBe(true)
  })
})
