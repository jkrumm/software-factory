import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { AdmitAnswer, SignalAck } from '@software-factory/contract'
import { admit, block, hitWall, loseLead, must, tick } from '../flow.ts'
import { type Lab, startLab } from '../planning/lab.ts'
import { blocked, callsOf, eventsOf, loops, runLoop, script, state, working } from './support.ts'

/**
 * The loops against the real server process and Postgres with the fake agw: the steward over stalled Issues, the Judge
 * through the agw port, triage for what intake files, and the guard that nothing stays `settling`. Every pass is driven
 * through `factory loop run <name>`; the loops' own intervals are off (`FACTORY_TICK_MS=0`), so nothing runs behind a test.
 */
let lab: Lab
let dir: string
let stewardScript: string
let triageScript: string
let askScript: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-loops-')
  stewardScript = join(dir, 'steward.json')
  triageScript = join(dir, 'triage.json')
  askScript = join(dir, 'ask.json')
  await Promise.all([script(stewardScript, []), script(triageScript, []), script(askScript, [])])
  lab = await startLab({
    leads: true,
    repos: {
      app: { project: 'apiVersion: factory/v2\nname: app\nleads: 8\n' },
      shop: { project: 'apiVersion: factory/v2\nname: shop\nleads: 8\n' },
      solo: { project: 'apiVersion: factory/v2\nname: solo\nleads: 2\n' },
    },
    env: {
      FACTORY_LEADS_PER_ACCOUNT: '16',
      FACTORY_STEWARD_MIN_STALL_MS: '0',
      FACTORY_SETTLE_TIMEOUT_MS: '2000',
      FACTORY_FAKE_STEWARD_SCRIPT: stewardScript,
      FACTORY_FAKE_TRIAGE_SCRIPT: triageScript,
      FACTORY_FAKE_ASK_SCRIPT: askScript,
    },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
  await rm(dir, { recursive: true, force: true })
})

const signal = async (repo: string, title: string, text = '') => {
  const out = await lab.cli(['signal', 'file', '--body', JSON.stringify({ from: 'owner:hermes', repo, title, text })])
  expect(out.code).toBe(0)
  return SignalAck.parse(out.json)
}

test('every timer of packages 3 to 6 runs through the loop runner: twenty-one named loops, each with its interval', async () => {
  const all = await loops(lab)
  expect(all.map((loop) => loop.name)).toEqual([
    'leads',
    'planning',
    'watch',
    'checkpoints',
    'send',
    'steward',
    'triage',
    'queue',
    'friction',
    'hygiene',
    'selfwatch',
    'ci-ledger',
    'throughput',
    'screen',
    'fix-causes',
    'host',
    'digest',
    'errands',
    'reviews',
    'desk',
    'reaper',
  ])
  expect(all.every((loop) => loop.intervalMs === 0 && loop.runs === 0)).toBe(true)
  const ran = await runLoop(lab, 'planning')
  expect(ran).toMatchObject({ started: true, error: null })
  expect((await loops(lab)).find((loop) => loop.name === 'planning')?.runs).toBe(1)
  expect((await lab.cli(['loop', 'run', 'nothing'])).code).not.toBe(0)
})

test('a stalled Issue whose cause is gone is woken by the steward without agw', async () => {
  const issue = await working(lab, 'app', 'the account hit its window')
  // The lead's session reports the account's rate limit: the hook the factory reads as the window running out.
  expect((await hitWall(lab.world, issue)).code).toBe(0)
  expect(await state(lab, issue)).toMatchObject({ state: 'waiting', wait: 'wall' })

  const ran = await runLoop(lab, 'steward')
  expect(ran.error).toBeNull()
  expect(ran.summary).toContain('woken 1')
  expect(await state(lab, issue)).toMatchObject({ state: 'working', wait: null })
  expect((await eventsOf(lab, issue)).slice(-1)).toEqual([{ kind: 'woken', actor: 'steward' }])
  expect(await callsOf(lab, 'factory-steward')).toEqual([])

  // a pass again changes nothing
  const version = (await state(lab, issue)).version
  await runLoop(lab, 'steward')
  expect((await state(lab, issue)).version).toBe(version)
})

