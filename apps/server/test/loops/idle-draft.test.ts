import { describe, expect, test } from 'bun:test'
import { countLiveWork, type Idle, type LiveWorkDeps } from '../../src/app/loops/steward.ts'
import { decideIdle, DEFAULT_STEWARD_RULES } from '../../src/domains/planning/stall.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const NOW = new Date('2026-12-02T21:00:00Z')

/** A lead whose last turn ended `minutes` ago, with the background work its turn listed. */
const quiet = (minutes: number, over: Partial<Idle['idle']> = {}): Idle => {
  const since = new Date(NOW.getTime() - minutes * 60_000)
  return {
    work: { repo: 'app', worktree: null, branch: 'factory/4363-1' },
    idle: {
      idleSince: since,
      quietSince: since,
      verdictAt: null,
      attempt: 1,
      pendingRevision: null,
      wakes: 0,
      unheard: 0,
      lastEvent: 'wait ended',
      background: true,
      inMergeLine: false,
      ...over,
    },
    facts: { issue: 'issue_4363', attempt: 1 } as unknown as Idle['facts'],
  }
}

const judged = async (idle: Idle, holdsDraft?: LiveWorkDeps['holdsDraft']) => {
  await countLiveWork(
    {
      clock: { now: () => NOW },
      rules: DEFAULT_STEWARD_RULES,
      slots: async () => ok([]),
      ciLive: { running: async () => ok(false) },
      mergeLine: { waiting: async () => ok(false) },
      ...(holdsDraft ? { holdsDraft } : {}),
    },
    idle,
  )
  return decideIdle(idle.idle, NOW, DEFAULT_STEWARD_RULES).kind
}

describe('a lead whose input holds text it was sent and never submitted is idle', () => {
  test('over 10 minutes: named idle and woken, whatever background work its last turn listed', async () => {
    const asked: string[] = []
    const kind = await judged(quiet(12), async (lead) => {
      asked.push(lead)
      return ok(true)
    })
    expect(kind).toBe('wake')
    expect(asked).toEqual(['lead-4363-1'])
  })

  test('the same lead with an empty box keeps the background threshold: it waits', async () => {
    expect(await judged(quiet(12), async () => ok(false))).toBe('wait')
  })

  test('a draft in the merge line is not a wait either', async () => {
    expect(await judged(quiet(12, { inMergeLine: true }), async () => ok(true))).toBe('wake')
  })

  test('under 10 minutes the screen is not even read, and the lead is left to its turn', async () => {
    let read = 0
    const kind = await judged(quiet(5), async () => {
      read++
      return ok(true)
    })
    expect(kind).toBe('wait')
    expect(read).toBe(0)
  })

  test('a screen that cannot be read changes nothing', async () => {
    expect(await judged(quiet(12), async () => err(portError('timeout', 'hc is down')))).toBe('wait')
  })
})
