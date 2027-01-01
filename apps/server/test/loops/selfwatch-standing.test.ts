import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { LoopFinding } from '../../src/domains/intake/model.ts'
import type { SignalRequest } from '@software-factory/contract'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { selfwatchLoop, type SelfwatchDeps } from '../../src/app/loops/selfwatch.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { composeUow } from '../../src/compose-store.ts'
import { doorSourceLines, unroutedLines } from '../../src/domains/intake/health.ts'
import type { LineFact, LoopFact } from '../../src/domains/improve/selfwatch-model.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { MainCheckoutLines } from '../../src/app/loops/checkout-lines.ts'
import { noteMainCheckouts } from '../../src/app/loops/steward.ts'
import { PassStopped, withPassStop } from '../../src/kernel/pass-stop.ts'
import { alreadyOwned, doorLineId } from '../../src/read/lines.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

const PROJECT = (name: string, extra: object = {}) => ({
  state: 'text' as const,
  sha: `sha-${name}`,
  value: { apiVersion: 'factory/v2', name, ...extra },
})

beforeEach(async () => {
  await world.reset()
  world.source.add('software-factory', { project: PROJECT('software-factory') })
  world.source.add('gated', { project: PROJECT('gated', { doctor: 'make doctor' }) })
  world.source.add('secret', { project: PROJECT('secret', { doctor: 'make doctor', work: true }) })
  value(await syncProjects(world.deps, { fetch: false }))
  // the health_line finder is established (an Issue of it closed done long ago): a new finder files one Issue at a time
  const long = new Date('2020-01-01T00:00:00Z')
  await world.db
    .sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES ('issue_900001', 'software-factory', 'closed', 'done', 2)`
  await world.db
    .sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
    VALUES ('ev_est_f', 'issue_900001', 'k_est_f', 'filed', '{}'::jsonb, 'factory', ${long}, 'applied', 1, 'settling'),
      ('ev_est_c', 'issue_900001', 'k_est_c', 'closed', '{}'::jsonb, 'factory', ${long}, 'applied', 2, 'closed')`
  await world.db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, verdict, cleared_at)
    VALUES ('issue_900001', 'selfwatch', 'software-factory', 'health_line', 'health_line:established', 'moved', ${long})`
})

interface Filed {
  body: SignalRequest
  finding: LoopFinding
  issue: string
}

/** A self-watch loop over the world: what it reads of lines and doctors is the test's, what it files opens a queued Issue. */
function watch() {
  const filed: Filed[] = []
  const state = {
    lines: [] as LineFact[],
    loops: [] as LoopFact[],
    clean: [] as string[],
    red: new Set<string>(),
    mute: new Set<string>(),
    asked: new Set<string>(),
    budgetsUnread: false,
  }
  const deps = (): SelfwatchDeps => ({
    uow: composeUow(world.db.sql),
    clock: world.clock,
    repo: 'software-factory',
    graceMs: 600_000,
    processCap: 100_000,
    memoryCeilings: { swapoutMbPer300s: 2048, swapUsedPct: 75 },
    serverPid: 1,
    hostProject: 'software-factory',
    heartbeat: async () => ({ ok: true, reason: null, tickAt: null, queueMovedAt: null }),
    health: async () => ({ lines: state.lines, loops: state.loops, cleanCheckouts: state.clean }),
    doctor: {
      async read({ project }) {
        state.asked.add(project)
        if (state.mute.has(project)) return null
        const ok = !state.red.has(project)
        return { ok, lines: ok ? [] : ['MISSING lab seed', 'fix: rsync it'], at: world.clock.now() }
      },
    },
    budgets: async () => {
      if (state.budgetsUnread) throw new Error('statement timeout')
      return []
    },
    async file(body, finding) {
      const issue = await world.queued({ repo: body.repo ?? 'software-factory', title: body.title })
      filed.push({ body, finding, issue })
      return ok({
        outcome: 'filed' as const,
        issue,
        signal: `sig_${filed.length}`,
        detail: 'new' as const,
        reason: null,
      })
    },
  })
  let loop = selfwatchLoop({ intervalMs: 0, said: () => {} }, deps())
  return {
    state,
    filed,
    of: (kind: string) => filed.filter((f) => f.finding.class === kind),
    async pass() {
      const result = await loop.run()
      if (!result.ok) throw new Error(JSON.stringify(result.error))
    },
    /** a new process: what it has seen is gone, the rows stay */
    restart() {
      loop = selfwatchLoop({ intervalMs: 0, said: () => {} }, deps())
    },
    async passAfter(minutes: number) {
      world.clock.advance(minutes * 60_000)
      await this.pass()
    },
  }
}

const openRows = async () => {
  const rows: { key: string }[] = await world.db
    .sql`SELECT key FROM factory.loop_findings WHERE loop = 'selfwatch' AND cleared_at IS NULL ORDER BY key`
  return rows.map((row) => row.key)
}

const line = (id: string, kind: string, extra: Partial<LineFact> = {}): LineFact => ({
  id,
  kind,
  text: `the words of ${id}`,
  since: null,
  repo: null,
  ...extra,
})

describe('a closed finding with no figure', () => {
  const verdictOfKey = async (key: string) => {
    const rows: { verdict: string | null }[] = await world.db
      .sql`SELECT verdict FROM factory.loop_findings WHERE key = ${key}`
    return rows.map((row) => row.verdict)
  }
  const close = async (issue: string) => {
    const at = new Date(world.clock.now().getTime() - 5 * 86_400_000)
    await world.db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done' WHERE id = ${issue}`
    await world.db
      .sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_${issue}`}, ${issue}, ${`k_${issue}`}, 'closed', '{}'::jsonb, 'factory', ${at}, 'applied', 99, 'closed')`
  }

  test('a condition still seen and not filed again is flat, one that is gone is moved, one not read waits', async () => {
    const w = watch()
    w.state.lines = [line('loop:triage', 'loop'), line('loop:steward', 'loop')]
    await w.pass()
    await w.passAfter(31)
    for (const filed of w.filed) await close(filed.issue)
    await world.db
      .sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_900002', 'gated', 'queued', 1)`
    await world.db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key)
      VALUES ('issue_900002', 'selfwatch', 'gated', 'budget_breach', 'budget_breach:gated:peak')`
    await close('issue_900002')
    await world.db
      .sql`INSERT INTO factory.issues (id, repo, state, version) VALUES ('issue_900003', 'gated', 'queued', 1)`
    await world.db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, figure)
      VALUES ('issue_900003', 'selfwatch', 'gated', 'budget_breach', 'budget_breach:gated:fast', 120000)`
    await close('issue_900003')
    w.state.lines = [line('loop:triage', 'loop')]
    w.state.budgetsUnread = true
    await w.passAfter(5)
    expect(w.filed).toHaveLength(2)
    expect(await verdictOfKey('health_line:loop:triage')).toEqual(['flat'])
    expect(await verdictOfKey('health_line:loop:steward')).toEqual(['moved'])
    expect(await verdictOfKey('budget_breach:gated:peak')).toEqual([null])
    expect(await verdictOfKey('budget_breach:gated:fast')).toEqual([null])
    // the budgets read again: the breach is gone, and its figure is read as 0
    w.state.budgetsUnread = false
    await w.passAfter(5)
    expect(await verdictOfKey('budget_breach:gated:fast')).toEqual(['moved'])
    expect(await verdictOfKey('budget_breach:gated:peak')).toEqual(['moved'])
  })
})

