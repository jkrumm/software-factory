// scans: apps/server/src
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ArtifactDetail,
  ArtifactReply,
  AskRaised,
  DecisionList,
  DecisionReply,
  DecisionView,
  ErrandList,
  ErrandReply,
  NeedsModel,
  PassReply,
} from '@software-factory/contract'
import { postgresCheckpointStore } from '../../../apps/server/src/adapters/postgres/checkpoint-store.ts'
import { postgresUnitOfWork } from '../../../apps/server/src/adapters/postgres/unit-of-work.ts'
import { ok as okResult } from '../../../apps/server/src/kernel/result.ts'
import { admitted, fileIssue, tick } from '../flow.ts'
import { factory, mustRoute, type ServerProcess, type World } from '../harness.ts'
import { type Lab, startLab } from '../planning/lab.ts'

/**
 * Where the factory stops for a person, against the real server process and Postgres with the fake agw and a
 * fake ntfy: the lead's verbs and the owner's, as the generated CLI sends them. An Issue is brought to `working` the way the
 * factory does it: filed with `issue new`, settled and admitted through planning and capacity, its lead started by the leads' loop.
 */
let lab: Lab
let world: World
let server: ServerProcess
let dir: string
let issues = 0

const PROJECTS = ['spec', 'long', 'owner', 'yours', 'default', 'refused', 'amend', 'errand', 'annotate'].map(
  (name) => `example-${name}`,
)

interface Published {
  title: string | null
  click: string | null
  tags: string | null
  authorization: string | null
  body: string
}
const published: Published[] = []
const cleared: string[] = []
let ntfy: ReturnType<typeof Bun.serve>

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-checkpoints-')
  ntfy = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      if (request.method === 'PUT') {
        cleared.push(new URL(request.url).pathname)
        return new Response('ok')
      }
      published.push({
        title: request.headers.get('title'),
        click: request.headers.get('click'),
        tags: request.headers.get('tags'),
        authorization: request.headers.get('authorization'),
        body: await request.text(),
      })
      return new Response('ok')
    },
  })
  // Pages wait from 23:00 to 07:00 local, so the server's zone puts the run's hour at noon (`Etc/GMT-3` is UTC+3).
  const offset = 12 - new Date().getUTCHours()
  lab = await startLab({
    leads: true,
    repos: Object.fromEntries(PROJECTS.map((name) => [name, { project: `apiVersion: factory/v2\nname: ${name}\n` }])),
    env: {
      FACTORY_DATA_DIR: join(dir, 'data'),
      FACTORY_NTFY_URL: `http://127.0.0.1:${ntfy.port}`,
      FACTORY_NTFY_TOPIC: 'factory',
      NTFY_TOKEN: 'scenario-token',
      FACTORY_CONSOLE_URL: 'https://console.example.test',
      TZ: `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`,
    },
  })
  world = lab.world
  server = lab.server
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
  await ntfy.stop(true)
  await rm(dir, { recursive: true, force: true })
})

/** An Issue with its lead working (attempt 1). */
async function workingIssue(repo: string): Promise<string> {
  const issue = await fileIssue(lab, { repo, title: `scenario issue ${++issues}` })
  await admitted(lab, issue)
  await tick(lab)
  return issue
}

/** An Errand pages only while an Issue of a building plan waits for it: the scenario sets that fact in its own table. */
const inBuildingPlan = (issue: string) =>
  world.db.sql`UPDATE factory.issues SET plan = 'example-errand/build' WHERE id = ${issue}`

/** Runs `factory <args>` against the server; the JSON a success printed, or the exit code and the error. */
async function cli(...args: string[]) {
  const run = await factory(world, [...args, '--format', 'json'], { FACTORY_URL: server.url })
  return { ...run, json: run.out.trim() ? (JSON.parse(run.out) as unknown) : null }
}

const body = (value: unknown): string[] => ['--body', JSON.stringify(value)]

async function ok<T>(parse: (json: unknown) => T, ...args: string[]): Promise<T> {
  const run = await cli(...args)
  if (run.code !== 0) throw new Error(`factory ${args.join(' ')} exited ${run.code}: ${run.err}`)
  return parse(run.json)
}

