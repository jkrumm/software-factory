import { describe, expect, test } from 'bun:test'
import { batchJudge, type JudgeForge, type Ruling } from '../../src/adapters/quality/batch-judge.ts'
import { MakeAndProbes } from '../../src/adapters/quality/proof.ts'
import type { FullRun, LandedChange } from '../../src/domains/quality/batch.ts'
import type { CiState } from '../../src/domains/quality/evidence.ts'
import type { Ci, ProofInput } from '../../src/domains/quality/ports.ts'
import { outcomeOf, storedChecks } from '../../src/domains/quality/watch.ts'
import { ok } from '../../src/kernel/result.ts'

const LANDED = Date.parse('2027-01-02T08:00:00Z')
const MINUTE = 60_000
const AFTER = 60 * MINUTE
const shaOf = (n: number) => String(n).padStart(40, '0')
const ALL = Array.from({ length: 10 }, (_, i) => i + 1)

const MISSING: CiState = { status: 'missing', url: null, reason: null }

/** Ten landings, one a minute, with no CI run of their own; a full run, where there is one, is of the tenth. */
function world(
  input: {
    run?: Partial<FullRun>
    ruling?: Awaited<ReturnType<Ruling>>
    own?: Record<number, CiState>
    planOnly?: number
    unread?: boolean
    /** commits whose own CI cannot be read */
    unreadOwn?: number[]
    /** what else ran on a commit, without the full runs' jobs */
    rest?: CiState
    /** a second, newer full run */
    later?: Partial<FullRun>
    rulings?: Record<string, Awaited<ReturnType<Ruling>>>
  } = {},
) {
  const changes: LandedChange[] = ALL.toReversed().map((n) => ({
    before: shaOf(n - 1),
    after: shaOf(n),
    at: new Date(LANDED + n * MINUTE),
  }))
  const runs: FullRun[] = [input.later, input.run].flatMap((run, i) =>
    run ? [{ id: 2 - i, attempt: 1, sha: shaOf(10), done: true, conclusion: 'success', endedAt: null, ...run }] : [],
  )
  const compared: string[] = []
  const forge: JudgeForge = {
    look: async () =>
      input.unread
        ? { ok: false, error: { kind: 'refused', detail: 'rate limit', retryable: true } }
        : ok({ slug: 'o/app', branch: 'master', runs, changes }),
    inert: async (_, change) => ok(change.after === shaOf(input.planOnly ?? 0)),
    holds: async (_, later, sha) => {
      compared.push(sha)
      return ok(Number(sha) <= Number(later))
    },
  }
  const ci = {
    ofCommit: async ({ sha, ownOnly }: { sha: string; ownOnly?: boolean }) => {
      // without a full run's jobs, the commit one tested has nothing unless `rest` says so
      const tested = [input.run, input.later].some((run) => run && (run.sha ?? shaOf(10)) === sha)
      const whole = input.own?.[Number(sha)]
      if (ownOnly && input.unreadOwn?.includes(Number(sha)))
        return { ok: false, error: { kind: 'refused', detail: 'rate limit', retryable: true } }
      return ok((ownOnly ? (input.rest ?? (tested ? undefined : whole)) : whole) ?? MISSING)
    },
    coveredBy: async () => ok(null),
    clearedBy: async () => ok(null),
    ofParent: async () => ok(MISSING),
  } as unknown as Ci
  const proof = new MakeAndProbes({
    ci,
    batches: batchJudge({ forge, ruling: async (_, sha) => input.rulings?.[sha] ?? input.ruling ?? null }),
    wait: async () => {},
  })

  /** the Watch's `ci` check of change `n`, `minutes` after it landed */
  async function watch(n: number, options: { minutes?: number; batch?: boolean; base?: string; with?: number[] } = {}) {
    const at = LANDED + n * MINUTE
    const proofInput: ProofInput = {
      repo: '/roots/app',
      makeVerify: false,
      probes: [],
      ...(options.base ? { base: options.base } : {}),
      ci: {
        landedAt: shaOf(n),
        mergedSha: shaOf(n),
        mergedAt: new Date(at).toISOString(),
        now: new Date(at + (options.minutes ?? 20) * MINUTE).toISOString(),
        ...(options.batch === false
          ? {}
          : {
              batch: {
                afterMs: AFTER,
                workflow: 'full.yml',
                paths: [],
                commits: [n, ...(options.with ?? [])].map(shaOf),
              },
            }),
      },
    }
    const ran = await proof.run(proofInput, new AbortController().signal)
    if (!ran.ok) throw new Error(ran.error.detail)
    const check = ran.value.find((c) => c.name === 'ci')
    if (!check) throw new Error('no ci check')
    return { check, outcome: outcomeOf(ran.value) }
  }
  const all = (minutes?: number) => Promise.all(ALL.map((n) => watch(n, minutes ? { minutes } : {})))
  return { watch, all, compared }
}

