import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { CHAT_MODEL } from './support/chat-model.ts'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Signal, ThreadsView, ThreadView } from '@software-factory/contract'
import { defaultProject } from '@software-factory/contract/project'
import type { TestCluster } from '@software-factory/tests/pg'
import { fileBlobStore } from '../src/adapters/blobs/filesystem.ts'
import { filePictureCopies } from '../src/adapters/blobs/picture-copies.ts'
import { postgresThreadStore } from '../src/adapters/postgres/thread-store.ts'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { createApp } from '../src/api/app.ts'
import type { CapacityApi } from '../src/api/capacity.ts'
import { setQueueState } from '../src/app/capacity-queue.ts'
import { queueNext } from '../src/app/queue-next.ts'
import { ruleFor } from '../src/api/policy.ts'
import { gitProjectSource } from '../src/adapters/planning/git-projects.ts'
import type { PlanningApi } from '../src/api/planning.ts'
import { planningPass } from '../src/app/planning-pass.ts'
import { projectStates } from '../src/app/planning-views.ts'
import type { SyncDeps } from '../src/app/planning-sync.ts'
import { type NewIssueDeps } from '../src/app/issue-new.ts'
import { recordIssueEvent } from '../src/app/issues.ts'
import { threads, type Threads } from '../src/app/threads.ts'
import { checkpointUses } from '../src/app/checkpoints-uses.ts'
import { raiseErrand } from '../src/app/checkpoints.ts'
import { envelopeOfRequest } from '../src/app/intake-envelope.ts'
import { composeIssues } from '../src/compose-issues.ts'
import { composeUow } from '../src/compose-store.ts'
import { noteText } from '../src/domains/leads/note.ts'
import { gate } from '../src/domains/intake/rules.ts'
import { rightsOf } from '../src/domains/threads/rights.ts'
import { type IssueId, systemIds } from '../src/kernel/ids.ts'
import { key } from '../src/kernel/keys.ts'
import { ok } from '../src/kernel/result.ts'
import { threadToken } from '../src/kernel/thread-token.ts'
import { readChatWork } from '../src/read/chat-work.ts'
import { ownerTouch } from '../src/read/kpis.ts'
import { readAgentPauses, readSetByYou } from '../src/read/set-by-you.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

const T0 = new Date('2026-12-25T10:00:00Z')
const TOKENS = { owner: 'owner-token-0000000001', agent: 'agent-token-000000000001' }
const READ_TOKENS = { ...TOKENS, read: 'read-token-0000000000001' }
const PRODUCTS = {
  products: [
    { name: 'Planning Poker', repos: ['poker'] },
    { name: 'Iris', repos: ['iris'] },
    { name: 'Mixed', repos: ['open-repo', 'day-job'] },
  ],
}

let db: TestCluster
let dir: string
let now = T0
let chats: Threads
let writes: Pick<NewIssueDeps, 'uow' | 'clock' | 'ids'>
let app: ReturnType<typeof createApp>
/** the app again, with more of it wired */
let wire: (more: Partial<Parameters<typeof createApp>[0]>) => void
let chat: number
let errandDeps: Parameters<typeof checkpointUses>[0]

beforeAll(async () => {
  db = await startMigratedCluster()
  dir = await mkdtemp(`${process.env.TMPDIR ?? '/tmp'}/thread-rights-`)
})
afterAll(async () => {
  await db.stop()
  await rm(dir, { recursive: true, force: true })
})

async function project(name: string, work = false) {
  await postgresPlanningStore(db.sql).saveProject({
    name,
    repo: `/src/${name}`,
    source: 'file',
    project: { ...defaultProject(name), work },
    projectSha: null,
    projectError: null,
    projectWarnings: [],
    plan: null,
    planSha: null,
    planError: null,
    planWarnings: [],
    branch: null,
    syncedAt: T0,
  })
}

async function stored(name: string, repo: string) {
  await project(name, true)
  const found = (await postgresPlanningStore(db.sql).projects()).find((p) => p.name === name)
  if (!found) throw new Error(`no project ${name}`)
  return { ...found, repo }
}

/** every call moves the clock, so what is said after a pause is later than it */
const clock = { now: () => (now = new Date(now.getTime() + 1_000)) }
const locate = async (repo: string) => ok(repo.startsWith('/') ? repo : `/src/${repo}`)

beforeEach(async () => {
  await resetMigrated(db.sql)
  for (const name of ['poker', 'iris', 'open-repo']) await project(name)
  await project('day-job', true)
  const uow = composeUow(db.sql)
  writes = { uow, clock, ids: systemIds }
  chats = threads({
    model: CHAT_MODEL,
    uow,
    clock,
    listed: ['planning-poker', 'iris'],
    productsFile: async () => PRODUCTS,
    locate,
    log: () => {},
  })
  const filing: NewIssueDeps = {
    ...writes,
    locate,
    roles: undefined as never,
    blobs: fileBlobStore(dir),
    copies: filePictureCopies(`${dir}/pictures`, []),
  }
  // every check still says the step is needed
  const checks = { run: async () => ({ exit: 1, output: '' }) }
  errandDeps = { ...writes, checks, blobs: fileBlobStore(dir) } as unknown as Parameters<typeof checkpointUses>[0]
  wire = (more) => {
    app = createApp({ ...options, ...more })
  }
  const options: Parameters<typeof createApp>[0] = {
    tokens: TOKENS,
    checkpoints: checkpointUses(errandDeps),
    health: { read: async () => ({ ok: true, reasons: [] }) as never },
    threads: chats,
    issues: composeIssues({
      writes: { ...writes, uow },
      filing,
      checkpoints: undefined as never,
      terminals: undefined as never,
    }),
    log: () => {},
  }
  wire({})
  const made = await chats.create({
    id: 'first',
    text: 'clean it up',
    product: 'planning-poker',
    products: [],
    author: 'owner',
  })
  if (!made.ok) throw new Error(made.error.kind)
  chat = made.value.thread.thread
})

/** A message of the owner in the chat, stored now. */
async function said(text: string): Promise<number> {
  const sent = await chats.send(chat, { id: `m-${text}`, text, author: 'owner' })
  if (!sent.ok) throw new Error(sent.error.kind)
  return sent.value.n
}

const post = (path: string, body: unknown, options: { message?: number; owner?: true; method?: string } = {}) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: options.method ?? 'POST',
      headers: {
        authorization: `Bearer ${options.owner ? TOKENS.owner : threadToken(TOKENS.owner, chat)}`,
        'content-type': 'application/json',
        ...(options.message === undefined ? {} : { 'x-factory-filer': `message=${options.message}` }),
      },
      body: JSON.stringify(body),
    }),
  )