test('a note that arrived while a lead waited is delivered by the steward, without agw', async () => {
  const issue = await blocked(lab, 'app', 'blocked and then told', 'waiting for the vendor')
  await must(lab, ['issue', 'note', issue, 'the vendor answered: use the v2 endpoint'])
  await runLoop(lab, 'steward')
  expect(await state(lab, issue)).toMatchObject({ state: 'working' })
  expect(await callsOf(lab, 'factory-steward')).toEqual([])
})

test('a stall the rules do not say asks factory-steward once, acts on the answer, and a replayed pass asks nothing', async () => {
  const issue = await blocked(lab, 'app', 'needs the staging database', 'waiting for the staging DB')
  await script(stewardScript, [
    {
      match: 'staging db',
      answer: {
        action: 'wake',
        note: 'The staging database is reachable again.',
        reason: 'a note says so',
        decision: null,
      },
    },
  ])
  const ran = await runLoop(lab, 'steward')
  expect(ran.summary).toContain('asked 1')
  const calls = await callsOf(lab, 'factory-steward')
  expect(calls).toHaveLength(1)
  expect(calls[0]?.input).toMatchObject({ issue, repo: 'app', cause: 'blocked', detail: 'waiting for the staging DB' })
  expect(calls[0]?.args).toContain('--idempotency-key')
  expect(await state(lab, issue)).toMatchObject({ state: 'working', wait: null })
  expect((await eventsOf(lab, issue)).slice(-2)).toEqual([
    { kind: 'noted', actor: 'steward' },
    { kind: 'woken', actor: 'steward' },
  ])
  await runLoop(lab, 'steward')
  expect(await callsOf(lab, 'factory-steward')).toHaveLength(1)
})

test('an answer that ends nothing is a round spent: a replayed pass is still one call, and the Issue stays stalled', async () => {
  const issue = await blocked(lab, 'app', 'nobody can tell what this needs', 'unclear block xyzzy')
  const before = (await callsOf(lab, 'factory-steward')).length
  await runLoop(lab, 'steward')
  await runLoop(lab, 'steward')
  await runLoop(lab, 'steward')
  expect(await callsOf(lab, 'factory-steward')).toHaveLength(before + 1)
  expect(await state(lab, issue)).toMatchObject({ state: 'waiting', wait: 'blocked' })
  const rows = await lab.world.db.sql`SELECT outcome FROM factory.loop_calls WHERE issue_id = ${issue}`
  expect(rows.map((r: { outcome: string }) => r.outcome)).toEqual(['rejected'])
})

const answerOf = (action: string, over: Record<string, unknown> = {}) => ({
  action,
  note: '',
  reason: 'the cause is outside the lead',
  ...over,
})

const askedEvents = async (issue: string) => (await eventsOf(lab, issue)).filter((event) => event.kind === 'asked')

/** The wait's time passes: the clock wakes the Issue on the next planning pass. */
const expire = async (issue: string) => {
  await lab.world.db.sql`UPDATE factory.issue_events SET wait = jsonb_set(wait, '{until}', '"2020-01-01T00:00:00.000Z"')
    WHERE issue_id = ${issue} AND version = (SELECT version FROM factory.issues WHERE id = ${issue})`
  await runLoop(lab, 'planning')
}

const untilOf = async (issue: string) => {
  const [row] = await lab.world.db
    .sql`SELECT wait FROM factory.issue_events WHERE issue_id = ${issue} AND result = 'applied' ORDER BY version DESC LIMIT 1`
  return Date.parse((row.wait as { until: string }).until)
}

