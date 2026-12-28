import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { ErrandNeededAnswer } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { fakeAgw } from '../support/agw.ts'
import { postgresCheckpointStore } from '../../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { finishErrand, requestErrand, type CheckpointDeps } from '../../src/app/checkpoints.ts'
import { errandsPass, errandsSummary } from '../../src/app/loops/errands.ts'
import type { CheckRunner } from '../../src/domains/errands/ports.ts'
import type { CheckRun } from '../../src/domains/errands/request.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { readAsks } from '../../src/read/asks.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'
import { readSince } from '../../src/read/since.ts'

/**
 * The `errands` loop over a real Postgres: a request's check closes it or keeps it, an expiry closes it, a key replaces an
 * older request, and a request with no check is read by the still-needed workflow. Every closure shows once in the band
 * "Errands closed without you". The ports (the shell, the workflow) are fakes that assert they are never called inside a
 * transaction.
 */
let db: TestCluster
const clock: FixedClock = fixedClock('2026-11-13T08:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
let deps: CheckpointDeps
let checks: Record<string, CheckRun>
let checkCalls: string[]
let needed: (id: string) => Result<ErrandNeededAnswer>
let neededCalls: { id: string; evidence: string }[]

const runner: CheckRunner = {
  run: (command) => {
    expect(deps.uow.inTransaction()).toBe(false)
    checkCalls.push(command)
    return Promise.resolve(checks[command] ?? { exit: 0, timedOut: false, output: '' })
  },
}
const judge = fakeAgw({
  errandScreen: () => Promise.resolve(ok({ verdict: 'pass', reason: 'words only', card: {}, missing: ['minutes'] })),
  errandNeeded: (request) => {
    expect(deps.uow.inTransaction()).toBe(false)
    neededCalls.push({ id: request.errand.id, evidence: request.evidence })
    return Promise.resolve(needed(request.errand.id))
  },
})

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(() => db.stop())

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock.set(new Date('2026-11-13T08:00:00Z'))
  checks = {}
  checkCalls = []
  neededCalls = []
  needed = () => ok({ verdict: 'needed', reason: 'it still stands' })
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    checkpoints: postgresCheckpointStore(tx),
    errands: postgresErrandStore(tx),
    later: postgresLaterStore(tx),
  }))
  deps = {
    uow,
    clock,
    ids: sequentialIds(),
    blobs: { put: async () => err(portError('unreadable', 'x')), get: async () => err(portError('unreadable', 'x')) },
    consoleUrl: 'https://console.example.test',
    checks: runner,
  }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}
const request = async (raw: Record<string, unknown>) =>
  value(await requestErrand(deps, { raw: { source: 'test-agent', need: 'hands', ...raw } }))
const pass = async () => value(await errandsPass({ uow: deps.uow, clock, checks: runner, agw: judge }))
const errandRow = async (id: string) => (await db.sql`SELECT * FROM factory.errands WHERE id = ${id}`)[0]
const since = async (at: Date) => (await readSince(db.sql, { now: clock.now(), since: at })).categories.errands