const outcomes = (watched: { outcome: string }[]) => watched.map((w) => w.outcome)
const times = (outcome: string) => ALL.map(() => outcome)

describe('ten landings, one batch run', () => {
  test('before it ends, every change waits for its batch', async () => {
    const w = world({ run: { done: false, conclusion: null } })
    const watched = await w.all()
    expect(outcomes(watched)).toEqual(times('blocked'))
    expect(watched[0]?.check.detail).toBe('0000000 waits for its batch: no full run that holds it has ended')
  })

  test('green passes all ten', async () => {
    const w = world({ run: {} })
    expect(outcomes(await w.all())).toEqual(times('green'))
    expect(w.compared).toEqual([])
  })

  test('red passes none while it has no verdict', async () => {
    const w = world({ run: { conclusion: 'failure' } })
    expect(outcomes(await w.all())).toEqual(times('blocked'))
  })

  test('the verdict sends back the one change it names and passes the other nine', async () => {
    const ruling = { verdict: 'red' as const, words: 'change 7 turned a test red.', culprits: [shaOf(7)] }
    const w = world({ run: { conclusion: 'failure' }, ruling })
    const watched = await w.all()
    expect(outcomes(watched)).toEqual(ALL.map((n) => (n === 7 ? 'red' : 'green')))
    expect(watched[6]?.check).toEqual({ name: 'ci', ok: false, detail: ruling.words })
    expect(watched[9]?.check.inherited).toBe(true)
  })

  test('a red that was chance passes all ten', async () => {
    const ruling = { verdict: 'flaky' as const, words: 'flaky', culprits: [] }
    expect(outcomes(await world({ run: { conclusion: 'failure' }, ruling }).all())).toEqual(times('green'))
  })
})

describe('the wait', () => {
  test('ends red after the longest batch wait plus one run', async () => {
    const w = world()
    expect((await w.watch(1, { minutes: 120 })).outcome).toBe('blocked')
    const late = await w.watch(1, { minutes: 121 })
    expect(late.outcome).toBe('red')
    expect(late.check.detail).toContain('no full run judged 0000000 within 120 min of its landing')
  })

  test('a red run gets longer for its verdict', async () => {
    const w = world({ run: { conclusion: 'failure' } })
    expect((await w.watch(1, { minutes: 200 })).outcome).toBe('blocked')
    expect((await w.watch(1, { minutes: 300 })).outcome).toBe('red')
  })

  test('full runs that cannot be read pass nothing', async () => {
    const watched = await world({ unread: true }).watch(1)
    expect(watched.outcome).toBe('blocked')
    expect(watched.check.detail).toContain('the full runs were not read: rate limit')
  })

  test('a change of plan files alone waits for no run', async () => {
    expect((await world({ planOnly: 3 }).watch(3)).outcome).toBe('green')
  })

  test('a run asked for before the change landed is not asked about', async () => {
    const w = world({ run: { sha: shaOf(99), at: new Date(LANDED) } })
    expect((await w.watch(5)).outcome).toBe('blocked')
    expect(w.compared).toEqual([])
  })
})

describe('a commit with its own CI', () => {
  const green: CiState = { status: 'green', url: null, reason: null }
  const red: CiState = { status: 'red', url: null, reason: null, failed: ['unit'] }

  test('is judged by it, unless a full run tested exactly this commit', async () => {
    const w = world({ run: { conclusion: 'failure' }, own: { 4: green, 10: red } })
    expect((await w.watch(4)).outcome).toBe('green')
    // the tip carries the full run's red jobs, which are not all its own
    expect((await w.watch(10)).outcome).toBe('blocked')
  })
})

describe('what else ran on the commit a full run tested', () => {
  const red: CiState = { status: 'red', url: null, reason: null, failed: ['deploy'] }

  test('still counts when red, beside a green run or one that still goes', async () => {
    for (const run of [{}, { done: false, conclusion: null }]) {
      const w = world({ run, own: { 10: red }, rest: red })
      const watched = await w.watch(10)
      expect(watched.outcome).toBe('red')
      expect(watched.check.detail).toStartWith('a check failed')
    }
  })

  test('is not red for the jobs of the run alone', async () => {
    const w = world({ run: {}, own: { 10: red } })
    expect((await w.watch(10)).outcome).toBe('green')
  })
})