test('an older workflow’s raise_decision is a timed wait and no Decision; the ladder spent drops the Issue and keeps its work as one signal', async () => {
  const issue = await blocked(lab, 'app', 'waits on the vendor release', 'the vendor release zxcvb is not out')
  await script(stewardScript, [
    { match: 'zxcvb', answer: answerOf('raise_decision', { decision: { question: 'Wait or drop?' } }) },
  ])
  const waits: number[] = []
  for (let rung = 0; rung < 5; rung++) {
    expect((await runLoop(lab, 'steward')).summary).toContain('deferred 1')
    expect(await state(lab, issue)).toMatchObject({ state: 'waiting', wait: 'timer' })
    expect((await eventsOf(lab, issue)).slice(-1)).toEqual([{ kind: 'deferred', actor: 'steward' }])
    waits.push(Math.round(((await untilOf(issue)) - Date.now()) / 3_600_000))
    await expire(issue)
    expect(await state(lab, issue)).toMatchObject({ state: 'working' })
    await block(lab, issue, 'the vendor release zxcvb is not out')
  }
  expect(waits).toEqual([1, 2, 4, 8, 12])
  expect(await askedEvents(issue)).toEqual([])

  expect((await runLoop(lab, 'steward')).summary).toContain('dropped 1')
  expect(await state(lab, issue)).toMatchObject({ state: 'closed' })
  expect((await eventsOf(lab, issue)).slice(-2)).toEqual([
    { kind: 'noted', actor: 'steward' },
    { kind: 'closed', actor: 'steward' },
  ])
  const [closed] = await lab.world.db.sql`SELECT outcome FROM factory.issues WHERE id = ${issue}`
  expect(closed.outcome).toBe('dropped')
  const [note] = await lab.world.db
    .sql`SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'noted' ORDER BY version DESC LIMIT 1`
  expect(note.text).toContain('the vendor release zxcvb is not out')
  expect(note.text).toContain('5 backoff(s)')
  const signals = async () =>
    lab.world.db
      .sql`SELECT title, repo, issue_id FROM factory.intake_signals WHERE title LIKE 'Left undone: waits on the vendor release%'`
  expect(await signals()).toHaveLength(1)
  expect((await signals())[0]).toMatchObject({ repo: 'app' })
  expect((await signals())[0]?.issue_id).not.toBe(issue)
  expect(note.text).toContain(`kept as ${(await signals())[0]?.issue_id}`)
  await runLoop(lab, 'steward')
  expect(await signals()).toHaveLength(1)

  // the stored answers read back through the judgments read, every action among them
  const read = await lab.cli(['read', 'judgments'])
  expect(read.code).toBe(0)
  const steward = (read.json as { judges: { judge: string; answers: number; newest: unknown[] }[] }).judges.find(
    (judge) => judge.judge === 'steward',
  )
  const [stored] = await lab.world.db
    .sql`SELECT count(*)::int AS n FROM factory.loop_calls WHERE loop = 'steward' AND outcome = 'answered' AND answer->>'action' = 'raise_decision'`
  expect(stored.n).toBe(6)
  expect(steward?.answers).toBeGreaterThanOrEqual(6)
})

const errandAnswer = (summary: string, command: string) =>
  answerOf('errand', {
    reason: 'only a person can do it',
    checked: 'read the certificate: it has expired',
    errand: { summary, need: 'hands', command, check: 'make cert-expired' },
  })

test('the answer errand raises an Errand with its command and check as words; one the host-class rule refuses is not raised', async () => {
  const issue = await blocked(lab, 'app', 'the certificate expired', 'the signing certificate asdfgh expired')
  await script(stewardScript, [
    {
      match: 'asdfgh',
      answer: errandAnswer('Renew the signing certificate in the developer portal', "open 'https://example.com/certs'"),
    },
  ])
  expect((await runLoop(lab, 'steward')).summary).toContain('Errands 1')
  expect(await state(lab, issue)).toMatchObject({ state: 'waiting', wait: 'errand' })
  expect((await eventsOf(lab, issue)).slice(-1)).toEqual([{ kind: 'errand_raised', actor: 'steward' }])
  const errands = await lab.world.db
    .sql`SELECT command, check_command, host, detail FROM factory.errands WHERE issue_id = ${issue}`
  expect([...errands]).toEqual([
    { command: null, check_command: null, host: null, detail: expect.stringContaining('make cert-expired') },
  ])
  expect(errands[0]?.detail).toContain("open 'https://example.com/certs'")
  expect(await askedEvents(issue)).toEqual([])

  const refused = await blocked(lab, 'app', 'a tool is missing', 'the tool poiuyt is missing')
  await script(stewardScript, [
    { match: 'poiuyt', answer: errandAnswer('Install ffmpeg for the render step', 'brew install ffmpeg') },
  ])
  await runLoop(lab, 'steward')
  expect(await state(lab, refused)).toMatchObject({ state: 'waiting', wait: 'blocked' })
  const none = await lab.world.db.sql`SELECT id FROM factory.errands WHERE issue_id = ${refused}`
  expect(none).toHaveLength(0)
  const rows = await lab.world.db.sql`SELECT outcome, detail FROM factory.loop_calls WHERE issue_id = ${refused}`
  expect(rows[0]).toMatchObject({ outcome: 'rejected', detail: expect.stringContaining('an install is not') })
})