describe('a request', () => {
  test('for a secret the mini creates itself is refused with the secrets-run command, and stores nothing', async () => {
    const refused = await requestErrand(deps, {
      raw: { source: 'test-agent', need: 'secret', text: 'Create the field X on item Y' },
    })
    expect(refused.ok).toBe(false)
    expect(JSON.stringify(!refused.ok && refused.error)).toContain('secrets-run put')
    expect(await db.sql`SELECT id FROM factory.errands`).toHaveLength(0)
    const settled = await requestErrand(deps, {
      raw: {
        source: 'test-agent',
        need: 'secret',
        text: 'Create the field X on item Y\nsecrets-run put: vault not served',
      },
    })
    expect(settled.ok).toBe(true)
  })

  test('is an Errand with no Issue that reaches the owner at once, with its command and where the hands must be', async () => {
    const made = await request({ text: 'Renew the cache on the MacBook', command: 'make secrets-seed', key: 'reseal' })
    expect(made).toMatchObject({ result: 'applied', superseded: [] })
    expect(made.errand).toMatchObject({
      issueId: null,
      attempt: null,
      source: 'test-agent',
      command: 'make secrets-seed',
      host: 'macbook',
      reachedOwnerAt: clock.now(),
    })
    // the read token never sees a request's words: it may be about a work repo
    const read = needsModel(await readNeeds(db.sql, clock.now()), { redact: true })
    expect(read.items[0]).toMatchObject({
      kind: 'errand',
      redacted: true,
      command: null,
      doThis: { machine: null, where: 'Not shown here', command: null, ends: null },
    })
    expect(read.items[0]?.title).not.toContain('Renew')
    const needs = needsModel(await readNeeds(db.sql, clock.now()), { redact: false })
    expect(needs.items).toEqual([
      expect.objectContaining({
        kind: 'errand',
        id: made.errand.id,
        issue: null,
        repo: null,
        title: 'Renew the cache on the MacBook',
        command: 'make secrets-seed',
        host: 'macbook',
        source: 'test-agent',
        redacted: false,
      }),
    ])
  })

  test('the same request again is a replay; the same key with other words replaces the open one', async () => {
    const first = await request({ text: 'Renew the cache', key: 'reseal' })
    expect(await request({ text: 'Renew the cache', key: 'reseal' })).toMatchObject({
      result: 'replayed',
      errand: { id: first.errand.id },
    })
    const second = await request({ text: 'Renew the cache and the token', key: 'reseal' })
    expect(second.superseded).toEqual([first.errand.id])
    expect(await errandRow(first.errand.id)).toMatchObject({ closed_kind: 'superseded', closed_by: 'request' })
    const needs = needsModel(await readNeeds(db.sql, clock.now()), { redact: false })
    expect(needs.items.map((item) => item.id)).toEqual([second.errand.id])
    // the band says so, once
    const band = await since(new Date(clock.now().getTime() - HOUR))
    expect(band.items.map((item) => item.title)).toEqual(['Renew the cache (replaced by a newer request)'])
  })

  test('asked again after it was closed is a new Errand', async () => {
    const first = await request({ text: 'Renew the cache', key: 'reseal' })
    value(await finishErrand(deps, { errandId: first.errand.id, note: 'done' }))
    const again = await request({ text: 'Renew the cache', key: 'reseal' })
    expect(again.result).toBe('applied')
    expect(again.errand.id).not.toBe(first.errand.id)
  })

  test('a bad one names every field and stores nothing', async () => {
    const bad = await requestErrand(deps, { raw: { text: '', source: 'A B' } })
    expect(bad).toMatchObject({ ok: false, error: { kind: 'missing_field' } })
    expect(await db.sql`SELECT 1 FROM factory.errands`).toHaveLength(0)
  })

  test('the owner can close it as not needed', async () => {
    const made = await request({ text: 'Add the topics' })
    const done = value(
      await finishErrand(deps, { errandId: made.errand.id, note: 'moved to the phone', outcome: 'not_needed' }),
    )
    expect(done.errand).toMatchObject({ closedKind: 'not_needed', closedBy: 'owner' })
    expect(done.issue).toBeNull()
    // his own closure is not a closure "without him"
    expect((await since(new Date(clock.now().getTime() - HOUR))).count).toBe(0)
  })
})