async function filed(repo: string, title: string, options: { message?: number; owner?: true } = {}) {
  const response = await post('/issues', { repo, title, text: `do ${title}` }, options)
  expect(response.status).toBe(200)
  return (await response.json()) as { issue: IssueId; filed: boolean }
}

const notesOf = async (issue: IssueId) =>
  (await db.sql`
    SELECT actor, payload->>'text' AS text FROM factory.issue_events
    WHERE issue_id = ${issue} AND kind = 'noted' AND result = 'applied' ORDER BY version`) as {
    actor: string
    text: string
  }[]
const issueRow = async (issue: IssueId) =>
  ((await db.sql`SELECT state, origin, repo FROM factory.issues WHERE id = ${issue}`) as Record<string, string>[])[0]
const chatProducts = async () =>
  ((await db.sql`SELECT products FROM factory.threads WHERE thread = ${chat}`) as { products: string[] }[])[0]?.products

/** Records what the factory and the lead would, so the Issue has a working lead. */
async function started(issue: IssueId) {
  const events = [
    { kind: 'settled', payload: {}, actor: 'factory' },
    { kind: 'admitted', payload: {}, actor: 'factory' },
    { kind: 'lead_started', payload: { attempt: 1, terminal: 't' }, actor: 'factory' },
  ] as const
  for (const event of events) {
    const done = await recordIssueEvent(writes, { issueId: issue, key: key(event.kind, issue), event })
    expect(done.ok && done.value.result).toBe('applied')
  }
}

describe('the rule', () => {
  const repo = { repo: 'iris', known: true, product: 'iris' }

  test('an unknown repo is refused, a new product joins', () => {
    const unknown = { repo: 'nobody', known: false, product: 'nobody' }
    expect(rightsOf([repo, unknown], [])).toEqual({ allowed: false, repo: 'nobody' })
    expect(rightsOf([repo, repo], ['planning-poker'])).toEqual({ allowed: true, joins: ['iris'] })
    expect(rightsOf([repo], ['iris'])).toEqual({ allowed: true, joins: [] })
  })
})