test('a lead that is gone is neither dropped nor given an Errand: the answer is refused', async () => {
  const gone = await working(lab, 'app', 'the lead vanished')
  // Its terminal is lost; the first two times capacity admits a new attempt and the leads' loop starts it, the third is a stall.
  for (const attempt of [1, 2]) {
    expect((await loseLead(lab, gone, attempt)).lost).toBe(1)
    expect((await admit(lab)).admitted.map((a) => [a.issue, a.attempt])).toEqual([[gone, attempt + 1]])
    await tick(lab)
  }
  expect((await loseLead(lab, gone, 3)).lost).toBe(1)
  expect(await state(lab, gone)).toMatchObject({ state: 'waiting', wait: 'lead_gone' })
  await script(stewardScript, [{ match: 'vanished', answer: answerOf('drop') }])
  await runLoop(lab, 'steward')
  expect(await state(lab, gone)).toMatchObject({ state: 'waiting', wait: 'lead_gone' })
  const rows = await lab.world.db.sql`SELECT outcome FROM factory.loop_calls WHERE issue_id = ${gone}`
  expect(rows.map((r: { outcome: string }) => r.outcome)).toEqual(['rejected'])
})

test('a person’s signal that matches an open Issue only in part asks factory-triage and amends the Issue it names', async () => {
  const open = (await signal('app', 'The login page crashes on submit')).issue as string
  await script(triageScript, [
    {
      match: 'login page submit crash',
      answer: { amend: open, after: [], kind: null, size: null, reason: 'the same crash' },
    },
  ])
  const ack = await signal('app', 'login page submit crash again', 'it is the 500 from /session')
  expect(ack).toMatchObject({ outcome: 'amended', detail: 'matched', issue: open })
  // Any request beside an open Issue now reaches the workflow, so the call under test is picked by its signal.
  const calls = (await callsOf(lab, 'factory-triage')).filter(
    (call) =>
      call.input.mode === 'amend' &&
      (call.input.signal as { title?: string } | undefined)?.title === 'login page submit crash again',
  )
  expect(calls).toHaveLength(1)
  expect(calls[0]?.input).toMatchObject({
    mode: 'amend',
    repo: 'app',
    signal: { title: 'login page submit crash again', source: 'owner:hermes' },
  })
  expect(JSON.stringify(calls[0]?.input.candidates)).toContain(open)
})

test('a triage answer naming an Issue it was not shown is refused: the signal is filed anew', async () => {
  await signal('shop', 'The export button does nothing at all')
  await script(triageScript, [
    {
      match: 'export button nothing',
      answer: { amend: 'issue_9999', after: [], kind: null, size: null, reason: 'a guess' },
    },
  ])
  const ack = await signal('shop', 'export button nothing happens')
  expect(ack).toMatchObject({ outcome: 'filed', detail: 'new' })
  const rows = await lab.world.db.sql`SELECT count(*)::int AS n FROM factory.issues WHERE repo = 'shop'`
  expect(rows[0].n).toBe(2)
})