describe('health_line', () => {
  test('a loop line that stands 30 minutes files one signal, a second pass none, the line gone clears it', async () => {
    const w = watch()
    w.state.lines = [line('loop:triage', 'loop')]
    await w.pass()
    await w.passAfter(29)
    expect(w.filed).toEqual([])
    // its words move (an error's text, the failing pass's start): the line is the same
    w.state.lines = [line('loop:triage', 'loop', { text: 'another error', since: world.clock.now().toISOString() })]
    await w.passAfter(1)
    expect(w.of('health_line')).toHaveLength(1)
    expect(w.filed[0]?.finding).toMatchObject({ class: 'health_line', subject: 'loop:triage' })
    expect(w.filed[0]?.body).toMatchObject({ kind: 'request', repo: 'software-factory' })
    w.state.lines = [line('loop:triage', 'loop', { text: 'a third error' })]
    await w.passAfter(5)
    expect(w.filed).toHaveLength(1)
    w.state.lines = []
    await w.passAfter(5)
    expect(await openRows()).toEqual([])
    // back again, it has to stand again
    w.state.lines = [line('loop:triage', 'loop')]
    await w.passAfter(5)
    expect(w.filed).toHaveLength(1)
  })

  test('a pass that ran long and has just failed has not stood: a loop line counts from its first sight', async () => {
    const w = watch()
    const since = new Date(world.clock.now().getTime() - 90 * 60_000).toISOString()
    w.state.lines = [line('loop:watch', 'loop', { since })]
    await w.pass()
    expect(w.filed).toEqual([])
  })

  test('a cause that is gone and back within a day is filed again as a new one: no repeat window drops it', async () => {
    const w = watch()
    for (let episode = 0; episode < 2; episode++) {
      w.state.lines = [line('loop:triage', 'loop')]
      await w.passAfter(1)
      await w.passAfter(30)
      w.state.lines = []
      await w.passAfter(1)
    }
    expect(w.filed.map((f) => f.finding.repeatWindowMs)).toEqual([0, 0])
  })

  test("a line's own start counts, it files on the line's repo, and account and work-repo lines file nothing", async () => {
    const w = watch()
    const since = new Date(world.clock.now().getTime() - 31 * 60_000).toISOString()
    w.state.lines = [
      line('account:me', 'account', { since }),
      line('main-checkout:secret', 'main-checkout', { since, repo: 'secret' }),
      line('main-checkout:unknown', 'main-checkout', { since, repo: 'unknown' }),
      line('main-checkout:gated', 'main-checkout', { since, repo: 'gated' }),
    ]
    await w.pass()
    expect(w.filed.map((f) => [f.finding.subject, f.body.repo])).toEqual([['main-checkout:gated', 'gated']])
  })

  test("a main checkout's line that goes with the repo's last lead keeps its row until the checkout is read clean", async () => {
    const w = watch()
    const since = new Date(world.clock.now().getTime() - 31 * 60_000).toISOString()
    const dirty = line('main-checkout:gated', 'main-checkout', { since, repo: 'gated' })
    w.state.lines = [dirty]
    await w.pass()
    // no live lead: the steward reads no checkout of the repo, then one is back and it is as dirty as it was
    w.state.lines = []
    await w.passAfter(5)
    w.state.lines = [dirty]
    await w.passAfter(40)
    expect(w.filed).toHaveLength(1)
    w.state.lines = []
    w.state.clean = ['gated']
    await w.passAfter(5)
    expect(await openRows()).toEqual([])
  })

  test('after a restart a filed line keeps its row while nothing has looked yet, and files nothing again', async () => {
    const w = watch()
    w.state.lines = [line('loop:worth', 'loop'), line('main-checkout:gated', 'main-checkout')]
    await w.pass()
    await w.passAfter(31)
    expect(w.filed).toHaveLength(2)
    w.restart()
    w.state.lines = []
    w.state.loops = [
      { name: 'worth', lastOkAt: null, lastError: null },
      { name: 'steward', lastOkAt: null, lastError: null },
    ]
    await w.passAfter(1)
    expect(await openRows()).toEqual(['health_line:loop:worth', 'health_line:main-checkout:gated'])
    w.state.lines = [line('loop:worth', 'loop')]
    await w.passAfter(1)
    w.state.loops = [
      { name: 'worth', lastOkAt: world.clock.now().toISOString(), lastError: null },
      { name: 'steward', lastOkAt: world.clock.now().toISOString(), lastError: null },
    ]
    w.state.lines = []
    w.state.clean = ['gated']
    await w.passAfter(1)
    expect(await openRows()).toEqual([])
    expect(w.filed).toHaveLength(2)
  })

  test("a door line's id holds while its counts and ages move", () => {
    const at = new Date('2026-11-07T12:00:00Z')
    const later = new Date('2026-11-09T12:00:00Z')
    const source = (refused: number, now: Date) => ({
      source: 'kuma',
      firstSeen: new Date('2026-10-01T00:00:00Z'),
      lastAccepted: new Date('2026-10-01T00:00:00Z'),
      refused,
      refusedSince: at,
      lastRefused: now,
    })
    const ids = (refused: number, now: Date) => doorSourceLines([source(refused, now)], now, 3_600_000).map(doorLineId)
    expect(ids(3, at)).toEqual(['door:refused:kuma', 'door:quiet:kuma'])
    expect(ids(9, later)).toEqual(ids(3, at))
    const monitor = {
      source: 'kuma',
      count: 1,
      lastSeen: at,
      monitor: 'web down 2 h',
      status: 'down' as const,
      group: false,
      downSince: at,
      filedAt: null,
      filedIssue: null,
      lastEvent: 'e',
      lastGroup: null,
      monitorType: null,
      lastTitle: 't',
    }
    for (const now of [new Date(at.getTime() + 40 * 60_000), later])
      expect(unroutedLines([monitor], now, 60_000).map(doorLineId)).toEqual(['door:unrouted:kuma/web down 2 h'])
    expect(doorLineId("The door's lines could not be read: gone")).toBe('door:unreadable')
    // a monitor the factory already filed, or holds for the owner, has its work: only the one to be filed files here
    const owned = (extra: object) =>
      unroutedLines([{ ...monitor, ...extra }], later, 60_000).map((text) => alreadyOwned({ kind: 'door', text }))
    expect(owned({})).toEqual([false])
    expect(owned({ filedAt: at })).toEqual([true])
    expect(owned({ filedAt: at, filedIssue: 'issue_5' })).toEqual([true])
  })
})