describe('filing', () => {
  test('one message files three Issues, the same filing twice is one, and each holds his words whole', async () => {
    const text = `clean up all of it, ${'really all of it. '.repeat(400)}`
    const message = await said(text)
    const issues = []
    for (const title of ['one', 'two', 'three']) issues.push(await filed('poker', title, { message }))
    expect(new Set(issues.map((i) => i.issue)).size).toBe(3)
    const again = await filed('poker', 'one', { message })
    expect(again).toMatchObject({ issue: issues[0]?.issue, filed: false })
    const [first] = issues
    if (!first) throw new Error('none')
    expect(await issueRow(first.issue)).toMatchObject({ origin: 'you', state: 'settling' })
    const notes = await notesOf(first.issue)
    expect(notes.map((n) => n.actor)).toEqual([`thread:${chat}`, 'owner'])
    expect(notes[1]?.text).toBe(text)
  })

  test("its own idea is the factory's, on another product, which joins the chat as an act", async () => {
    const made = await filed('iris', 'an idea')
    expect(await issueRow(made.issue)).toMatchObject({ origin: 'factory' })
    expect((await notesOf(made.issue)).map((n) => n.actor)).toEqual([`thread:${chat}`])
    expect(await chatProducts()).toEqual(['planning-poker', 'iris'])
    const acts = await db.sql`SELECT act, target FROM factory.thread_acts ORDER BY id`
    expect(acts).toContainEqual({ act: 'thread.product', target: 'iris' })
    expect((await filed('iris', 'an idea')).filed).toBe(false)
  })

  test('a talk that files leaves its products empty, has no work, and keeps a line of what it did', async () => {
    const made = await chats.create({ id: 'talk', text: 'do that', product: null, products: [], author: 'owner' })
    if (!made.ok) throw new Error(made.error.kind)
    chat = made.value.thread.thread
    const { issue } = await filed('iris', 'from a talk', { message: made.value.messages[0]?.n ?? 0 })
    expect(await chatProducts()).toEqual([])
    expect([...(await db.sql`SELECT act, target FROM factory.thread_acts`)]).toEqual([
      { act: 'issue.new', target: issue },
    ])
    expect((await readChatWork(db.sql, [chat])).get(chat)).toEqual([])
  })

  test("the chat's `artifact new` records the document it wrote, which makes it the document's writer", async () => {
    const ids: string[] = []
    for (const title of ['Findings', 'More findings']) {
      const made = await post('/v1/artifacts', { repo: 'poker', title, content: `# ${title}` })
      expect(made.status).toBe(200)
      ids.push(((await made.json()) as { artifact: { id: string } }).artifact.id)
    }
    const acts = await db.sql`SELECT target FROM factory.thread_acts WHERE act = 'artifact.new' ORDER BY id`
    expect(acts.map((row: { target: string }) => row.target)).toEqual(ids)
    expect(await postgresThreadStore(db.sql).writerOf(ids[1] ?? '')).toBe(chat)
  })

  test('each artifact and collection write is an act with its id and title, two under one message as two', async () => {
    const message = await said('write it down')
    const idOfMade = async (path: string, body: object, field: 'artifact' | 'collection') => {
      const response = await post(path, body, { message })
      expect({ path, status: response.status }).toEqual({ path, status: 200 })
      return ((await response.json()) as Record<typeof field, { id: string }>)[field].id
    }
    const report = (title: string) => idOfMade('/v1/artifacts', { repo: 'poker', title, content: title }, 'artifact')
    const collection = (title: string, add: string[]) =>
      idOfMade('/v1/artifact-collections', { title, repo: 'poker', add, key: title }, 'collection')
    const first = await report('Findings')
    const second = await report('More findings')
    const set = await collection('Evidence', [first])
    const other = await collection('Other evidence', [second])
    const marked = await post(
      `/v1/artifacts/${first}/annotations`,
      { quote: 'Findings', comment: 'why?' },
      { owner: true },
    )
    expect(marked.status).toBe(200)
    const [annotation] = (await db.sql`SELECT id FROM factory.annotations`) as { id: string }[]
    const issue = (await filed('poker', 'linked', { owner: true })).issue

    const writes: [string, object, string][] = [
      [`/v1/artifacts/${first}/links`, { issue }, 'artifact.link'],
      [`/v1/artifacts/${first}/annotations/${annotation?.id}/reply`, { disposition: 'applied', note: 'x' }, ''],
      [`/v1/artifacts/${first}/revisions`, { content: 'again' }, ''],
      [`/v1/artifacts/${first}/retire`, {}, ''],
      [`/v1/artifacts/${first}/restore`, {}, ''],
      [`/v1/artifact-collections/${set}`, { title: 'All evidence' }, ''],
      [`/v1/artifact-collections/${set}/pin`, {}, ''],
      [`/v1/artifact-collections/${set}/unpin`, {}, ''],
    ]
    for (const [path, body] of writes) {
      expect({ path, status: (await post(path, body, { message })).status }).toEqual({ path, status: 200 })
    }

    const response = await app.handle(
      new Request(`http://localhost/v1/threads/${chat}`, { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
    )
    const acts = ThreadView.parse(await response.json()).messages.find((m) => m.n === message)?.acts ?? []
    const report1 = { target: first, title: 'Findings' }
    const set1 = { target: set, title: 'All evidence' }
    expect(acts.map(({ target, title }) => ({ target, title }))).toEqual([
      report1,
      { target: second, title: 'More findings' },
      set1,
      { target: other, title: 'Other evidence' },
      ...Array.from({ length: 5 }, () => report1),
      ...Array.from({ length: 3 }, () => set1),
    ])
    expect(new Set(acts.map((a) => `${a.act} ${a.target}`)).size).toBe(12)
  })

  test("another product's cancel is taken and the product joins the chat", async () => {
    const theirs = await filed('iris', 'theirs', { owner: true })
    const response = await post(`/issues/${theirs.issue}/cancel`, { reason: 'not needed' })
    expect(response.status).toBe(200)
    expect(await issueRow(theirs.issue)).toMatchObject({ state: 'closed' })
    expect(await chatProducts()).toEqual(['planning-poker', 'iris'])
  })

  test('a chain cancel stays the owner’s', async () => {
    const mine = await filed('poker', 'mine')
    expect((await post(`/issues/${mine.issue}/cancel`, { reason: 'x', cascade: true })).status).toBe(403)
  })
})

describe('a work repo', () => {
  test("its plan is read from the host's store, files its rows in order and hides from the read token", async () => {
    const root = join(dir, 'host')
    const repo = join(root, 'repos', 'day-job')
    const store = join(root, 'plan-store', 'day-job.git')
    const run = async (cwd: string, ...args: string[]) => {
      const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.com']
      const proc = Bun.spawn(['git', '-C', cwd, ...identity, ...args], {
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
        stderr: 'pipe',
      })
      const [code, errors] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
      if (code !== 0) throw new Error(`git ${args.join(' ')}: ${errors}`)
    }
    await rm(root, { recursive: true, force: true })
    await mkdir(repo, { recursive: true })
    await run(repo, 'init', '-q', '-b', 'main')
    await run(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
    const drafts = join(root, 'drafts')
    await mkdir(join(drafts, 'docs/plan/secret'), { recursive: true })
    await run(drafts, 'init', '-q', '-b', 'main')
    const row = (name: string, extra = '') =>
      `title: ${name}\n${extra}facts:\n  why: because\n  what: a step\n  change: add it\n  acceptance: it runs\n`
    const plan = '---\nproduct: day-job\nname: Secret\nabout: [day-job]\noutcome: It runs.\ntitle: It runs.\n---\n'
    const commit = async (files: Record<string, string | null>) => {
      for (const [name, text] of Object.entries(files)) {
        const path = join(drafts, 'docs/plan/secret', name)
        if (text === null) await rm(path)
        else await writeFile(path, text)
      }
      await run(drafts, 'add', '-A')
      await run(drafts, 'commit', '-q', '-m', 'plan')
      await run(drafts, 'push', '-q', store, 'main')
    }
    await mkdir(store, { recursive: true })
    await run(store, 'init', '-q', '--bare', '-b', 'main')
    await commit({ 'plan.md': plan, 'first.yaml': row('First'), 'second.yaml': row('Second', 'after: [first]\n') })

    // the project as a work repo with no project.yaml reads: its plan is the store's alone
    await postgresPlanningStore(db.sql).removeProject('day-job')
    await postgresPlanningStore(db.sql).saveProject({ ...(await stored('day-job', repo)) })
    const deps = {
      ...writes,
      source: gitProjectSource({
        roots: [join(root, 'repos')],
        planStoreDir: join(root, 'plan-store'),
        timeoutMs: 20_000,
      }),
      roles: { role: async () => ok({ tier: 'sonnet' as const, effort: 'high' as const }) },
    } as unknown as SyncDeps
    const titles = async () =>
      (await db.sql`SELECT title, state FROM factory.issues WHERE repo = 'day-job' ORDER BY id`) as {
        title: string
        state: string
      }[]
    const close = async (id: string) => {
      const steps = [
        ['settled', {}, 'factory'],
        ['admitted', {}, 'factory'],
        ['lead_started', { attempt: 1, terminal: 't' }, 'factory'],
        ['closed', { attempt: 1, outcome: 'done', reason: 'shipped' }, 'lead'],
      ] as const
      for (const [kind, payload, actor] of steps) {
        const event = { kind, payload, actor } as Parameters<typeof recordIssueEvent>[1]['event']
        const done = await recordIssueEvent(writes, { issueId: id as IssueId, key: key('test', id, kind), event })
        expect(done).toMatchObject({ ok: true, value: { result: 'applied' } })
      }
    }
    const pass = async () => {
      const passed = await planningPass(deps, { fetch: false })
      expect(passed).toMatchObject({ ok: true, value: { errors: [] } })
    }
    await pass()
    expect((await titles()).map((issue) => issue.title)).toEqual(['First'])

    // one row changed and one dropped: the filed Issue's lead is told, and the dropped row is never filed
    await commit({ 'first.yaml': row('First').replace('add it', 'add both'), 'second.yaml': null })
    await pass()
    const told = await db.sql`
      SELECT payload->>'planNote' AS note FROM factory.issue_events WHERE issue_id = 'issue_1' AND kind = 'amended'`
    expect([...told]).toEqual([{ note: 'Plan row first changed.\nchange: add both' }])

    await commit({ 'third.yaml': row('Third', 'after: [first]\n') })
    await close('issue_1')
    await pass()
    expect((await titles()).map((issue) => issue.title)).toEqual(['First', 'Third'])

    wire({ planning: { projects: async () => projectStates(writes) } as unknown as PlanningApi, tokens: READ_TOKENS })
    const read = await app.handle(
      new Request('http://localhost/v1/projects/day-job/plan', {
        headers: { authorization: `Bearer ${READ_TOKENS.read}` },
      }),
    )
    const answer = await read.text()
    expect(read.status).toBe(404)
    expect(answer).not.toContain('secret')
    // the project's own route names the store: the read token is refused it
    const shown = await app.handle(
      new Request('http://localhost/projects/day-job', { headers: { authorization: `Bearer ${READ_TOKENS.read}` } }),
    )
    expect(shown.status).toBe(403)
  })

  test('is filed in and steered as any other, and the product joins the chat', async () => {
    const message = await said('fix it there')
    const theirs = await filed('day-job', 'theirs', { message })
    expect(theirs.filed).toBe(true)
    expect(await issueRow(theirs.issue)).toMatchObject({ state: 'settling', origin: 'you', repo: 'day-job' })
    await filed('/src/day-job/sub', 'below')
    expect(await chatProducts()).toEqual(['planning-poker', 'mixed'])
    for (const [path, body] of [
      [`/v1/issues/${theirs.issue}/amend`, { reason: 'x', set: ['a=b'] }],
      [`/issues/${theirs.issue}/note`, { text: 'x' }],
      ['/v1/artifacts', { repo: 'day-job', title: 'T', content: '# T' }],
      [`/issues/${theirs.issue}/cancel`, { reason: 'x' }],
    ] as const) {
      expect({ path, status: (await post(path, body)).status }).toEqual({ path, status: 200 })
    }
    expect((await readChatWork(db.sql, [chat])).get(chat)?.map((entry) => entry.issue?.id)).toContain(theirs.issue)
  })

  test('a chat begins for it', async () => {
    chats = threads({
      model: CHAT_MODEL,
      uow: composeUow(db.sql),
      clock,
      listed: ['all'],
      productsFile: async () => PRODUCTS,
      locate,
      log: () => {},
    })
    const made = await chats.create({ id: 'w', text: 'x', product: 'mixed', products: [], author: 'owner' })
    expect(made).toMatchObject({ ok: true, value: { thread: { product: 'mixed', products: ['mixed'] } } })
  })

  test('no machine source is heard there still: his lift is for chats and their agent', () => {
    const work = { repo: 'day-job', work: true, host: null, sources: [], github: null, launchd: [], heal: [] }
    for (const source of ['ntfy', 'otel', 'kuma'] as const) {
      const signal: Signal = {
        source,
        kind: 'alert',
        origin: 'infrastructure',
        trust: 'machine',
        repo: 'day-job',
        fingerprint: source,
        title: 'it is down',
        text: '',
        link: null,
        probe: false,
      }
      expect(gate(signal, work)).toMatchObject({ pass: false, detail: 'work_repo' })
    }
  })

  test('a repo the factory does not know is refused', async () => {
    for (const repo of ['nobody', '/elsewhere/day-job']) {
      const response = await post('/issues', { repo, title: 'x' })
      const answer = (await response.json()) as { error?: string }
      expect({ repo, status: response.status, error: answer.error }).toMatchObject({
        repo,
        status: 403,
        error: expect.stringContaining('no project the factory knows'),
      })
    }
    expect(await chatProducts()).toEqual(['planning-poker'])
  })
})

describe('the work of a chat', () => {
  const page = async () => {
    const response = await app.handle(
      new Request(`http://localhost/v1/threads/${chat}`, { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
    )
    expect(response.status).toBe(200)
    return ThreadView.parse(await response.json())
  }
  const planRow = (name: string, open: boolean) =>
    postgresPlanningStore(db.sql).savePlanRow({
      project: 'poker',
      key: name,
      plan: 'dark-mode',
      path: `docs/plan/dark-mode/${name}.yaml`,
      open,
      blob: 'b',
      commit: 'c',
      head: { title: `Step ${name}` },
      facts: null,
      paths: [],
      parseError: null,
      syncedAt: T0,
    })
  const close = (issue: IssueId, outcome: 'done' | 'dropped', at: Date) =>
    db.sql`UPDATE factory.issues SET state = 'closed', outcome = ${outcome}, closed_at = ${at} WHERE id = ${issue}`

  test('plan steps and single changes by where they stand, a question first, a failed one among the done', async () => {
    wire({ readModels: { sql: db.sql, now: () => now } })
    const message = await said('build it')
    const asking = (await filed('poker', 'Ask him which color', { message })).issue
    const running = (await filed('poker', 'Running now', { message })).issue
    const waiting = (await filed('poker', 'Waiting its turn', { message })).issue
    const done = (await filed('poker', 'Done already', { message })).issue
    const failed = (await filed('poker', 'Failed one', { message })).issue
    await started(running)
    await db.sql`INSERT INTO factory.planning_gates (issue_id, kind, ref, source, created_at)
      VALUES (${asking}, 'owner', 'Blue or green?', 'row', ${T0})`
    await close(done, 'done', new Date(T0.getTime() + 60_000))
    await close(failed, 'dropped', new Date(T0.getTime() + 120_000))
    await planRow('later', true)
    await planRow('earlier', false)
    await db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since)
      VALUES (${chat}, 'poker', 'dark-mode', ${T0})`

    const shown = await page()
    expect(shown.workCounts).toEqual({ asks: 1, atWork: 1, waits: 2, done: 3 })
    expect(shown.work.map((item) => [item.group, item.ref.short, item.station, item.outcome])).toEqual([
      ['asks', 'Ask him which color', 'queued', null],
      ['atWork', 'Running now', 'unknown', null],
      ['waits', 'Step later', 'queued', null],
      ['waits', 'Waiting its turn', 'queued', null],
      ['done', 'Failed one', 'closed', 'dropped'],
      ['done', 'Done already', 'shipped', 'done'],
      ['done', 'Step earlier', 'shipped', null],
    ])
    expect(shown.work[0]).toMatchObject({ question: 'Blue or green?', ref: { issue: asking, plan: null } })
    expect(shown.work.find((item) => item.ref.issue === waiting)?.cause).toStartWith('Queued')
    expect(shown.work[2]).toMatchObject({ ref: { issue: null, key: 'later', plan: 'poker/dark-mode' } })

    const listed = ThreadsView.parse(
      await (
        await app.handle(
          new Request('http://localhost/v1/threads', { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
        )
      ).json(),
    )
    expect(listed.threads.find((one) => one.thread === chat)?.workCounts).toEqual(shown.workCounts)

    // what he put off is no matter of Yours, so the chat no longer says it asks him
    await db.sql`INSERT INTO factory.matters_later (matter_id, until, by, at)
      SELECT 'gate_' || id, now() + interval '1 day', 'owner', now() FROM factory.planning_gates WHERE issue_id = ${asking}`
    expect((await page()).workCounts).toEqual({ asks: 0, atWork: 1, waits: 3, done: 3 })
  })

  test('one filed again stands as its replacement', async () => {
    wire({ readModels: { sql: db.sql, now: () => now } })
    const first = (await filed('poker', 'First try')).issue
    const again = (await filed('poker', 'Second try', { owner: true })).issue
    await db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
      VALUES (${again}, ${first}, 'supersedes', ${T0})`
    expect((await page()).work.map((item) => item.ref.issue)).toEqual([again])
  })

  test('a change filed from the chat stands in its work at once, and the stream hears of the act', async () => {
    wire({ readModels: { sql: db.sql, now: () => now } })
    const issue = (await filed('poker', 'Fresh one')).issue
    expect((await page()).work.map((item) => item.ref.issue)).toEqual([issue])
    const heard = await db.sql`SELECT detail->>'thread' AS thread FROM factory.changes
      WHERE kind = 'thread' AND subject = 'work'`
    expect([...heard]).toEqual([{ thread: String(chat) }])
  })
})

describe('plans', () => {
  test('a landing stands under his message and the plan is the chat’s', async () => {
    const message = await said('yes, build it')
    const response = await post(`/v1/threads/${chat}/landed`, {
      plan: 'poker/dark-mode',
      commit: 'a'.repeat(40),
      added: 2,
      changed: 0,
      dropped: 0,
      message,
    })
    expect(response.status).toBe(200)
    expect([...(await db.sql`SELECT project, plan FROM factory.thread_plans WHERE thread = ${chat}`)]).toEqual([
      { project: 'poker', plan: 'dark-mode' },
    ])
    const acts = await db.sql`SELECT act, message::int AS message FROM factory.thread_acts`
    expect([...acts]).toContainEqual({ act: 'plan.landed', message })
  })

  test('a plan with a row or an Issue in a repo nobody listed takes no slate write', async () => {
    await postgresPlanningStore(db.sql).savePlanRow({
      project: 'poker',
      key: 'theirs',
      plan: 'mixed',
      path: 'docs/plan/mixed/theirs.yaml',
      open: true,
      blob: 'b',
      commit: 'c',
      head: { title: 'theirs', repo: 'nobody' },
      facts: null,
      paths: [],
      parseError: null,
      syncedAt: T0,
    })
    for (const verb of ['pause', 'resume', 'close', 'rank']) {
      const response = await post(`/v1/plans/${verb}`, {
        plan: 'poker/mixed',
        reason: 'x',
        ...(verb === 'rank' ? { top: true } : {}),
      })
      expect({ verb, status: response.status, answer: await response.json() }).toMatchObject({
        verb,
        status: 403,
        answer: { error: expect.stringContaining('no project the factory knows') },
      })
    }
  })

  test('a slate write, a sync and a pass are admitted, and no sync or pass is an act', async () => {
    // this app has no planning use cases: 503 says the gate let the write through
    for (const [path, body] of [
      ['/v1/plans/pause', { plan: 'iris/x', reason: 'stop' }],
      ['/planning/pass', {}],
      ['/projects/sync', {}],
    ] as const) {
      expect({ path, status: (await post(path, body)).status }).toEqual({ path, status: 503 })
    }
    expect(await db.sql`SELECT act FROM factory.thread_acts`).toEqual([])
  })
})

describe('notes and pauses', () => {
  const wait = async (issue: IssueId) => (await issueRow(issue))?.state
  const wake = (issue: IssueId, message?: number) =>
    post(`/issues/${issue}/note`, { text: 'go on', wake: true }, message === undefined ? {} : { message })

  test("the agent's note is fenced, and his message stands whole as a note of his, once", async () => {
    const issue = (await filed('poker', 'mine')).issue
    await started(issue)
    const message = await said('yes, ship it')
    await post(`/issues/${issue}/note`, { text: 'he said yes' }, { message })
    await post(`/issues/${issue}/note`, { text: 'and again' }, { message })
    const notes = (await notesOf(issue)).slice(1)
    expect(notes.map((n) => n.actor)).toEqual([`thread:${chat}`, 'owner', `thread:${chat}`])
    expect(notes[0]?.text).not.toBe('he said yes')
    expect(notes[0]?.text).toContain('he said yes')
    expect(notes[1]?.text).toBe('yes, ship it')
  })

  test('a pause of his ends only with a later message of his', async () => {
    const issue = (await filed('poker', 'mine')).issue
    await started(issue)
    const before = await said('start it')
    expect((await post(`/issues/${issue}/pause`, { reason: 'hold' }, { owner: true })).status).toBe(200)
    await wake(issue)
    await wake(issue, before)
    expect(await wait(issue)).toBe('waiting')
    // the agent does not replace it with a pause of its own either
    expect((await post(`/issues/${issue}/pause`, { reason: 'mine now' })).status).toBe(409)
    await wake(issue, await said('go on then'))
    expect(await wait(issue)).toBe('working')
  })

  test('the agent ends its own pause, and one it set on his message only with a later one', async () => {
    const issue = (await filed('poker', 'mine')).issue
    await started(issue)
    expect((await post(`/issues/${issue}/pause`, { reason: 'let me check' })).status).toBe(200)
    await wake(issue)
    expect(await wait(issue)).toBe('working')
    const stop = await said('stop that one')
    expect((await post(`/issues/${issue}/pause`, { reason: 'he said stop' }, { message: stop })).status).toBe(200)
    await wake(issue)
    await wake(issue, stop)
    expect(await wait(issue)).toBe('waiting')
    await wake(issue, await said('fine, continue'))
    expect(await wait(issue)).toBe('working')
  })

  test('what he set himself holds his pauses and those on his message, never one the agent made on its own', async () => {
    const [mine, his, ordered] = [await filed('poker', 'a'), await filed('poker', 'b'), await filed('poker', 'c')]
    for (const { issue } of [mine, his, ordered]) await started(issue)
    await post(`/issues/${mine.issue}/pause`, { reason: 'mine' })
    await post(`/issues/${his.issue}/pause`, { reason: 'his' }, { owner: true })
    await post(`/issues/${ordered.issue}/pause`, { reason: 'ordered' }, { message: await said('stop') })
    const listed = (await readSetByYou(db.sql, [], clock.now())).map((setting) => setting.issue)
    expect(listed).toEqual([his.issue, ordered.issue])
    expect([...(await readAgentPauses(db.sql))]).toEqual([mine.issue])
  })

  test("none of the agent's acts counts as the owner's", async () => {
    const issue = (await filed('poker', 'mine', { message: await said('file it') })).issue
    await started(issue)
    await post(`/issues/${issue}/note`, { text: 'x' }, { message: await said('tell it') })
    await post(`/issues/${issue}/pause`, { reason: 'x' })
    await wake(issue)
    await post(`/issues/${issue}/cancel`, { reason: 'x' })
    const [row] = (await db.sql`
      SELECT count(*)::int AS n FROM factory.issue_events
      WHERE ${ownerTouch(db.sql, ['noted', 'amended', 'cancelled', 'paused', 'woken', 'seated', 'reopened'])}`) as {
      n: number
    }[]
    expect(row?.n).toBe(0)
  })
})

describe('the queue switch', () => {
  beforeEach(() => {
    const capacity = {
      setQueueState: (input: Parameters<CapacityApi['setQueueState']>[0]) => setQueueState(writes, input),
    } as unknown as CapacityApi
    wire({ capacity })
  })
  const put = (body: Record<string, unknown>, options: { message?: number; owner?: true } = {}) =>
    post('/queue', body, { ...options, method: 'PUT' })
  const pause = (project: string | null, more: Record<string, unknown> = {}) => ({
    project,
    state: 'drain',
    paused: true,
    ...more,
  })
  const switchOf = async (repo: string) => (await readSetByYou(db.sql, [], clock.now())).find((s) => s.repo === repo)

  test('refused without a message of his, and for the whole queue, a plain drain or an unknown repo', async () => {
    const message = await said('stop all work here')
    for (const [body, options] of [
      [pause('poker'), {}],
      [pause('poker'), { message: 999 }],
      [{ project: 'poker', state: 'run' }, {}],
      [pause(null), { message }],
      [{ project: 'poker', state: 'drain' }, { message }],
    ] as const) {
      expect((await put(body, options)).status).toBe(422)
    }
    expect((await put(pause('nobody'), { message })).status).toBe(403)
    expect(await switchOf('poker')).toBeUndefined()
  })

  test('each repo paused on one message is its own act of the chat, under its name', async () => {
    const message = await said('stop all work on poker and iris')
    for (const repo of ['poker', 'iris']) expect((await put(pause(repo), { message })).status).toBe(200)
    const acts = await db.sql`SELECT act, target FROM factory.thread_acts WHERE act LIKE 'queue.%' ORDER BY target`
    expect([...acts]).toEqual([
      { act: 'queue.pause', target: 'iris' },
      { act: 'queue.pause', target: 'poker' },
    ])
  })

  test('a message of his pauses a repo with his words and only a later one runs it again', async () => {
    const stop = await said('stop all work on poker')
    expect((await put(pause('poker', { reason: 'my own words' }), { message: stop })).status).toBe(200)
    const held = await switchOf('poker')
    expect(held?.title).toBe('poker is paused')
    expect(held?.summary).toContain(`set by the owner: message ${stop}: stop all work on poker.`)
    // the same call again keeps what is stored
    expect((await put(pause('poker'), { message: stop })).status).toBe(200)
    expect((await put({ project: 'poker', state: 'run' }, { message: stop })).status).toBe(422)
    expect((await put({ project: 'poker', state: 'run' }, { message: await said('go on') })).status).toBe(200)
    expect(await switchOf('poker')).toBeUndefined()
    // the old order does not pause it anew
    expect((await put(pause('poker'), { message: stop })).status).toBe(422)
  })
})

describe('the order of the queue', () => {
  let places: { places: number; by: string; why: string | null }[]
  beforeEach(() => {
    places = []
    wire({
      queueNext: queueNext({ ...writes, uow: composeUow(db.sql) }),
      queuePlaces: {
        set: async (input) => {
          places.push(input)
          return ok({ project: input.project, override: null, stored: true, notice: null })
        },
        clear: async ({ project }) => ok({ project, override: null, stored: true, notice: null }),
        lend: async () => {
          throw new Error('never a chat')
        },
      },
    })
  })
  const next = (issue: IssueId, options: { message?: number } = {}) =>
    post('/v1/queue/next', { issue, why: 'he waits' }, options)
  const undo = (issue: IssueId, options: { message?: number } = {}) =>
    post(`/v1/queue/next/${issue.slice('issue_'.length)}`, {}, { ...options, method: 'DELETE' })
  const setPlaces = (options: { message?: number } = {}, project = 'poker') =>
    post(`/v1/queue/places/${project}`, { places: 8, until: '2026-12-26T00:00:00Z' }, { ...options, method: 'PUT' })
  const whyOf = async (issue: IssueId) =>
    (
      (await db.sql`SELECT why FROM factory.queue_next WHERE issue_id = ${issue} AND ended_at IS NULL`) as {
        why: string
      }[]
    )[0]?.why

  test('an Issue the chat filed goes first without a message, and back', async () => {
    const mine = (await filed('poker', 'mine')).issue
    expect((await next(mine)).status).toBe(200)
    expect(await whyOf(mine)).toBe(`chat ${chat}: he waits`)
    expect((await undo(mine)).status).toBe(200)
  })

  test('one a chat joined into this one filed, and its replacement, are its own', async () => {
    const theirs = (await filed('poker', 'joined', { owner: true })).issue
    const again = (await filed('poker', 'filed again', { owner: true })).issue
    const [other] = (await db.sql`
      INSERT INTO factory.threads (made_id, products, made_at, joined_into)
      VALUES ('gone', '{}', ${T0}, ${chat}) RETURNING thread`) as { thread: number }[]
    await db.sql`
      INSERT INTO factory.thread_acts (thread, act, target, at) VALUES (${other?.thread}, 'issue.new', ${theirs}, ${T0})`
    expect((await next(theirs)).status).toBe(200)
    expect((await next(again)).status).toBe(403)
    await db.sql`
      INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
      VALUES (${again}, ${theirs}, 'supersedes', ${T0})`
    expect((await next(again)).status).toBe(200)
  })

  test("another's Issue moves only on a message of his, which the stored why names", async () => {
    const theirs = (await filed('poker', 'theirs', { owner: true })).issue
    const refused = await next(theirs)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ error: expect.stringContaining('set FACTORY_MESSAGE') })
    const message = await said('put this first')
    const unknown = await next(theirs, { message: 999 })
    expect(unknown.status).toBe(403)
    expect(await unknown.json()).toMatchObject({
      error: expect.stringContaining('message 999 is none of his'),
      details: { hisMessage: message },
    })
    expect((await undo(theirs)).status).toBe(403)
    expect((await next(theirs, { message })).status).toBe(200)
    expect(await whyOf(theirs)).toBe(`chat ${chat}, message ${message}: put this first`)
    expect((await undo(theirs, { message })).status).toBe(200)
    const acts = (await db.sql`SELECT act, target FROM factory.thread_acts WHERE act LIKE 'queue.%' ORDER BY id`) as {
      act: string
      target: string
    }[]
    expect([...acts]).toContainEqual({ act: 'queue.next-add', target: theirs })
  })

  test('places move only on a message of his, as his order, on a work repo too', async () => {
    await filed('poker', 'mine')
    expect((await setPlaces()).status).toBe(403)
    const message = await said('8 leads')
    expect((await setPlaces({ message }, 'nobody')).status).toBe(403)
    expect(places).toEqual([])
    expect((await setPlaces({ message }, 'day-job')).status).toBe(200)
    places.length = 0
    expect((await setPlaces({ message })).status).toBe(200)
    expect(places).toMatchObject([{ places: 8, by: 'owner', why: `chat ${chat}, message ${message}: 8 leads` }])
    expect((await post('/v1/queue/places/poker', {}, { method: 'DELETE' })).status).toBe(403)
    expect((await post('/v1/queue/places/poker', {}, { method: 'DELETE', message })).status).toBe(200)
  })
})

describe('his hands', () => {
  const errandRow = async (id: string) =>
    (
      (await db.sql`SELECT closed_kind, closed_by, done_note, ask_repo FROM factory.errands WHERE id = ${id}`) as Record<
        string,
        string | null
      >[]
    )[0]

  const asked = async (patch: Record<string, unknown> = {}) => {
    const response = await post('/v1/errands/requests', {
      source: 'agent:poker',
      repo: 'poker',
      need: 'hands',
      text: 'Plug the sensor in',
      check: 'false',
      ...patch,
    })
    const body = (await response.json()) as { errand?: { id: string }; error?: string }
    return { status: response.status, id: body.errand?.id ?? '', error: body.error }
  }

  test('a request is stored with its product and reads back; without a product or on an unknown repo it is refused', async () => {
    expect((await asked({ repo: undefined })).status).toBe(422)
    expect((await asked({ repo: 'nobody' })).status).toBe(403)
    const made = await asked()
    expect(made.status).toBe(200)
    expect((await errandRow(made.id))?.ask_repo).toBe('poker')
    const shown = await app.handle(
      new Request(`http://localhost/v1/errands/${made.id}`, {
        headers: { authorization: `Bearer ${threadToken(TOKENS.owner, chat)}` },
      }),
    )
    expect(shown.status).toBe(200)
  })

  test('it asks as an agent of a repo, an unknown repo refused, and its key replaces only its own', async () => {
    expect((await asked({ source: 'ask-human' })).status).toBe(422)
    expect((await asked({ source: 'agent:nobody' })).status).toBe(403)
    const theirs = await post(
      '/v1/errands/requests',
      { source: 'ask-human', repo: 'poker', need: 'hands', text: 'Theirs', key: 'box' },
      { owner: true },
    )
    const { errand } = (await theirs.json()) as { errand: { id: string } }
    expect((await asked({ key: 'box', text: 'Mine' })).status).toBe(200)
    expect((await errandRow(errand.id))?.closed_kind).toBeNull()
  })

  test('two requests under one message are two acts, each with its id and title', async () => {
    const message = await said('I need two things')
    const ids: string[] = []
    for (const [text, about] of [
      ['Plug the sensor in', 'hall sensor'],
      ['Restart the box', 'office box'],
    ]) {
      const response = await post(
        '/v1/errands/requests',
        { source: 'agent:poker', repo: 'poker', need: 'hands', text, about },
        { message },
      )
      expect(response.status).toBe(200)
      ids.push(((await response.json()) as { errand: { id: string } }).errand.id)
    }
    const view = await app.handle(
      new Request(`http://localhost/v1/threads/${chat}`, { headers: { authorization: `Bearer ${TOKENS.owner}` } }),
    )
    const acts = ThreadView.parse(await view.json()).messages.find((m) => m.n === message)?.acts ?? []
    expect(acts.map(({ target, title }) => ({ target, title }))).toEqual([
      { target: ids[0] ?? '', title: 'Plug the sensor in' },
      { target: ids[1] ?? '', title: 'Restart the box' },
    ])
  })

  test('done needs who confirmed it and is closed by the chat; an approval is refused', async () => {
    const made = await asked({ check: undefined })
    expect((await post(`/v1/errands/${made.id}/done`, {})).status).toBe(422)
    const done = await post(`/v1/errands/${made.id}/done`, { confirmedBy: 'message 3: he plugged it in' })
    expect(done.status).toBe(200)
    expect(await done.json()).toMatchObject({ errand: { closedKind: 'done', closedBy: `thread:${chat}` } })
    const approval = await asked({ command: 'make deploy', check: undefined, text: 'Release it' })
    await db.sql`UPDATE factory.errands SET need = 'approval' WHERE id = ${approval.id}`
    const refused = await post(`/v1/errands/${approval.id}/done`, { confirmedBy: 'message 3' })
    expect(refused.status).toBe(422)
    expect((await post(`/v1/errands/${approval.id}/turn-back`, { note: 'x' })).status).toBe(422)
    expect((await errandRow(approval.id))?.closed_kind).toBeNull()
  })

  test('a not_needed of a chat needs a message of his here, younger than the Errand, and the Issue goes on', async () => {
    const before = await said('drop that one')
    const issue = (await filed('poker', 'mine')).issue
    await started(issue)
    const raised = await raiseErrand(errandDeps, {
      issueId: issue,
      attempt: 1,
      raw: { summary: 'Remove the old previews', need: 'hands', host: 'portal', tried: 'looked for a command: none' },
    })
    if (!raised.ok) throw new Error(JSON.stringify(raised.error))
    const id = raised.value.errand.id
    const other = await chats.create({
      id: 'second',
      text: 'another chat',
      product: 'planning-poker',
      products: [],
      author: 'owner',
    })
    if (!other.ok) throw new Error(other.error.kind)
    const elsewhere = await chats.send(other.value.thread.thread, { id: 'm-e', text: 'drop it', author: 'owner' })
    const host = await chats.send(chat, { id: 'm-h', text: 'drop it', author: 'host' })
    if (!elsewhere.ok || !host.ok) throw new Error('no message')
    const drop = (confirmedBy?: string) =>
      post(`/v1/errands/${id}/done`, { outcome: 'not_needed', ...(confirmedBy ? { confirmedBy } : {}) })

    const bare = await drop()
    expect(bare.status).toBe(422)
    expect(await bare.text()).toContain('--confirmed-by')
    for (const confirmedBy of ['he said so', `message ${host.value.n}`, `message ${elsewhere.value.n}`])
      expect((await drop(confirmedBy)).status).toBe(422)
    const old = await drop(`message ${before}`)
    expect(old.status).toBe(422)
    expect(await old.text()).toContain('older than this Errand')
    expect((await errandRow(id))?.closed_kind).toBeNull()

    const his = await said('the previews can be dropped')
    expect((await drop(`message ${his}`)).status).toBe(200)
    expect(await errandRow(id)).toMatchObject({
      closed_kind: 'not_needed',
      closed_by: `thread:${chat}`,
      done_note: `confirmed by message ${his}: "the previews can be dropped"`,
    })
    expect(await issueRow(issue)).toMatchObject({ state: 'working' })
    expect((await notesOf(issue)).at(-1)?.text).toContain('as not needed')
  })

  test('an approval Errand is not dropped on his message', async () => {
    const made = await asked({ command: 'make deploy', check: undefined, text: 'Release it' })
    await db.sql`UPDATE factory.errands SET need = 'approval' WHERE id = ${made.id}`
    const his = await said('drop it')
    const body = { outcome: 'not_needed', confirmedBy: `message ${his}` }
    expect((await post(`/v1/errands/${made.id}/done`, body)).status).toBe(422)
    expect((await errandRow(made.id))?.closed_kind).toBeNull()
  })

  test('a turn-back reaches the lead and names the agent of a chat, never the owner', async () => {
    const issue = (await filed('poker', 'mine')).issue
    await started(issue)
    const raised = await raiseErrand(errandDeps, {
      issueId: issue,
      attempt: 1,
      raw: { summary: 'Restart the box', need: 'hands', host: 'portal', tried: 'looked for a command: none' },
    })
    if (!raised.ok) throw new Error(JSON.stringify(raised.error))
    const id = raised.value.errand.id
    expect((await post(`/v1/errands/${id}/turn-back`, { note: 'ssh and restart it', self: true })).status).toBe(422)
    expect((await post(`/v1/errands/${id}/turn-back`, { note: 'ssh and restart it' })).status).toBe(200)
    expect((await errandRow(id))?.closed_by).toBe(`thread:${chat}`)
    const history = await composeUow(db.sql).run(async ({ work }) => ok(await work.history(issue)))
    if (!history.ok || !history.value) throw new Error('no history')
    const text = noteText(
      issue,
      history.value.filter((record) => record.kind === 'errand_turned_back'),
    )
    expect(text).toContain('turned back by the agent of a chat')
    expect(text).not.toContain('the owner')
    expect((await issueRow(issue))?.state).toBe('working')
  })

  test("a session note reaches a work repo's lead", async () => {
    const issue = (await filed('day-job', 'theirs', { owner: true })).issue
    await started(issue)
    const lead = `lead-${issue.slice('issue_'.length)}-1`
    expect((await post(`/v1/sessions/${lead}/note`, { text: 'look again' })).status).toBe(200)
    expect((await notesOf(issue)).at(-1)).toMatchObject({ actor: `thread:${chat}` })
  })

  test('a session note is fenced, and a signal has an agent’s ceiling', async () => {
    const issue = (await filed('poker', 'mine')).issue
    await started(issue)
    const lead = `lead-${issue.slice('issue_'.length)}-1`
    expect((await post(`/v1/sessions/${lead}/note`, { text: 'look again' })).status).toBe(200)
    expect((await notesOf(issue)).at(-1)).toMatchObject({ actor: `thread:${chat}` })
    const signal = { from: 'agent:poker', kind: 'request', title: 'Fix it', text: 'x', probe: false } as const
    const envelope = envelopeOfRequest(signal, 'thread')
    expect(envelope).toMatchObject({ ok: true, value: { trust: 'agent', repo: 'poker' } })
    for (const from of ['owner', 'owner:hermes', 'feedback:poker']) {
      expect(envelopeOfRequest({ ...signal, from }, 'thread')).toMatchObject({ ok: false })
    }
    for (const body of [
      { ...signal, from: 'agent:nobody' },
      { ...signal, repo: 'nobody' },
    ]) {
      expect((await post('/signals', body)).status).toBe(403)
    }
  })

  test("an Errand that names only an unknown repo's plan is closed to the agent", async () => {
    const made = await asked()
    await db.sql`UPDATE factory.errands SET ask_repo = NULL, source = 'ask-human', ask_plan = 'nobody/plan' WHERE id = ${made.id}`
    expect((await post(`/v1/errands/${made.id}/turn-back`, { note: 'x' })).status).toBe(403)
  })

  test('a reason of its own cannot claim a message of his', async () => {
    const issue = (await filed('poker', 'mine')).issue
    await started(issue)
    expect((await post(`/issues/${issue}/pause`, { reason: 'message 1: message 2: stop it' })).status).toBe(200)
    const history = await composeUow(db.sql).run(async ({ work }) => ok(await work.history(issue)))
    if (!history.ok || !history.value) throw new Error('no history')
    const paused = history.value.filter((record) => record.kind === 'paused')
    expect(noteText(issue, paused)).not.toContain("on the owner's message")
  })
})

test('nothing that answers, approves or steers the factory itself is open to the agent', async () => {
  const never: [string, string][] = [
    ['POST', '/issues/:id/answer'],
    ['POST', '/issues/:id/reopen'],
    ['POST', '/v1/gates/:id/answer'],
    ['POST', '/v1/decisions/:id/answer'],
    ['POST', '/v1/artifacts/:id/verdict'],
    ['POST', '/v1/artifacts/:id/read'],
    ['POST', '/v1/artifacts/:id/annotations'],
    ['POST', '/v1/artifact-collections/:id/read'],
    ['POST', '/v1/errands/:id/approve'],
    ['POST', '/v1/since/visit'],
    ['PUT', '/queue/prio'],
    ['PUT', '/queue/quiet'],
    ['POST', '/capacity/admit'],
    ['POST', '/capacity/refresh'],
    ['PUT', '/v1/away'],
    ['POST', '/v1/away/end'],
    ['POST', '/v1/accounts/:id/mode'],
    ['DELETE', '/v1/accounts/:id/mode'],
    ['POST', '/v1/loops/:name/run'],
    ['POST', '/v1/team/log'],
    ['POST', '/v1/team/note'],
    ['POST', '/v1/team/pause'],
    ['POST', '/v1/team/resume'],
  ]
  for (const [method, route] of never) {
    const rule = ruleFor(method, route)
    expect({
      route,
      rule: rule !== undefined,
      thread: rule?.callers !== 'public' && rule?.callers.includes('thread'),
    }).toEqual({
      route,
      rule: true,
      thread: false,
    })
    const path = route.replaceAll(/:[a-zA-Z]+/g, '1')
    expect({ route, status: (await post(path, {}, { method })).status }).toEqual({ route, status: 403 })
  }
})