test('nothing stays settling: an owner signal filed as a new Issue is admitted without anyone calling planning settle', async () => {
  const issue = (await signal('shop', 'Add a changelog page')).issue
  // 'shop' has other open Issues: hold them off with a title nothing else shares, and settle them first
  expect(issue).not.toBeNull()
  const id = issue as string
  expect(await state(lab, id)).toMatchObject({ state: 'settling' })
  await script(triageScript, [
    {
      match: 'changelog',
      answer: { amend: null, after: [], kind: null, size: 'small', reason: 'nothing to wait for' },
    },
  ])
  const ran = await runLoop(lab, 'triage')
  expect(ran.error).toBeNull()
  expect(await state(lab, id)).toMatchObject({ state: 'queued' })
  // it asked once for this Issue: others are open in the repo, so its edges were not known by rule
  const mine = (await callsOf(lab, 'factory-triage')).filter(
    (call) => (call.input.issue as { id?: string } | undefined)?.id === id,
  )
  expect(mine).toHaveLength(1)

  // an account takes one new lead per poll, oldest queued Issue first: poll and admit until this one's turn comes
  const admittedIssues: string[] = []
  for (let round = 0; round < 12 && !admittedIssues.includes(id); round++) {
    expect((await lab.cli(['capacity', 'refresh'])).code).toBe(0)
    const admitted = AdmitAnswer.parse((await lab.cli(['capacity', 'admit'])).json)
    admittedIssues.push(...admitted.admitted.map((a) => a.issue))
  }
  expect(admittedIssues).toContain(id)
  expect(await state(lab, id)).toMatchObject({ state: 'working' })
})