test('a steward pass tells the health lines which checkouts it read clean, not the ones it could not read', async () => {
  const held = new MainCheckoutLines()
  const state = { branch: 'stray' }
  const deps = {
    clock: world.clock,
    findings: held,
    uow: {
      run: async () => ok(['gated', 'unreadable'].map((repo) => ({ repo, issues: [] }))),
    },
    checkouts: {
      look: async (repo: string) =>
        repo === 'unreadable'
          ? err(portError('unreadable', 'git failed'))
          : ok({ branch: state.branch, defaultBranch: 'main', dirty: [] }),
    },
  } as unknown as Parameters<typeof noteMainCheckouts>[0]
  const pass = { problems: [] } as unknown as Parameters<typeof noteMainCheckouts>[1]
  await noteMainCheckouts(deps, pass)
  expect(held.current().map((found) => found.repo)).toEqual(['gated'])
  expect(held.clean()).toEqual([])
  state.branch = 'main'
  await noteMainCheckouts(deps, pass)
  expect(held.current()).toEqual([])
  expect(held.clean()).toEqual(['gated'])
})

test("a git read the server's stop ended is no problem of the pass: the pass is cut", async () => {
  const stop = new AbortController()
  const deps = {
    uow: { run: async () => ok([{ repo: 'gated', issues: [] }]) },
    checkouts: {
      look: async () => {
        stop.abort()
        return err(portError('unreadable', 'git exit 143'))
      },
    },
  } as unknown as Parameters<typeof noteMainCheckouts>[0]
  const pass = { problems: [] } as unknown as Parameters<typeof noteMainCheckouts>[1]
  await expect(withPassStop(stop.signal, () => noteMainCheckouts(deps, pass))).rejects.toThrow(PassStopped)
  expect(pass.problems).toEqual([])
})