const pass = async () => PassReply.parse(await mustRoute(server, 'POST', '/v1/checkpoints/pass'))
const pages = async () => {
  const stores = postgresUnitOfWork(world.db.sql, (tx) => ({ checkpoints: postgresCheckpointStore(tx) }))
  const listed = await stores.run(async ({ checkpoints }) => okResult(await checkpoints.pages(500)))
  if (!listed.ok) throw new Error(listed.error.kind)
  return listed.value
}
const decisionPages = () => published.filter((p) => p.tags === 'decision')

const FORM = (question: string, patch: Record<string, unknown> = {}) => ({
  attempt: 1,
  class: 'direction',
  hold: 'this test answers it',
  whyYours: 'What the server logs is what its users can ask support about.',
  question,
  recommendation: 'pino',
  checked: 'Read the package sizes and the Bun notes.',
  options: [
    { label: 'pino', leadsTo: 'JSON lines on stdout', reversible: true, cost: 'one dependency, fast' },
    { label: 'winston', leadsTo: 'transports to files', reversible: true, cost: 'heavier, more transports' },
  ],
  noAnswer: { consequence: 'The lead logs with console until someone answers.' },
  ...patch,
})

test("a lead's Spec is its plan: no wait, no page; the owner's comment and verdict reach the lead as notes, once", async () => {
  const issueId = await workingIssue('example-spec')
  const submitted = await ok(
    (json) => ArtifactReply.parse(json),
    'artifact',
    'submit',
    issueId,
    ...body({
      attempt: 1,
      kind: 'spec',
      title: 'The queue spec',
      content: '# Queue\n\n## Build\n\nWe keep the queue in Postgres.\n\n## Decided\n\nPostgres: it is there.',
    }),
  )
  expect(submitted).toMatchObject({ result: 'applied', issue: null })
  expect(submitted.next).toContain('Recorded as your plan')
  const artifactId = submitted.artifact.id
  const notes = async () =>
    (
      await world.db.sql`SELECT payload->>'text' AS text FROM factory.issue_events
        WHERE issue_id = ${issueId} AND kind = 'noted' AND result = 'applied' ORDER BY version`
    ).map((row: { text: string }) => row.text)

  await ok(
    (json) => ArtifactReply.parse(json),
    'artifact',
    'annotate',
    artifactId,
    ...body({ quote: 'keep the queue in Postgres', path: 'Queue', comment: 'Name the lock.' }),
  )
  expect(await notes()).toEqual([expect.stringContaining('Name the lock.')])
  const passed = await pass()
  expect(passed.specs).toEqual([])
  expect(passed.pages.sent.filter((page) => page.includes('page:review'))).toEqual([])
  const needs = await ok((json) => NeedsModel.parse(json), 'read', 'needs')
  expect(needs.items.filter((item) => item.id === artifactId)).toEqual([])

  const verdict = await ok(
    (json) => ArtifactReply.parse(json),
    'artifact',
    'verdict',
    artifactId,
    ...body({ verdict: 'with_notes', note: 'Good, but name the lock.' }),
  )
  // the plan has no wait to end: the verdict reaches the lead as a note, the Issue works on
  expect(verdict).toMatchObject({ result: 'applied', verdict: { verdict: 'looks_good' }, issue: null })
  // With notes is retired: it was stored as Looks good, and the lead is told to apply the note and the open comment.
  const noted = await notes()
  expect(noted).toHaveLength(2)
  expect(noted[1]).toContain('Looks good. Read it with: factory artifact show')
  expect(noted[1]).toContain('Good, but name the lock.')
  expect(noted[1]).toContain('Apply his open comment')
  expect(noted[1]).toContain('Name the lock.')

  // The verdict again, and another on the same revision: the first stands, and nothing reaches the lead twice.
  for (const again of [{ verdict: 'with_notes', note: 'Good, but name the lock.' }, { verdict: 'looks_good' }]) {
    const replay = await ok((json) => ArtifactReply.parse(json), 'artifact', 'verdict', artifactId, ...body(again))
    expect(replay).toMatchObject({ result: 'replayed', verdict: { verdict: 'looks_good' }, issue: { effects: [] } })
  }

  const shown = await ok((json) => ArtifactDetail.parse(json), 'artifact', 'show', artifactId)
  expect(shown.verdicts).toMatchObject([{ revision: 1, verdict: 'looks_good' }])
  expect(shown.annotations).toHaveLength(1)
  expect(shown.unanchored).toEqual([])
})