const settledPayload = async (issue: string): Promise<Record<string, unknown> | undefined> => {
  const [row] = await lab.world.db
    .sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'settled' AND result = 'applied'`
  return row?.payload as Record<string, unknown> | undefined
}

const kindShown = async (issue: string): Promise<unknown> => {
  const shown = await lab.cli(['issue', 'show', issue])
  expect(shown.code).toBe(0)
  return (shown.json as { kind: unknown }).kind
}

test('an owner request with nothing open beside it still asks factory-triage, which refines its kind', async () => {
  const docs = (await signal('solo', 'Fix the typo in the install guide')).issue as string
  await script(triageScript, [
    {
      match: 'install guide',
      answer: { amend: null, after: [], kind: 'docs', size: 'small', reason: 'a documentation fix' },
    },
  ])
  const ran = await runLoop(lab, 'triage')
  expect(ran.summary).toContain('refined 1')
  expect(await state(lab, docs)).toMatchObject({ state: 'queued' })
  expect(
    (await callsOf(lab, 'factory-triage')).filter((c) => (c.input.issue as { id?: string })?.id === docs),
  ).toHaveLength(1)
  expect(await settledPayload(docs)).toEqual({ kind: 'docs', size: 'small' })
  expect(await kindShown(docs)).toBe('docs')
  const open = await lab.world.db.sql`SELECT kind FROM factory.issue_events WHERE issue_id = ${docs} AND kind = 'filed'`
  expect(open).toHaveLength(1)

  // a bug report, answered bug
  const bug = (await signal('solo', 'The export crashes on empty input')).issue as string
  await script(triageScript, [
    { match: 'crashes', answer: { amend: null, after: [], kind: 'bug', size: null, reason: 'a crash' } },
  ])
  await runLoop(lab, 'triage')
  expect(await settledPayload(bug)).toEqual({ kind: 'bug' })
  expect(await kindShown(bug)).toBe('bug')
})

test('triage flags a new public surface checkpoint: spec in the settled event; an answer without it flags nothing', async () => {
  const route = (await signal('solo', 'Add a public webhook route for deploy events')).issue as string
  await script(triageScript, [
    {
      match: 'webhook route',
      answer: { amend: null, after: [], kind: null, size: 'medium', checkpoint: 'spec', reason: 'a new API route' },
    },
  ])
  expect((await runLoop(lab, 'triage')).summary).toContain('flagged 1')
  expect(await settledPayload(route)).toEqual({ checkpoint: 'spec', size: 'medium' })

  const plain = (await signal('solo', 'Rename a local variable in the parser')).issue as string
  await script(triageScript, [
    { match: 'rename a local', answer: { amend: null, after: [], kind: null, size: 'small', reason: 'local' } },
  ])
  expect((await runLoop(lab, 'triage')).summary).toContain('flagged 0')
  expect(await settledPayload(plain)).toEqual({ size: 'small' })
})

test('a null, an incident or an unchanged kind answer leaves the kind as filed', async () => {
  const issues: string[] = []
  for (const [repo, title] of [
    ['solo', 'Add a status badge'],
    ['solo', 'Add a footer link'],
    ['solo', 'Add a sitemap'],
  ] as const) {
    issues.push((await signal(repo, title)).issue as string)
  }
  const answer = (kind: string | null) => ({ amend: null, after: [], kind, size: null, reason: 'x' })
  await script(triageScript, [
    { match: 'badge', answer: answer(null) },
    { match: 'footer', answer: answer('incident') },
    { match: 'sitemap', answer: answer('feature') },
  ])
  await runLoop(lab, 'triage')
  for (const issue of issues) {
    expect(await state(lab, issue)).toMatchObject({ state: 'queued' })
    expect(await settledPayload(issue)).toEqual({})
    expect(await kindShown(issue)).toBe('feature')
  }
})

test('triage names edges: the Issue waits for the Issue it was shown, and a refused answer leaves it settling until the steward settles it', async () => {
  const blocker = (await signal('app', 'Replace the session store entirely')).issue as string
  await runLoop(lab, 'triage')
  const waits = (await signal('app', `Add session expiry to the new store, after ${blocker}`)).issue as string
  await script(triageScript, [
    {
      match: 'session expiry',
      answer: { amend: null, after: [blocker], kind: null, size: 'medium', reason: 'builds on the store' },
    },
  ])
  const ran = await runLoop(lab, 'triage')
  expect(ran.summary).toContain('chained 1')
  expect(await state(lab, waits)).toMatchObject({ state: 'queued' })
  const edges = await lab.world.db.sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${waits}`
  expect(edges.map((e: { after_issue: string }) => e.after_issue)).toEqual([blocker])
  const inferred = await lab.world.db.sql`SELECT inferred_by FROM factory.planning_edges WHERE issue_id = ${waits}`
  expect(inferred[0]?.inferred_by).toBe('triage: builds on the store')

  // an answer that names an Issue it was not shown is refused
  const stuck = (await signal('app', 'Document the retry policy')).issue as string
  await script(triageScript, [
    {
      match: 'retry policy',
      answer: { amend: null, after: ['issue_9999'], kind: null, size: null, reason: 'a guess' },
    },
  ])
  const refused = await runLoop(lab, 'triage')
  expect(refused.summary).toContain('refused 1')
  expect(await state(lab, stuck)).toMatchObject({ state: 'settling' })
  // a second pass inside the retry wait does not ask again
  const asked = (await callsOf(lab, 'factory-triage')).length
  await runLoop(lab, 'triage')
  expect((await callsOf(lab, 'factory-triage')).length).toBe(asked)
  // past the timeout the steward settles it with no edges
  await Bun.sleep(2100)
  const steward = await runLoop(lab, 'steward')
  expect(steward.summary).toContain('settled')
  expect(await state(lab, stuck)).toMatchObject({ state: 'queued' })
  expect(await settledPayload(stuck)).toEqual({})
}, 40_000)

/** Past the retry window of the failed calls of an Issue, as if the wait had run. */
const ageCalls = (issue: string) =>
  lab.world.db.sql`UPDATE factory.loop_calls
    SET claimed_at = claimed_at - interval '20 minutes', lease_until = lease_until - interval '20 minutes',
        finished_at = finished_at - interval '20 minutes'
    WHERE issue_id = ${issue}`

