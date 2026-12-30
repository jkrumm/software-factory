import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test'
import { type Question, ReadIssueDetail, ThreadView, YoursModel } from '@software-factory/contract'
import { admitted, must, tick } from '../flow.ts'
import { bearer } from '../harness.ts'
import type { LeadsWorld } from '../leads/support.ts'
import { commit, projectMake, scriptReview, ship, startQualityWorld, until } from '../quality/support.ts'

setDefaultTimeout(240_000)

/**
 * `GET /v1/issues/:id` with real data: an Issue filed by a signal and amended by a second, a note the lead was told, a
 * Decision the owner answered, a Spec with a verdict, a ship with its commits and a watch that passed. The read token reads the
 * same Issue once its repo is a work repo.
 */
let lw: LeadsWorld
let issue = ''
let sha = ''
let old = ''
/** what was with the owner while the Decision was open */
let whileAsked: ReadIssueDetail['atOwner'] | undefined
let askedId = ''
/** what the chat that ordered the Issue and Yours give of the question, while it is open and once answered */
let inChat: Question[] = []
let inYours: (Question | undefined)[] = []
let afterwards: { chat: Question[]; yours: number } | undefined

const body = (value: unknown): string[] => ['--body', JSON.stringify(value)]
const json = async (args: string[]) =>
  (await must(lw, [...args, '--format', 'json'])).json as { decision: { id: string }; artifact: { id: string } }

const detail = async (as: 'owner' | 'read' = 'owner') => {
  const response = await fetch(`${lw.server.url}/v1/issues/${issue}`, { headers: bearer(as) })
  if (response.status !== 200) throw new Error(`answered ${response.status}: ${await response.text()}`)
  return ReadIssueDetail.parse(await response.json())
}

beforeAll(async () => {
  lw = await startQualityWorld(
    { FACTORY_WATCH_WINDOW_MS: '1500', FACTORY_THREADS: 'example' },
    { project: projectMake(1) },
  )
  await scriptReview(lw.world, 'covered')
  const signal = async (title: string, text: string) =>
    (await (
      await fetch(`${lw.server.url}/signals`, {
        method: 'POST',
        headers: { ...bearer(), 'content-type': 'application/json' },
        body: JSON.stringify({ from: 'owner:hermes', repo: 'example', title, text }),
      })
    ).json()) as { outcome: string; issue: string }
  const first = await signal('The login page crashes on submit', 'it is a 500')
  expect(first.outcome).toBe('filed')
  issue = first.issue
  expect((await signal('The login page still crashes on submit', 'from /session')).outcome).toBe('amended')

  // a commit from before the lead starts: the first call of 'ship-1' is refused with it
  old = await commit(lw, 'src/old.ts', 'export const old = 1\n', 'feat: old')
  await admitted(lw, issue)
  await tick(lw)
  await until('the lead to work', async () => (await detail()).state === 'working')
  await lw.note(issue, 'use the staging database, not production')
  await tick(lw)

  const asked = await json([
    'issue',
    'ask',
    issue,
    ...body({
      attempt: 1,
      class: 'direction',
      hold: 'this test answers it',
      whyYours: 'What the product does for its users is his to say.',
      question: 'Which logging library?',
      recommendation: 'pino',
      checked: 'Read the sizes.',
      options: [
        { label: 'pino', leadsTo: 'what follows from it', reversible: true, cost: 'small' },
        { label: 'winston', leadsTo: 'what follows from it', reversible: true, cost: 'large' },
      ],
      noAnswer: { consequence: 'console until answered' },
    }),
  ])
  // a note taken while the Issue waits is typed with the note_lead of the answer that ends the wait
  await lw.note(issue, 'keep the probe cheap')
  askedId = asked.decision.id
  await until('the Decision to be with the owner', async () => {
    await tick(lw)
    whileAsked = (await detail()).atOwner
    return whileAsked.decisions.length > 0
  })
  const get = async (path: string) => (await fetch(`${lw.server.url}${path}`, { headers: bearer() })).json()
  const made = (await (
    await fetch(`${lw.server.url}/v1/threads`, {
      method: 'POST',
      headers: { ...bearer(), 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'question-chat', text: 'fix the login page', product: 'example' }),
    })
  ).json()) as { thread: number | { thread: number } }
  const chat = typeof made.thread === 'number' ? made.thread : made.thread?.thread
  if (chat === undefined) throw new Error(`no chat: ${JSON.stringify(made)}`)
  await lw.world.db
    .sql`INSERT INTO factory.thread_acts (thread, act, target, at) VALUES (${chat}, 'issue.new', ${issue}, now())`
  const chatNow = async () => {
    return ThreadView.parse(await get(`/v1/threads/${chat}`)).questions
  }
  const yoursNow = async () => YoursModel.parse(await get('/v1/yours')).matters.filter((m) => m.ids.includes(askedId))
  inChat = await chatNow()
  inYours = (await yoursNow()).map((matter) => matter.question)
  await must(lw, ['decision', 'answer', asked.decision.id, 'winston'])
  await tick(lw)
  afterwards = { chat: await chatNow(), yours: (await yoursNow()).length }
  const submitted = await json([
    'artifact',
    'submit',
    issue,
    ...body({
      attempt: 1,
      kind: 'spec',
      title: 'The queue spec',
      content: '# Queue\n\n## Build\n\nPostgres.\n\n## Decided\n\nPostgres: it is there.',
    }),
  ])
  await must(lw, ['artifact', 'verdict', submitted.artifact.id, ...body({ verdict: 'looks_good' })])
  sha = await commit(lw, 'src/a.ts', 'export const a = 1\n', 'feat: a')
  expect((await ship(lw.world, lw.server, issue, { call: 'ship-1', commits: [old] })).code).toBe(5)
  const shipped = await ship(lw.world, lw.server, issue, { call: 'ship-1', commits: [sha] })
  expect(shipped.code).toBe(0)
  // 6 s on an idle host, past 30 s on CI (master red, run 43013487562, Issue 714): an event with a deadline, so a real hang still fails.
  await until('the watch to pass', async () => (await detail()).shipping[1]?.watch?.answer === 'passed', 120_000)
})