describe('a ship with several landings', () => {
  const ruling = { verdict: 'red' as const, words: 'change 3 turned a test red.', culprits: [shaOf(3)] }

  test('is red when a red names an older one of them', async () => {
    const w = world({ run: { conclusion: 'failure' }, ruling })
    expect((await w.watch(7, { with: [3] })).outcome).toBe('red')
    expect((await w.watch(7)).outcome).toBe('green')
  })

  test('a run of the newest’s own does not prove an older one without', async () => {
    const green: CiState = { status: 'green', url: null, reason: null }
    const named = world({ run: { sha: shaOf(5), conclusion: 'failure' }, ruling, own: { 7: green } })
    expect((await named.watch(7, { with: [3] })).outcome).toBe('red')
    const waiting = world({ own: { 7: green } })
    expect((await waiting.watch(7, { with: [3] })).outcome).toBe('blocked')
    expect((await world({ own: { 7: green }, unread: true }).watch(7, { with: [3] })).outcome).toBe('blocked')
    const red: CiState = { status: 'red', url: null, reason: null, failed: ['unit'] }
    expect((await world({ own: { 7: red }, rest: red, unread: true }).watch(7, { with: [3] })).outcome).toBe('red')
    // red by a full run's jobs alone: nothing blames it before the runs are read
    for (const rest of [green, MISSING]) {
      const tested = world({ own: { 7: red }, rest, unread: true })
      expect((await tested.watch(7)).outcome).toBe('blocked')
      expect((await tested.watch(7, { with: [3] })).outcome).toBe('blocked')
    }
    expect((await world({ own: { 7: green }, unread: true }).watch(7)).outcome).toBe('green')
    expect((await world({ own: { 7: green }, rest: green }).watch(7, { with: [3] })).outcome).toBe('green')
  })

  test('an older one whose own CI is not green is judged by the run, as is one a run tested', async () => {
    const green: CiState = { status: 'green', url: null, reason: null }
    const red: CiState = { status: 'red', url: null, reason: null, failed: ['unit'] }
    for (const older of [red, { status: 'running', url: null, reason: null } as CiState]) {
      const w = world({ run: { conclusion: 'failure' }, ruling, own: { 3: older, 7: green } })
      expect((await w.watch(7, { with: [3] })).outcome).toBe('red')
    }
    const tested = world({ run: { sha: shaOf(3), conclusion: 'failure' }, ruling, own: { 7: green }, rest: green })
    expect((await tested.watch(7, { with: [3] })).outcome).toBe('red')
  })

  test('no green run passes one whose own CI was not read', async () => {
    const green: CiState = { status: 'green', url: null, reason: null }
    for (const unreadOwn of [[7], [3]]) {
      const watched = await world({ run: {}, own: { 7: green }, unreadOwn }).watch(7, { with: [3] })
      expect(watched.check).toMatchObject({ unread: true, detail: 'CI was not read: rate limit' })
    }
    const red: CiState = { status: 'red', url: null, reason: null, failed: ['unit'] }
    const ownRed = world({ run: {}, own: { 7: red }, rest: red, unreadOwn: [3] })
    const kept = await ownRed.watch(7, { with: [3] })
    expect(kept.outcome).toBe('red')
    expect(kept.check.detail).toStartWith('a check failed')
    const named = world({ run: { conclusion: 'failure' }, ruling, unreadOwn: [3] })
    expect((await named.watch(3)).outcome).toBe('red')
    expect((await world({ unreadOwn: [7] }).watch(7)).outcome).toBe('blocked')
  })

  test('is proven by a later green run that holds its newest', async () => {
    const w = world({ run: { sha: shaOf(5), conclusion: 'failure' }, later: {}, ruling })
    expect((await w.watch(7, { with: [3] })).outcome).toBe('green')
  })

  test('waits while one of them does', async () => {
    const w = world({ run: { sha: shaOf(5), conclusion: 'failure' }, planOnly: 7 })
    expect((await w.watch(7, { with: [3] })).outcome).toBe('blocked')
  })
})

describe('a red run that never got a verdict', () => {
  test('is stood in for by a later run that holds the commit', async () => {
    expect((await world({ run: { sha: shaOf(5), conclusion: 'failure' }, later: {} }).watch(3)).outcome).toBe('green')
  })

  test('is waited for while its verdict is open', async () => {
    const rulings = { [shaOf(5)]: { verdict: null, words: '', culprits: [] } }
    const w = world({ run: { sha: shaOf(5), conclusion: 'failure' }, later: {}, rulings })
    expect((await w.watch(3)).outcome).toBe('blocked')
  })
})

describe('what a red run stores', () => {
  test('leaves out a check that still waits', () => {
    const waiting = { name: 'ci', ok: false, blocked: true, waits: true, detail: 'waits' }
    const red = { name: 'make verify', ok: false, detail: 'exit 1' }
    expect(storedChecks([waiting, red])).toEqual([red])
    expect(storedChecks([waiting])).toEqual([waiting])
  })
})

describe('without a batch', () => {
  test('a project with no rule passes a commit with no run after ten minutes, as before', async () => {
    const watched = await world().watch(1, { batch: false })
    expect(watched.outcome).toBe('green')
    expect(watched.check).toMatchObject({ ok: true, unreadCode: 'no_run' })
  })

  test('a ship on another base is judged as before', async () => {
    const watched = await world().watch(1, { base: 'release' })
    expect(watched.check.unreadCode).toBe('no_run')
  })
})