describe('the check', () => {
  test('exit 1 closes the request as no longer needed, with the output, and the band lists it once', async () => {
    const made = await request({ text: 'Re-run the deploy gate', check: 'gate-held' })
    checks['gate-held'] = { exit: 1, timedOut: false, output: 'no_mr: the commit is deployed' }
    const before = new Date(clock.now().getTime() - 1000)
    const result = await pass()
    expect(result).toMatchObject({ looked: 1, checkedOut: 1, kept: 0 })
    expect(await errandRow(made.errand.id)).toMatchObject({
      closed_kind: 'not_needed',
      closed_by: 'check',
      done_note: 'No longer needed: its check exited 1: no_mr: the commit is deployed',
    })
    expect(needsModel(await readNeeds(db.sql, clock.now()), { redact: false }).items).toEqual([])
    const band = await since(before)
    expect(band).toMatchObject({
      count: 1,
      items: [{ title: 'Re-run the deploy gate (no longer needed)', issue: null }],
    })
    // a second pass finds nothing open, and a visit after the closure sees nothing new
    expect(await pass()).toMatchObject({ looked: 0 })
    expect((await since(new Date(clock.now().getTime() + 1000))).count).toBe(0)
  })

  test('exit 0 keeps it; a check that cannot run keeps it too and says so, on the third time in the summary', async () => {
    const kept = await request({ text: 'Still needed', check: 'still' })
    const broken = await request({ text: 'Broken check', check: 'missing-binary' })
    checks.missing = { exit: 127, timedOut: false, output: 'not found' }
    checks['missing-binary'] = { exit: 127, timedOut: false, output: 'sh: missing-binary: not found' }
    const first = await pass()
    // a command that is not found is a broken check, said once as a problem of the pass
    expect(first).toMatchObject({ looked: 2, kept: 1, unrunnable: 1, checkedOut: 0 })
    // a broken check waits for the lead that raised it: a warning
    expect(first.problems).toEqual([
      {
        level: 'warn',
        code: 'errand_check_broken',
        line: `${broken.errand.id}: the check is broken: sh: missing-binary: not found`,
      },
    ])
    expect(await errandRow(kept.errand.id)).toMatchObject({
      check_note: 'the check exited 0: still needed',
      check_fails: 0,
    })
    expect(await errandRow(broken.errand.id)).toMatchObject({ done_at: null, check_fails: 1 })
    await pass()
    const third = await pass()
    // said as broken on the first pass, and again when it could not run three times in a row
    expect(third.problems).toHaveLength(1)
    expect(errandsSummary(third)).toContain('could not run 3 times in a row')
    expect(await errandRow(broken.errand.id)).toMatchObject({ done_at: null, check_fails: 3 })
    // the check that works again resets the count
    checks['missing-binary'] = { exit: 0, timedOut: false, output: '' }
    await pass()
    expect(await errandRow(broken.errand.id)).toMatchObject({ check_fails: 0 })
  })

  test('a timeout keeps it open', async () => {
    const made = await request({ text: 'Slow check', check: 'slow' })
    checks.slow = { exit: null, timedOut: true, output: '' }
    expect(await pass()).toMatchObject({ unrunnable: 1, checkedOut: 0 })
    expect(await errandRow(made.errand.id)).toMatchObject({
      done_at: null,
      check_note: 'the check could not run (timed out)',
    })
  })

  test('a request the owner closed while the check ran stays as he closed it', async () => {
    const made = await request({ text: 'Raced', check: 'raced' })
    checks.raced = { exit: 1, timedOut: false, output: 'gone' }
    const slow: CheckRunner = {
      run: async (command) => {
        value(await finishErrand(deps, { errandId: made.errand.id, note: 'did it' }))
        return checks[command] as CheckRun
      },
    }
    const result = value(await errandsPass({ uow: deps.uow, clock, checks: slow, agw: judge }))
    expect(result.checkedOut).toBe(0)
    expect(await errandRow(made.errand.id)).toMatchObject({ closed_kind: 'done', closed_by: 'owner' })
  })
})

describe('the expiry', () => {
  test('a request with no check is closed as expired after 7 days and appears once in the next band', async () => {
    const made = await request({ text: 'Install the Herdr glance screenshots', key: 'glance' })
    expect(made.errand.expiresAt?.getTime()).toBe(clock.now().getTime() + 7 * DAY)
    clock.set(new Date(clock.now().getTime() + 6 * DAY))
    expect(await pass()).toMatchObject({ expired: 0 })
    clock.set(new Date(clock.now().getTime() + 2 * DAY))
    const result = await pass()
    expect(result).toMatchObject({ looked: 1, expired: 1 })
    expect(await errandRow(made.errand.id)).toMatchObject({ closed_kind: 'expired', closed_by: 'loop' })
    const morning = new Date(clock.now().getTime() - HOUR)
    expect(await since(morning)).toMatchObject({
      count: 1,
      items: [{ title: 'Install the Herdr glance screenshots (expired)' }],
    })
    // the owner's next visit starts after it: it is not listed twice
    expect((await since(new Date(clock.now().getTime() + 1))).count).toBe(0)
  })

  test('`never` keeps a request, an explicit expiry closes a request that has a check', async () => {
    const never = await request({ text: 'Standing request', expires: 'never' })
    const timed = await request({ text: 'Short request', check: 'still', expires: '2d' })
    clock.set(new Date(clock.now().getTime() + 3 * DAY))
    const result = await pass()
    expect(result).toMatchObject({ expired: 1 })
    expect(await errandRow(never.errand.id)).toMatchObject({ done_at: null })
    expect(await errandRow(timed.errand.id)).toMatchObject({ closed_kind: 'expired' })
  })
})