afterAll(async () => {
  await lw.stop()
})

test('triage: the signal that filed the Issue, then the one that amended it', async () => {
  const { triage } = await detail()
  expect(triage.map((t) => t.outcome)).toEqual(['filed', 'amended'])
  expect(triage[0]).toMatchObject({
    title: 'The login page crashes on submit',
    text: 'it is a 500',
    origin: 'you',
    trust: 'owner',
    kind: 'request',
  })
  expect(triage[1]?.text).toBe('from /session')
})

test('notes: the full text, with the lead it was typed to', async () => {
  const { notes } = await detail()
  const mine = notes.find((n) => n.text === 'use the staging database, not production')
  expect(notes).toHaveLength(2)
  expect(mine).toMatchObject({ session: expect.stringMatching(/^lead-\d+-1$/), delivered: true })
})

test('a note taken while the Issue waited is delivered by the note_lead of the event that ended the wait', async () => {
  const { notes } = await detail()
  expect(notes.find((n) => n.text === 'keep the probe cheap')).toMatchObject({
    session: expect.stringMatching(/^lead-\d+-1$/),
    delivered: true,
  })
})

test('asks: the Decision with its id, recommendation, status and who settled it', async () => {
  const { asks } = await detail()
  expect(asks).toHaveLength(1)
  expect(asks[0]).toMatchObject({
    id: expect.stringMatching(/^decision_/),
    question: 'Which logging library?',
    options: ['pino', 'winston'],
    recommendation: 'pino',
    checked: 'Read the sizes.',
    status: 'answered',
    answer: 'winston',
    settledBy: 'owner',
  })
  expect(asks[0]?.answeredAt).not.toBeNull()
})

test('at the owner: the open Decision while it is with him, nothing once he answered', async () => {
  expect(whileAsked).toMatchObject({ decisions: [askedId], questions: [{ id: askedId }], review: null })
  expect((await detail()).atOwner).toEqual({ decisions: [], questions: [], review: null })
})

test('one question in the chat that ordered it and in Yours, gone from both once answered', () => {
  expect(inChat).toMatchObject([{ id: askedId, matter: 'Which logging library?', proposed: 0 }])
  expect(inYours).toEqual(inChat)
  expect(afterwards).toEqual({ chat: [], yours: 0 })
})

test('the answer is typed to the lead that asked', async () => {
  const calls = await lw.world.calls()
  expect(calls.some((call) => call.tool === 'hc' && JSON.stringify(call).includes('winston'))).toBe(true)
})

test('artifacts: the Spec with its revisions and the owner’s verdict', async () => {
  const { artifacts } = await detail()
  expect(artifacts).toMatchObject([
    {
      id: expect.stringMatching(/^artifact_/),
      kind: 'spec',
      title: 'The queue spec',
      revisions: 1,
      verdict: 'looks_good',
    },
  ])
})

test('shipping: the accepted ship with its commits, review, and the watch that passed with its check', async () => {
  const { shipping, timeline } = await detail()
  expect(shipping.map((s) => s.result)).toEqual(['refused', 'accepted'])
  // the refused call shares its call id with the accepted one: it keeps what it reported and none of the other's evidence
  expect(shipping[0]).toMatchObject({
    detail: expect.stringContaining('older than this Issue'),
    commits: [old],
    review: { present: false, note: null },
    acceptance: null,
    watch: null,
    checks: [],
  })
  const one = shipping[1]
  expect(one).toMatchObject({
    attempt: 1,
    result: 'accepted',
    detail: null,
    commits: [sha],
    review: { present: true },
    watch: { windowMs: 1000, answer: 'passed' },
  })
  expect(one?.watch?.answeredAt).not.toBeNull()
  expect(one?.checks[0]).toMatchObject({ result: 'green', summary: 'All 2 checks passed.' })
  // every kind on the timeline reads as a sentence, never the bare kind
  for (const line of timeline) expect(line.text).not.toBe(line.kind)
})

test('the read token gets the shape of a work repo’s Issue and none of its words', async () => {
  await lw.world.db
    .sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES ('example', ${lw.repo}, 'defaults', '{}'::jsonb)
      ON CONFLICT (name) DO UPDATE SET source = 'defaults'`
  const red = await detail('read')
  expect(red.visible).toBe(true)
  const text = JSON.stringify(red)
  for (const word of [
    'login page',
    'a 500',
    'staging',
    'logging library',
    'winston',
    'pino',
    'queue spec',
    sha,
    'checks passed',
  ])
    expect(text).not.toContain(word)
  expect(red.triage.map((t) => t.outcome)).toEqual(['filed', 'amended'])
  expect(red.notes.length).toBeGreaterThan(0)
  expect(red.asks[0]).toMatchObject({ status: 'answered', settledBy: 'owner' })
  expect(red.artifacts[0]).toMatchObject({ revisions: 1, verdict: 'looks_good' })
  expect(red.shipping[1]).toMatchObject({ result: 'accepted', commits: [], watch: { answer: 'passed' } })
})