test('a Decision no one settles reaches the owner: paged once, with a deep link, however often the pass runs', async () => {
  const issueId = await workingIssue('example-owner')
  const asked = await ok(
    (json) => AskRaised.parse(json),
    'issue',
    'ask',
    issueId,
    ...body(FORM('Which retention for the audit log rows?')),
  )
  const id = asked.decision.id

  const first = await pass()
  expect(first.decisions).toEqual([{ decision: id, status: 'open', settledBy: null }])
  expect(first.pages.sent).toEqual([`page:decision:${id}`])
  expect(decisionPages()).toHaveLength(1)
  expect(decisionPages()[0]).toMatchObject({
    title: 'Decision',
    click: `https://console.example.test/yours?item=${id}`,
    authorization: 'Bearer scenario-token',
  })
  expect(decisionPages()[0]?.body).toBe(
    'Issue 2 (example-owner) asks: “Which retention for the audit log rows?”\n1. “pino”\n2. “winston”',
  )
  for (let i = 0; i < 3; i++) await pass()
  expect(decisionPages()).toHaveLength(1)

  const answered = await ok((json) => DecisionReply.parse(json), 'decision', 'answer', id, 'winston')
  expect(answered).toMatchObject({
    decision: { status: 'answered', settledBy: 'owner', answer: 'winston' },
    issue: { state: 'working' },
  })
  expect(answered.issue?.effects.map((e) => e.kind)).toEqual(['note_lead'])
  const again = await cli('decision', 'answer', id, 'pino')
  expect(again.code).toBe(5)
  expect(again.err).toContain('already_answered')

  const ledger = await ok((json) => DecisionList.parse(json).decisions, 'decision', 'list', '--status', 'answered')
  expect(ledger.map((d) => d.id)).toEqual([id])
  expect(ledger[0]?.path.map((s) => [s.step, s.outcome])).toEqual([['owner', 'open']])
})