describe('doctor_red', () => {
  test('a doctor red for 30 minutes with a queued Issue files one signal on its project, a work project none', async () => {
    const w = watch()
    w.state.red = new Set(['gated', 'secret'])
    const held = await world.queued({ repo: 'gated' })
    await world.queued({ repo: 'secret' })
    await w.pass()
    await w.passAfter(29)
    expect(w.filed).toEqual([])
    await w.passAfter(1)
    expect(w.of('doctor_red')).toHaveLength(1)
    expect(w.filed[0]?.finding).toMatchObject({ class: 'doctor_red', subject: 'gated' })
    expect(w.filed[0]?.body).toMatchObject({ kind: 'request', repo: 'gated' })
    for (const part of ['Failing: MISSING lab seed', 'make doctor', `Holds: ${held}`])
      expect(w.filed[0]?.body.text).toContain(part)
    expect([...w.state.asked]).toEqual(['gated'])
    await w.passAfter(5)
    expect(w.filed).toHaveLength(1)
  })

  test('a red doctor with nothing queued files nothing; once filed it stays while red, through a restart and an unread doctor', async () => {
    const w = watch()
    w.state.red = new Set(['gated'])
    await w.pass()
    await w.passAfter(45)
    expect(w.filed).toEqual([])
    const held = await world.queued({ repo: 'gated' })
    await w.passAfter(1)
    expect(w.filed).toHaveLength(1)
    await world.send(held, 'closed', 'closed', { attempt: 0, outcome: 'cancelled', reason: 'gone' }, 'owner')
    await w.passAfter(5)
    w.restart()
    await w.passAfter(5)
    w.state.mute = new Set(['gated'])
    await w.passAfter(5)
    expect(await openRows()).toEqual(['doctor_red:gated'])
    w.state.mute.clear()
    w.state.red.clear()
    await w.passAfter(5)
    expect(await openRows()).toEqual([])
    expect(w.filed).toHaveLength(1)
  })

  test('the Issue it files starts despite the red doctor; every other Issue of the project stays refused', async () => {
    const w = watch()
    w.state.red = new Set(['gated'])
    const held = await world.queued({ repo: 'gated' })
    await w.pass()
    await w.passAfter(30)
    const fix = w.filed[0]?.issue
    world.accounts.rows = [account('a'), account('b')]
    await world.calm()
    world.deps.doctor = { read: async () => ({ ok: false, lines: ['MISSING lab seed'], at: world.clock.now() }) }
    try {
      const result = value(await admissionPass(world.deps))
      expect(result.admitted.map((a) => a.issue)).toEqual([fix as never])
      expect(result.queue.find((e) => e.issue === held)?.reason).toMatchObject({ kind: 'doctor' })
    } finally {
      delete world.deps.doctor
    }
  })
})