test('a triage call that fails, or answers unavailable, settles nothing: the Issue stays settling and is asked again', async () => {
  const blocker = (await signal('app', 'Replace the audit trail store entirely')).issue as string
  await runLoop(lab, 'triage')
  const waits = (await signal('app', `Add audit trail export to the new store, after ${blocker}`)).issue as string
  const calls = async () => await lab.world.db.sql`SELECT 1 FROM factory.loop_calls WHERE issue_id = ${waits}`
  const outcomes = async () =>
    (await lab.world.db.sql`SELECT outcome FROM factory.loop_calls WHERE issue_id = ${waits} ORDER BY round`).map(
      (row: { outcome: string }) => row.outcome,
    )

  // the run fails
  await script(triageScript, [{ match: 'audit trail export', fail: true }])
  const failed = await runLoop(lab, 'triage')
  expect(failed.summary).toContain('asked 1')
  expect(await state(lab, waits)).toMatchObject({ state: 'settling' })
  expect(await outcomes()).toEqual(['failed'])
  await runLoop(lab, 'triage')
  expect(await calls()).toHaveLength(1)

  // agw answers the empty answer with its reason: unavailable
  await ageCalls(waits)
  await script(triageScript, [
    {
      match: 'audit trail export',
      answer: { amend: null, after: [], kind: null, size: null, reason: 'triage unavailable: timeout' },
    },
  ])
  await runLoop(lab, 'triage')
  expect(await calls()).toHaveLength(2)
  expect(await state(lab, waits)).toMatchObject({ state: 'settling' })
  expect(await outcomes()).toEqual(['failed', 'failed'])

  // the next round has the model back: its edges are applied
  await ageCalls(waits)
  await script(triageScript, [
    {
      match: 'audit trail export',
      answer: { amend: null, after: [blocker], kind: null, size: null, reason: 'builds on the store' },
    },
  ])
  const answered = await runLoop(lab, 'triage')
  expect(answered.summary).toContain('chained 1')
  expect(await outcomes()).toEqual(['failed', 'failed', 'answered'])
  const edges = await lab.world.db.sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${waits}`
  expect(edges.map((e: { after_issue: string }) => e.after_issue)).toEqual([blocker])
}, 40_000)

test('triage stops naming edges once its own were mostly not needed: the Issue settles with none and the drop is counted', async () => {
  // twelve pairs that shipped disjoint files behind an edge triage had inferred: the kind is mostly not needed
  const sql = lab.world.db.sql
  for (let n = 0; n < 12; n++) {
    const issue = `issue_${8000 + 2 * n}`
    const after = `issue_${8001 + 2 * n}`
    for (const id of [issue, after]) {
      await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'history', 'closed', 'done', 2)`
      const payload = JSON.stringify({
        commits: [],
        landedAt: null,
        mergedAt: null,
        deploys: true,
        paths: [`history/${id}.ts`],
      })
      await sql`INSERT INTO factory.quality_evidence (id, issue_id, attempt, source_key, kind, at, payload)
        VALUES (${`evidence-${id}`}, ${id}, 1, ${`ship-${id}`}, 'commits', now(), ${payload}::text::jsonb)`
    }
    await sql`INSERT INTO factory.planning_edges (issue_id, after_issue, created_at, satisfied_at, inferred_by)
      VALUES (${issue}, ${after}, now(), now(), 'triage: guessed a shared file')`
  }
  const blocker = (await signal('app', 'Rework the cache layer')).issue as string
  await runLoop(lab, 'triage')
  const waits = (await signal('app', `Add cache warmup, after ${blocker}`)).issue as string
  await script(triageScript, [
    {
      match: 'cache warmup',
      answer: { amend: null, after: [blocker], kind: null, size: 'small', reason: 'builds on the cache' },
    },
  ])
  const ran = await runLoop(lab, 'triage')
  expect(ran.error).toBeNull()
  expect(ran.summary).toContain('chained 0')
  expect(ran.summary).toContain('dropped 1')
  expect(await state(lab, waits)).toMatchObject({ state: 'queued' })
  const edges = await sql`SELECT after_issue FROM factory.planning_edges WHERE issue_id = ${waits}`
  expect(edges).toEqual([])
})