test('an ask with no class, own_surface or owner_fact is answered "decide it yourself": exit 0, nothing stored, no page', async () => {
  const issueId = await workingIssue('example-yours')
  const decisions = () => ok((json) => DecisionList.parse(json).decisions, 'decision', 'list')
  const before = (await decisions()).length
  const { class: _gone, ...without } = FORM('Which retention for the access log rows?')
  for (const form of [without, { ...without, class: 'own_surface' }, { ...without, class: 'owner_fact' }]) {
    const run = await cli('issue', 'ask', issueId, ...body(form))
    expect(run.code).toBe(0)
    expect(run.json).toEqual({ decision: null, yours: true, say: expect.stringContaining('Revert: <how>') })
  }
  await pass()
  expect(await decisions()).toHaveLength(before)
  const events = await world.db.sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'asked'`
  expect(events).toHaveLength(0)
  expect(decisionPages()).toHaveLength(1)
})

test('a Decision is answered by its default after the wait, when the option is reversible; no page', async () => {
  const issueId = await workingIssue('example-default')
  const asked = await ok(
    (json) => AskRaised.parse(json),
    'issue',
    'ask',
    issueId,
    ...body(
      FORM('Which cache ttl for the sessions?', {
        recommendation: 'five minutes',
        options: [
          { label: 'five minutes', leadsTo: 'what follows from it', reversible: true, cost: 'more refreshes' },
          { label: 'one hour', leadsTo: 'what follows from it', reversible: true, cost: 'stale sessions' },
        ],
        noAnswer: { consequence: 'Sessions use five minutes.', default: 'five minutes', waitMinutes: 30 },
      }),
    ),
  )
  const id = asked.decision.id
  expect(asked.decision.defaultAt).not.toBeNull()
  expect((await pass()).decisions).toEqual([{ decision: id, status: 'open', settledBy: null }])

  // Time passes: the Decision was asked 31 minutes ago (the scenario moves the fact in its own table).
  await world.db.sql`UPDATE factory.decisions SET asked_at = asked_at - interval '31 minutes' WHERE id = ${id}`
  expect((await pass()).decisions).toEqual([{ decision: id, status: 'answered', settledBy: 'default' }])
  const shown = await ok((json) => DecisionView.parse(json), 'decision', 'show', id)
  expect(shown).toMatchObject({ answer: 'five minutes', settledBy: 'default' })
  expect(shown.path.map((s) => [s.step, s.outcome])).toEqual([['default', 'answered']])
  expect(decisionPages()).toHaveLength(1)
})

test('a Decision missing a field is refused with the field named, and nothing is stored', async () => {
  const issueId = await workingIssue('example-refused')
  const before = (await ok((json) => DecisionList.parse(json).decisions, 'decision', 'list')).length
  const { recommendation: _gone, ...without } = FORM('Which formatter?')
  const refused = await cli('issue', 'ask', issueId, ...body(without))
  expect(refused.code).toBe(2)
  expect(refused.err).toContain('missing_field')
  expect(refused.err).toContain('recommendation')
  expect(refused.err).toContain('Nothing was raised: ask again with every field')
  const unreversible = await cli(
    'issue',
    'ask',
    issueId,
    ...body(
      FORM('Which formatter?', {
        options: [
          { label: 'pino', leadsTo: 'what follows from it', cost: 'x' },
          { label: 'winston', leadsTo: 'what follows from it', reversible: false, cost: 'y' },
        ],
      }),
    ),
  )
  expect(unreversible.err).toContain('options[0].reversible')
  expect((await ok((json) => DecisionList.parse(json).decisions, 'decision', 'list')).length).toBe(before)
})

test('an Errand raised by the lead and done by the owner: paged once, and the lead hears it as its next turn', async () => {
  const issueId = await workingIssue('example-errand')
  const raised = await ok(
    (json) => ErrandReply.parse(json),
    'errand',
    'raise',
    issueId,
    ...body({
      attempt: 1,
      summary: 'Approve the App Store build in the portal',
      detail: 'Release > Build 42 > Approve',
      need: 'hands',
      host: 'portal',
      tried: 'looked for an API route: none',
    }),
  )
  expect(raised).toMatchObject({ result: 'applied', issue: { state: 'waiting', waitReason: 'errand' } })
  const open = await ok((json) => ErrandList.parse(json).errands, 'errand', 'list', '--open', 'yes')
  expect(open.map((e) => e.id)).toEqual([raised.errand.id])

  // held by the screen until the pass lets it through, then paged in the same pass
  await inBuildingPlan(issueId)
  const passed = await pass()
  expect(passed.errands).toEqual([{ errand: raised.errand.id, outcome: 'reached_owner' }])
  expect(passed.pages.sent).toEqual([`page:errand:${raised.errand.id}`])
  expect(published.filter((p) => p.tags === 'errand')).toHaveLength(1)

  const done = await ok(
    (json) => ErrandReply.parse(json),
    'errand',
    'done',
    raised.errand.id,
    ...body({ note: 'approved' }),
  )
  expect(done).toMatchObject({ result: 'applied', errand: { doneNote: 'approved' }, issue: { state: 'working' } })
  expect(done.issue?.effects.map((e) => e.kind)).toEqual(['note_lead'])
  const again = await ok((json) => ErrandReply.parse(json), 'errand', 'done', raised.errand.id, ...body({}))
  expect(again).toMatchObject({ result: 'replayed', issue: { effects: [] } })
  expect(await ok((json) => ErrandList.parse(json).errands, 'errand', 'list', '--open', 'yes')).toEqual([])
})

test('two Issues of a repo raise the same need: one Errand, one page, and his one answer ends both waits', async () => {
  const first = await workingIssue('example-errand')
  const second = await workingIssue('example-errand')
  const raise = (issue: string, extra: Record<string, unknown>) =>
    ok(
      (json) => ErrandReply.parse(json),
      'errand',
      'raise',
      issue,
      ...body({ attempt: 1, need: 'hands', host: 'portal', tried: 'looked for an API route: none', ...extra }),
    )
  const raised = await raise(first, { summary: 'Set the census contact in the portal', needKey: 'census-contact' })
  expect(raised.result).toBe('applied')
  // another wording, the lead's own name for the need
  const joined = await raise(second, {
    summary: 'The census poller needs a contact address',
    needKey: 'census-contact',
  })
  expect(joined).toMatchObject({
    result: 'joined',
    errand: { id: raised.errand.id },
    issue: { state: 'waiting', waitReason: 'errand' },
  })
  expect(await ok((json) => ErrandList.parse(json).errands, 'errand', 'list', '--open', 'yes')).toHaveLength(1)

  await inBuildingPlan(first)
  const passed = await pass()
  expect(passed.pages.sent).toEqual([`page:errand:${raised.errand.id}`])
  const needs = await ok((json) => NeedsModel.parse(json), 'read', 'needs')
  expect(needs.items.filter((item) => item.kind === 'errand')).toMatchObject([
    { id: raised.errand.id, joined: 1, joinedIssues: [second] },
  ])

  const done = await ok((json) => ErrandReply.parse(json), 'errand', 'done', raised.errand.id, ...body({ note: 'set' }))
  expect(done).toMatchObject({ result: 'applied', issue: { state: 'working' } })
  const shown = await Promise.all(
    [first, second].map(async (id) => (await cli('issue', 'show', id)).json as { state: string }),
  )
  expect(shown.map((issue) => issue.state)).toEqual(['working', 'working'])
  expect(await ok((json) => ErrandList.parse(json).errands, 'errand', 'list', '--open', 'yes')).toEqual([])
})

test('an annotation whose quote is gone lands in Unanchored', async () => {
  const issueId = await workingIssue('example-annotate')
  const report = await ok(
    (json) => ArtifactReply.parse(json),
    'artifact',
    'submit',
    issueId,
    ...body({
      attempt: 1,
      kind: 'report',
      title: 'Notes',
      content: '# Notes\n\nWe keep the queue in Postgres. Retries are three.',
    }),
  )
  // A Report never waits.
  expect(report.issue).toBeNull()
  const id = report.artifact.id
  for (const [quote, comment] of [
    ['keep the queue in Postgres', 'why not Redis?'],
    ['Retries are three', 'make it five'],
  ] as const) {
    await ok(
      (json) => ArtifactReply.parse(json),
      'artifact',
      'annotate',
      id,
      ...body({ quote, comment, path: 'Notes' }),
    )
  }
  await ok(
    (json) => ArtifactReply.parse(json),
    'artifact',
    'revise',
    id,
    ...body({ content: '# Reworked\n\nWe keep the queue in Postgres.', note: 'cut the retries' }),
  )
  const shown = await ok((json) => ArtifactDetail.parse(json), 'artifact', 'show', id)
  expect(shown.revision).toBe(2)
  expect(shown.annotations.map((a) => a.quote)).toEqual(['keep the queue in Postgres'])
  expect(shown.unanchored.map((a) => [a.quote, a.comment, a.revision])).toEqual([
    ['Retries are three', 'make it five', 1],
  ])
  const first = await ok((json) => ArtifactDetail.parse(json), 'artifact', 'show', id, '--revision', '1')
  expect(first.unanchored).toEqual([])
})

test('a replayed outbox pages once: the same asks and passes again send nothing', async () => {
  const sentBefore = published.length
  const listed = await pages()
  expect(listed.map((p) => p.status)).toEqual(Array(listed.length).fill('sent'))
  expect(listed.filter((p) => p.kind === 'decision')).toHaveLength(1)

  // The same ask again (the lead retried) is the same Decision and plans no second page.
  const owned = (await ok((json) => DecisionList.parse(json).decisions, 'decision', 'list')).find(
    (d) => d.question === 'Which retention for the audit log rows?',
  )
  const replay = await ok(
    (json) => AskRaised.parse(json),
    'issue',
    'ask',
    owned?.issueId ?? '',
    ...body(FORM('Which retention for the audit log rows?')),
  )
  expect(replay).toMatchObject({ result: 'replayed', decision: { id: owned?.id } })
  for (let i = 0; i < 3; i++) expect((await pass()).pages).toEqual({ sent: [], failed: [] })
  expect(published).toHaveLength(sentBefore)
  expect((await pages()).length).toBe(listed.length)

  // One page per checkpoint that reached the owner: one Decision, two Errands (the second was joined by another Issue, which
  // paged nothing). Nothing the factory settled paged, and the lead's Spec, its plan, reached no one.
  expect(published.map((p) => p.tags).sort()).toEqual(['decision', 'errand', 'errand'])
  // what was answered by now left the line, each checkpoint once
  expect(cleared.length).toBeGreaterThan(0)
  expect(cleared).toEqual([...new Set(cleared)])
})

test('a Decision with no default reaches Needs you with its page, and is amended by a second ask on the open question', async () => {
  const issueId = await workingIssue('example-amend')
  const needs = () => ok((json) => NeedsModel.parse(json), 'read', 'needs')
  const asked = await ok(
    (json) => AskRaised.parse(json),
    'issue',
    'ask',
    issueId,
    ...body(FORM('Which backup window for the nightly dump?')),
  )
  const id = asked.decision.id
  expect(asked).toMatchObject({ result: 'applied', decision: { judge: null } })
  expect((await needs()).items.filter((item) => item.id === id)).toEqual([])

  await pass()
  expect((await needs()).items.find((item) => item.id === id)).toMatchObject({ kind: 'decision', judge: null })

  const amended = await ok(
    (json) => AskRaised.parse(json),
    'issue',
    'ask',
    issueId,
    ...body(FORM('Which backup window, 02:00 or 04:00, for the nightly dump?', { recommendation: 'winston' })),
  )
  expect(amended).toMatchObject({ result: 'amended', decision: { id, recommendation: 'winston' } })
  expect((await needs()).items.filter((item) => item.id === id)).toEqual([])
  const same = await ok(
    (json) => AskRaised.parse(json),
    'issue',
    'ask',
    issueId,
    ...body(FORM('Which backup window, 02:00 or 04:00, for the nightly dump?', { recommendation: 'winston' })),
  )
  expect(same.result).toBe('replayed')
  await pass()
  expect((await needs()).items.find((item) => item.id === id)).toMatchObject({ kind: 'decision' })
  await ok((json) => DecisionReply.parse(json), 'decision', 'answer', id, 'pino')
  const next = await ok(
    (json) => AskRaised.parse(json),
    'issue',
    'ask',
    issueId,
    ...body(FORM('Which retention for the dump files?')),
  )
  expect(next.result).toBe('applied')
  expect(next.decision.id).not.toBe(id)
})

test('no Decision asks agw: only the Errand screen called it', async () => {
  const calls = (await world.calls()).filter((call) => call.tool === 'agw')
  expect(calls.map((call) => call.args[0])).toEqual(['factory-errand', 'factory-errand'])
})

test('a long note and many open comments still reach the lead as one line: the pointer, a clipped note, six clipped comments', async () => {
  const issueId = await workingIssue('example-long')
  const submitted = await ok(
    (json) => ArtifactReply.parse(json),
    'artifact',
    'submit',
    issueId,
    ...body({
      attempt: 1,
      kind: 'spec',
      title: 'The long spec',
      content: '# Long\n\n## Build\n\nWe keep the queue in Postgres.\n\n## Decided\n\nPostgres: it is there.',
    }),
  )
  for (let n = 0; n < 8; n++) {
    await ok(
      (json) => ArtifactReply.parse(json),
      'artifact',
      'annotate',
      submitted.artifact.id,
      ...body({ quote: 'keep the queue in Postgres', path: 'Long', comment: `Comment ${n}: ${'x'.repeat(600)}` }),
    )
  }
  await ok(
    (json) => ArtifactReply.parse(json),
    'artifact',
    'verdict',
    submitted.artifact.id,
    ...body({ verdict: 'looks_good', note: `Start: ${'n'.repeat(3900)}` }),
  )
  const noted: { text: string }[] = await world.db.sql`
    SELECT payload->>'text' AS text FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'noted' ORDER BY at DESC LIMIT 1`
  const text = noted[0]?.text ?? ''
  expect(text).toContain(`factory artifact show ${submitted.artifact.id}`)
  expect(text).toContain('Apply his 8 open comments')
  expect(text).toContain('Comment 5:')
  expect(text).not.toContain('Comment 6:')
  expect(text.length).toBeLessThan(3900)
})