describe('the still-needed look at a request with no check', () => {
  test('waits a day, then reads the request and the same source’s other requests; `not_needed` with a reason closes it', async () => {
    const old = await request({ text: 'Reseed the cache (Issue 178)', expires: 'never' })
    const newer = await request({ text: 'Renew FACTORY_ORCHESTRATOR_TOKEN', expires: 'never' })
    expect(await pass()).toMatchObject({ looks: 0 })
    clock.set(new Date(clock.now().getTime() + 25 * HOUR))
    needed = (id) =>
      id === old.errand.id
        ? ok({ verdict: 'not_needed', reason: 'the later reseal covers it' })
        : ok({ verdict: 'needed', reason: 'a token reseal is still pending' })
    const result = await pass()
    expect(result).toMatchObject({ looks: 2, judgedOut: 1 })
    expect(neededCalls.map((call) => call.id).sort()).toEqual([old.errand.id, newer.errand.id].sort())
    expect(neededCalls.find((call) => call.id === old.errand.id)?.evidence).toContain(
      'Renew FACTORY_ORCHESTRATOR_TOKEN',
    )
    expect(await errandRow(old.errand.id)).toMatchObject({
      closed_kind: 'not_needed',
      closed_by: 'judge',
      done_note: 'No longer needed: the later reseal covers it',
    })
    expect(await errandRow(newer.errand.id)).toMatchObject({
      done_at: null,
      check_note: 'a token reseal is still pending',
    })
    // looked at again only after another day
    await pass()
    expect(neededCalls).toHaveLength(2)
    clock.set(new Date(clock.now().getTime() + 25 * HOUR))
    await pass()
    expect(neededCalls).toHaveLength(3)
  })

  test('a request with a check is never read by the workflow, and an unsure or failed look keeps it', async () => {
    await request({ text: 'Has a check', check: 'still', expires: 'never' })
    const plain = await request({ text: 'No check', expires: 'never' })
    clock.set(new Date(clock.now().getTime() + 25 * HOUR))
    needed = () => ok({ verdict: 'unsure', reason: 'cannot tell' })
    await pass()
    expect(neededCalls.map((call) => call.id)).toEqual([plain.errand.id])
    expect(await errandRow(plain.errand.id)).toMatchObject({ done_at: null })

    needed = () => err(portError('timeout', 'agw did not answer'))
    clock.set(new Date(clock.now().getTime() + 25 * HOUR))
    const failed = await pass()
    expect(failed.problems[0]).toContain('agw did not answer')
    expect(await errandRow(plain.errand.id)).toMatchObject({ done_at: null })
    // a failed look is made again within hours, not a day
    clock.set(new Date(clock.now().getTime() + 7 * HOUR))
    neededCalls.length = 0
    await pass()
    expect(neededCalls).toHaveLength(1)
  })
})

describe('done', () => {
  const done = async (id: string, input: Partial<Parameters<typeof finishErrand>[1]> = {}) =>
    value(await finishErrand(deps, { errandId: id as never, note: null, ...input }))
  const lines = (n: number, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n')

  test('a run that failed (exit 2) leaves the Errand open with the exit, the head and the tail', async () => {
    const made = await request({ text: 'Renew the cache', command: 'make secrets-seed' })
    const output = `error: the vault is locked\n${lines(98)}\nexit trap`
    const result = await done(made.errand.id, {
      note: 'ran on the MacBook and failed',
      run: { status: 'failed', exit: 2, output },
    })
    expect(result).toMatchObject({
      result: 'applied',
      errand: { doneAt: null, runAttempts: 1, runStatus: 'failed', runExit: 2 },
    })
    const row = await errandRow(made.errand.id)
    expect(row).toMatchObject({ done_at: null, closed_kind: null, run_attempts: 1, run_exit: 2 })
    expect(row?.run_head.split('\n')).toHaveLength(20)
    expect(row?.run_head.split('\n')[0]).toBe('error: the vault is locked')
    expect(row?.run_tail.split('\n')).toHaveLength(20)
    expect(row?.run_tail.endsWith('exit trap')).toBe(true)
    // Needs-you lists it as open and says what was tried
    const needs = needsModel(await readNeeds(db.sql, clock.now()), { redact: false })
    expect(needs.items).toMatchObject([
      { id: made.errand.id, tried: 'tried, failed: error: the vault is locked', redacted: false },
    ])
    expect(needsModel(await readNeeds(db.sql, clock.now()), { redact: true }).items[0]?.tried).toBeNull()
    // a second failed run ends it: the same command is not offered a third time, and its asker reads why
    await done(made.errand.id, { run: { status: 'failed', exit: 1, output: 'denied' } })
    expect(await errandRow(made.errand.id)).toMatchObject({
      run_attempts: 2,
      closed_kind: 'turned_back',
      closed_by: 'loop',
    })
    expect((await errandRow(made.errand.id))?.done_note).toContain('failed 2 times (denied)')
    expect(needsModel(await readNeeds(db.sql, clock.now()), { redact: false }).items).toEqual([])
  })

  test('the words ask-human.sh wrote for a failed run are a failed run too; so are a timeout and a run still going', async () => {
    const legacy = await request({ text: 'First' })
    await done(legacy.errand.id, { note: 'ran on the MacBook and failed (exit 2): sudo: a password is required' })
    expect(await errandRow(legacy.errand.id)).toMatchObject({ done_at: null, run_status: 'failed', run_exit: 2 })
    expect((await errandRow(legacy.errand.id))?.run_head).toBe('sudo: a password is required')

    const slow = await request({ text: 'Second' })
    await done(slow.errand.id, { run: { status: 'timeout', exit: 124, output: 'Waiting for the dialog' } })
    expect(await errandRow(slow.errand.id)).toMatchObject({ done_at: null, run_status: 'timeout', run_exit: 124 })

    const going = await request({ text: 'Third' })
    await done(going.errand.id, { run: { status: 'running' } })
    expect(await errandRow(going.errand.id)).toMatchObject({ done_at: null, run_status: 'running', run_exit: null })
  })

  test('a credential a command printed is stored redacted, in the note and in the run it left', async () => {
    const appKey = `K005${'a1B2'.repeat(7)}`.slice(0, 31)
    const token = `4_005_${'x9'.repeat(30)}_acct`
    const printed = `{\n  "accountAuthToken": "${token}"\n}\n0051234567890abcdef000001 ${appKey}`
    const closed = await request({ text: 'Create the bucket key', command: 'b2 key create' })
    await done(closed.errand.id, { note: `answered on the MacBook (exit 0): ${printed}` })
    const failed = await request({ text: 'Create another key', command: 'b2 key create draw' })
    await done(failed.errand.id, { run: { status: 'failed', exit: 1, output: printed } })

    const rows = [await errandRow(closed.errand.id), await errandRow(failed.errand.id)]
    expect(rows[0]?.done_note).toContain('"accountAuthToken": "[redacted]"')
    expect(rows[1]?.run_head).toContain('[redacted]')
    for (const stored of [rows[0]?.done_note, rows[1]?.run_head]) {
      expect(stored).not.toContain(token)
      expect(stored).not.toContain(appKey)
    }
  })

  test('a run that succeeded closes it as before', async () => {
    const made = await request({ text: 'Renew the cache' })
    const result = await done(made.errand.id, {
      note: 'answered on the MacBook (exit 0)',
      run: { status: 'done', exit: 0 },
    })
    expect(result.errand).toMatchObject({ closedKind: 'done', closedBy: 'owner' })
  })

  test('a report of a command keeps it open against its check; the owner’s own done closes it and says so', async () => {
    const made = await request({ text: 'Remove the sudoers file', check: 'test ! -f /etc/sudoers.d/x' })
    checks['test ! -f /etc/sudoers.d/x'] = { exit: 0, timedOut: false, output: '' }
    const reported = await done(made.errand.id, { run: { status: 'done', exit: 0 } })
    expect(reported.errand).toMatchObject({
      doneAt: null,
      checkNote: 'marked done but the check says still needed',
    })
    // once at the request's intake, once at the report
    expect(checkCalls).toEqual(['test ! -f /etc/sudoers.d/x', 'test ! -f /etc/sudoers.d/x'])
    expect(needsModel(await readNeeds(db.sql, clock.now()), { redact: false }).items).toMatchObject([
      { id: made.errand.id, tried: 'tried, ran (exit 0) and its check still says it is needed' },
    ])
    await pass()
    expect((await errandRow(made.errand.id))?.check_note).toBe('marked done but the check says still needed')
    const closed = await done(made.errand.id, { note: 'removed it' })
    expect(closed.errand).toMatchObject({ closedKind: 'done', closedBy: 'owner' })
    expect(closed.errand.doneNote).toBe('removed it · its check still says the step is needed: its check exited 0')
  })

  test('a wake-the-host probe keeps the request while the host is silent and closes it once it answers', async () => {
    const probe = "ssh -o ConnectTimeout=10 devbox 'echo ok'"
    checks[probe] = { exit: 255, timedOut: false, output: 'ssh: connect to host devbox port 22: Operation timed out' }
    const made = await request({ text: 'Wake the devbox: open its lid', check: probe })
    await pass()
    expect((await errandRow(made.errand.id))?.done_at).toBeNull()
    checks[probe] = { exit: 0, timedOut: false, output: 'ok' }
    await pass()
    expect(await errandRow(made.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
  })

  test('done with a check that exits 1 closes it and keeps the check’s head and tail in the note', async () => {
    const made = await request({ text: 'Remove it', check: 'gone' })
    checks.gone = { exit: 1, timedOut: false, output: lines(60) }
    const result = await done(made.errand.id, { note: 'removed' })
    expect(result.errand).toMatchObject({ closedKind: 'done', closedBy: 'owner' })
    const note = result.errand.doneNote ?? ''
    expect(note).toStartWith('removed · its check exited 1:\nline 1\n')
    expect(note).toContain('… 20 lines left out …')
    expect(note).toEndWith('line 60')
  })

  test('a check that cannot answer leaves it closed as before; not needed skips the check', async () => {
    const made = await request({ text: 'Broken check', check: 'missing' })
    checks.missing = { exit: 127, timedOut: false, output: 'not found' }
    expect((await done(made.errand.id, { note: 'did it' })).errand).toMatchObject({
      closedKind: 'done',
      doneNote: 'did it · the check is broken, so his done stands: not found',
    })

    const other = await request({ text: 'Needless', check: 'still' })
    checkCalls.length = 0
    const closed = await done(other.errand.id, { note: 'not needed', outcome: 'not_needed' })
    expect(closed.errand).toMatchObject({ closedKind: 'not_needed' })
    expect(checkCalls).toEqual([])
  })

  test('a loop closure by the check keeps the head and the tail of a long output', async () => {
    const made = await request({ text: 'Long output', check: 'long' })
    checks.long = { exit: 1, timedOut: false, output: lines(50) }
    await pass()
    const note = (await errandRow(made.errand.id))?.done_note as string
    expect(note).toContain('line 1\n')
    expect(note).toContain('… 10 lines left out …')
    expect(note).toEndWith('line 50')
  })
})

test('a request is in the read API’s asks overview with no Issue, hidden from a work-repo reader', async () => {
  const made = await request({ text: 'Renew the cache', command: 'make secrets-seed' })
  const { humanQueue: errands, asks } = await readAsks(db.sql, clock.now())
  expect(asks).toEqual([])
  expect(errands).toEqual([
    expect.objectContaining({
      id: made.errand.id,
      kind: 'errand',
      issue: null,
      issueRef: null,
      repo: null,
      visible: false,
    }),
  ])
})

describe('done when', () => {
  const exit = (code: number, output = ''): CheckRun => ({ exit: code, timedOut: false, output })
  const stored = () => db.sql`SELECT id FROM factory.errands`
  const ask = (raw: Record<string, unknown>) =>
    requestErrand(deps, { raw: { source: 'test-agent', need: 'hands', ...raw } })

  test('done at the raise stores nothing, says to go on and is counted as a refusal', async () => {
    const refused = await ask({ text: 'Plug in the sensor', doneWhen: 'sensor-answers' })
    expect(refused).toMatchObject({ ok: false, error: { kind: 'invalid' } })
    expect(JSON.stringify(refused)).toContain('this is done already, go on')
    expect(await stored()).toHaveLength(0)
    const counted = await db.sql`SELECT rule, source FROM factory.errand_refusals`
    expect(counted.map((row: { rule: string; source: string }) => [row.rule, row.source])).toEqual([
      ['already_done', 'test-agent'],
    ])
    expect(needsModel(await readNeeds(db.sql, clock.now()), { redact: false }).items).toEqual([])
  })

  test('not yet keeps it with no expiry, and the first exit 0 closes it, with no failure needed before', async () => {
    checks['sensor-answers'] = exit(1)
    const made = await request({ text: 'Plug in the sensor', doneWhen: 'sensor-answers' })
    expect(made.errand).toMatchObject({ expiresAt: null, doneWhen: 'sensor-answers', checkNeededAt: clock.now() })
    expect(await pass()).toMatchObject({ kept: 1, checkedOut: 0 })
    checks['sensor-answers'] = exit(0, 'it answers')
    expect(await pass()).toMatchObject({ checkedOut: 1 })
    expect(await errandRow(made.errand.id)).toMatchObject({ closed_kind: 'not_needed', closed_by: 'check' })
  })

  test('the same request repeated once the step is done is a replay, not a refusal', async () => {
    checks['sensor-answers'] = exit(1)
    const first = await request({ text: 'Plug in the sensor', doneWhen: 'sensor-answers' })
    checks['sensor-answers'] = exit(0)
    expect(await request({ text: 'Plug in the sensor', doneWhen: 'sensor-answers' })).toMatchObject({
      result: 'replayed',
      errand: { id: first.errand.id },
    })
  })

  test('the same done when in other words is the same Errand', async () => {
    checks['sensor-answers'] = exit(1)
    const first = await request({ text: 'Plug in the sensor', doneWhen: 'sensor-answers' })
    expect(await request({ text: 'Seat the cable of the porch box', doneWhen: 'sensor-answers' })).toMatchObject({
      result: 'joined',
      errand: { id: first.errand.id },
    })
  })

  test('a command that is missing is broken and keeps it open', async () => {
    checks['no-such'] = exit(127, 'sh: no-such: command not found')
    const made = await request({ text: 'Plug in the sensor', doneWhen: 'no-such' })
    expect(made.errand.checkNote).toContain('command not found')
    expect(made.errand.doneAt).toBeNull()
  })

  test('with a check too, done when decides and the check never runs', async () => {
    checks['not-yet'] = exit(1)
    const made = await request({ text: 'Plug in the sensor', doneWhen: 'not-yet', check: 'still-needed' })
    await pass()
    expect(checkCalls).toEqual(['not-yet', 'not-yet'])
    expect(await errandRow(made.errand.id)).toMatchObject({ done_at: null })
  })

  test('a command slower than the raise waits for does not hold it up', async () => {
    deps = { ...deps, checkAnswerMs: 10, checks: { run: () => new Promise<CheckRun>(() => {}) } }
    const made = await request({ text: 'Plug in the sensor', doneWhen: 'slow' })
    expect(made).toMatchObject({ result: 'applied' })
    expect(made.errand).toMatchObject({ doneAt: null, checkAt: null })
  })
})
