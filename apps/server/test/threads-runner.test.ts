import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { defaultProject } from '@software-factory/contract/project'
import type { SpoolLine } from '@software-factory/contract/spool'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { atPrompt, inputBoxText } from '../src/adapters/programs/claude-code-screen.ts'
import { createSaid } from '../src/app/loops/runner.ts'
import { THREADS_LOOP, threadsLoop } from '../src/app/loops/threads.ts'
import { threadHooks } from '../src/app/thread-hooks.ts'
import { threadSessions, type ThreadStep } from '../src/app/thread-sessions.ts'
import { threads } from '../src/app/threads.ts'
import { composeUow } from '../src/compose-store.ts'
import type { StartTerminal, TerminalInfo } from '../src/domains/leads/ports.ts'
import { POINTERS_ONLY, pointerLine } from '../src/domains/threads/thread.ts'
import { err, ok, portError, type PortError, type Result } from '../src/kernel/result.ts'
import { threadToken } from '../src/kernel/thread-token.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'

const T0 = new Date('2026-12-25T10:00:00Z')
const OWNER = 'owner-token-0000000001'
const PRODUCTS = { products: [{ name: 'Argo', repos: ['argo', 'argo-ios'] }] }

let db: TestCluster
let now = T0
const clock = { now: () => now }
const pass = (ms: number) => {
  now = new Date(now.getTime() + ms)
}

/** herdr-core as the runner sees it. A line typed at an agent is heard unless it is scripted as lost. */
function fakeCore() {
  const core = {
    terminals: new Map<string, TerminalInfo>(),
    started: [] as StartTerminal[],
    typed: [] as { text: string; force: boolean }[],
    answers: [] as Result<'typed' | 'busy'>[],
    /** the text in the input box, by key */
    box: new Map<string, string>(),
    startError: null as PortError | null,
    /** what a start waits for before it answers */
    gate: Promise.resolve(),
    looks: 0,
    findMany: async (keys: readonly string[]) => {
      core.looks++
      return ok(
        new Map(
          keys.map((key): [string, TerminalInfo[]] => {
            const terminal = core.terminals.get(key)
            return [key, terminal ? [{ ...terminal }] : []]
          }),
        ),
      )
    },
    start: async (input: StartTerminal): Promise<Result<TerminalInfo>> => {
      core.started.push(input)
      const made = core.run(input.key)
      await core.gate
      return core.startError ? err(core.startError) : ok(made)
    },
    type: async (input: { terminal: string; text: string; force: boolean }) => {
      const terminal = [...core.terminals.values()].find((one) => one.address === input.terminal)
      if (!terminal) return err(portError('gone', 'has finished'))
      if (terminal.status === 'working' && !input.force) return ok('busy' as const)
      core.typed.push({ text: input.text, force: input.force })
      return core.answers.shift() ?? ok('typed' as const)
    },
    nameTab: async () => {},
    holdsDraft: async (key: string, { owner, ours }: { owner?: boolean; ours?: RegExp } = {}) => {
      const text = core.box.get(key) ?? ''
      return ok(owner === true && text !== '' && !ours?.test(text))
    },
    run(key: string): TerminalInfo {
      const made: TerminalInfo = {
        address: `t${core.terminals.size + core.started.length}`,
        live: true,
        agent: true,
        reported: true,
        status: 'idle',
        turn: 0,
        exitCode: null,
        tab: 'tb-1',
        tabName: null,
        space: 'sp-1',
      }
      core.terminals.set(key, made)
      return made
    },
  }
  return core
}

let core: ReturnType<typeof fakeCore>
let replayed: boolean
let folders: string[]
let kicks: number

const chatsOf = (listed: string[]) =>
  threads({
    uow: composeUow(db.sql),
    clock,
    listed,
    productsFile: async () => PRODUCTS,
    log: () => {},
    kick: () => kicks++,
  })
/** A server's own runner: a new one is the server after a restart. */
const serverOf = (listed = ['argo', 'software-factory'], desk = chatsOf(listed).desk) =>
  threadSessions({
    clock,
    uow: composeUow(db.sql),
    desk,
    terminals: core,
    role: async () => ok({ tier: 'opus', effort: 'medium' }),
    locate: async (repo) => ok(`/src/${repo}`),
    account: async () => ok('max-2'),
    token: (thread) => threadToken(OWNER, thread),
    folder: async (path) => {
      folders.push(path)
      return ok(undefined)
    },
    self: 'software-factory',
    dataDir: '/data',
    spoolReplayed: () => replayed,
  })
let server: ReturnType<typeof serverOf>

beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})
beforeEach(async () => {
  await resetMigrated(db.sql)
  for (const name of ['argo', 'argo-ios', 'software-factory'])
    await postgresPlanningStore(db.sql).saveProject({
      name,
      repo: `/src/${name}`,
      source: 'file',
      project: defaultProject(name),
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
  now = T0
  core = fakeCore()
  replayed = true
  folders = []
  kicks = 0
  server = serverOf()
})

function value<T>(result: Result<T, unknown>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error))
  return result.value
}

let sent = 0
const chats = () => chatsOf(['argo', 'software-factory'])
const begun = async (product: string | null = 'argo', products: string[] = []) => {
  const page = value(await chats().create({ id: `m${++sent}`, text: 'his words', product, products, author: 'host' }))
  return { thread: page.thread.thread, n: page.messages[0]?.n ?? 0 }
}
const send = async (thread: number) =>
  value(await chats().send(thread, { id: `m${++sent}`, text: 'his words', author: 'host' })).n
const beat = async (runner = server): Promise<ThreadStep[]> => value(await runner.pass())
const lines = () => core.typed.map((one) => one.text)

// --- the agent: it hears a line, takes what is open and answers in its closing text -----------------------------------

const status = (thread: number, to: string) => {
  const terminal = core.terminals.get(`thread-${thread}`)
  if (terminal) terminal.status = to
}
const hookLine = (thread: number, kind: SpoolLine['kind'], payload: Record<string, unknown> = {}): SpoolLine => ({
  key: `thread-${thread}:${kind}:${now.getTime()}`,
  session: `thread-${thread}`,
  kind,
  at: now.toISOString(),
  payload,
})
const hooks = () => threadHooks({ uow: composeUow(db.sql), clock })
const hook = async (thread: number, kind: SpoolLine['kind'], payload: Record<string, unknown> = {}) =>
  value(await hooks().record(thread, hookLine(thread, kind, payload)))
const turnStarts = async (thread: number) => {
  pass(1_000)
  await hook(thread, 'turn_started')
  status(thread, 'working')
}
const take = async (thread: number) => value(await chats().take(thread)).messages.map((m) => m.n)
const closing = (ns: number[]) => ns.map((n) => `[#${n}]\nanswer to ${n}`).join('\n')
const turnEnds = async (thread: number, closingText: string, backgroundTasks = false) => {
  pass(1_000)
  value(await hooks().stopCheck(thread, { stopHookActive: false, backgroundTasks, closingText }))
  await hook(thread, 'turn_ended', { closingText, backgroundTasks })
  status(thread, 'idle')
}
/** a whole turn: the line is heard, everything open is taken and answered */
const answers = async (thread: number) => {
  await turnStarts(thread)
  await turnEnds(thread, closing(await take(thread)))
}
const said = async (thread: number) =>
  (
    await db.sql`SELECT to_n::int AS n, kind FROM factory.thread_messages WHERE thread = ${thread} AND author = 'thread' ORDER BY n`
  ).map((row: { n: number; kind: string }) => [row.kind, row.n])
/** one answer to each message, in the order they were written, and the runner has nothing left to do */
const allAnswered = async (thread: number, ns: number[]) => {
  expect(await said(thread)).toEqual(ns.map((n) => ['answer', n]))
  const typed = core.typed.length
  pass(120_000)
  await beat()
  expect(core.typed.length).toBe(typed)
}
const sessions = async (thread: number) => [
  ...(await db.sql`
    SELECT address, account, key, end_why, ended_at FROM factory.thread_sessions WHERE thread = ${thread} ORDER BY id`),
]
const heldWhy = async (n: number) =>
  (await db.sql`SELECT held_why FROM factory.thread_messages WHERE n = ${n}`)[0].held_why

describe('a start', () => {
  test("a message starts the agent with the chat's own token, and a pointer is typed, never his words", async () => {
    const { thread, n } = await begun()
    expect(kicks).toBe(1)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
    const [start] = core.started
    expect(start).toMatchObject({
      key: `thread-${thread}`,
      cwd: '/src/argo',
      prompt: '',
      tier: 'opus',
      effort: 'medium',
      account: 'max-2',
      env: { FACTORY_THREAD_REPOS: 'argo,argo-ios', FACTORY_THREAD_DIR: `/data/threads/${thread}` },
      member: { token: threadToken(OWNER, thread), role: 'thread', inCheckout: true },
    })
    expect(folders).toEqual([`/data/threads/${thread}`])
    expect(core.typed).toEqual([{ text: `Message ${n} waits. Run: factory thread take`, force: true }])
    expect(await sessions(thread)).toMatchObject([
      { address: core.terminals.get(`thread-${thread}`)?.address, account: 'max-2', ended_at: null },
    ])
    await answers(thread)
    await allAnswered(thread, [n])
    expect(core.started).toHaveLength(1)
  })

  test('two passes at once start one session, and the line is typed once', async () => {
    const { thread, n } = await begun()
    let open = () => {}
    core.gate = new Promise((resolve) => (open = resolve))
    const first = beat()
    while (core.started.length === 0) await Bun.sleep(5)
    expect(await beat()).toEqual([])
    const third = beat()
    open()
    await Promise.all([first, third])
    expect(core.started).toHaveLength(1)
    expect(lines()).toEqual([pointerLine(n)])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  /** a runner whose look number `held` has read the chats and waits before it hands them on */
  const heldLook = (held: number) => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { desk } = chatsOf(['argo'])
    let looks = 0
    const runner = serverOf(['argo'], async () => {
      const mine = ++looks
      const read = await desk()
      if (mine === held) await gate
      return read
    })
    return { runner, release, looks: () => looks }
  }

  test('a pass that read a chat before another pass was done with it leaves it alone', async () => {
    const { n } = await begun()
    const { runner, release, looks } = heldLook(2)
    let open = () => {}
    core.gate = new Promise((resolve) => (open = resolve))
    const first = beat(runner)
    while (core.started.length === 0) await Bun.sleep(5)
    const second = beat(runner)
    while (looks() < 2) await Bun.sleep(5)
    open()
    await first
    release()
    expect(await second).toEqual([])
    expect(lines()).toEqual([pointerLine(n)])
  })

  test('two passes that begin together look one after the other', async () => {
    const { n } = await begun()
    const { runner, release } = heldLook(2)
    const [first, second] = [beat(runner), beat(runner)]
    await first
    release()
    expect(await second).toEqual([])
    expect(lines()).toEqual([pointerLine(n)])
  })

  test('a chat whose start takes long does not hold another', async () => {
    const slow = await begun()
    let open = () => {}
    core.gate = new Promise((resolve) => (open = resolve))
    const first = beat()
    while (core.started.length === 0) await Bun.sleep(5)
    core.gate = Promise.resolve()
    const other = await begun()
    expect(await beat()).toEqual([{ thread: other.thread, did: 'typed', ns: [other.n], started: true }])
    open()
    expect(await first).toEqual([{ thread: slow.thread, did: 'typed', ns: [slow.n], started: true }])
  })

  test('a crash between the row and the start: the next server starts it on the same row', async () => {
    const { thread, n } = await begun()
    await db.sql`
      INSERT INTO factory.thread_sessions (thread, key, account, started_at)
      VALUES (${thread}, ${`thread-${thread}`}, 'max-1', ${now})`
    pass(5_000)
    expect(await beat(serverOf())).toMatchObject([{ did: 'held' }])
    expect(core.started).toEqual([])
    pass(26_000)
    expect(await beat(serverOf())).toMatchObject([{ did: 'typed', started: true }])
    expect(await sessions(thread)).toMatchObject([{ account: 'max-2', end_why: null }])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('a crash between the start and the address: the live terminal is found by its key', async () => {
    const { thread, n } = await begun()
    await db.sql`
      INSERT INTO factory.thread_sessions (thread, key, account, started_at)
      VALUES (${thread}, ${`thread-${thread}`}, 'max-1', ${now})`
    const { address } = core.run(`thread-${thread}`)
    pass(5_000)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: false }])
    expect(core.started).toEqual([])
    expect(await sessions(thread)).toMatchObject([{ address, account: 'max-1', end_why: null }])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('a start that fails is said, and is not tried again on the next pass', async () => {
    const { thread } = await begun()
    core.startError = portError('gone', 'ended before the agent reported')
    expect(await beat()).toEqual([{ thread, did: 'failed', why: 'ended before the agent reported' }])
    core.terminals.clear()
    pass(2_000)
    expect(await beat()).toMatchObject([{ did: 'held' }])
    pass(30_000)
    core.startError = null
    expect(await beat()).toMatchObject([{ did: 'typed', started: true }])
    expect(await sessions(thread)).toHaveLength(1)
  })

  test('two chats of one product run side by side, each with its own session', async () => {
    const [a, b] = [await begun(), await begun()]
    await beat()
    expect(core.started.map((one) => [one.key, one.cwd]).sort()).toEqual([
      [`thread-${a.thread}`, '/src/argo'],
      [`thread-${b.thread}`, '/src/argo'],
    ])
    expect(new Set(core.started.map((one) => one.member?.token)).size).toBe(2)
    await answers(b.thread)
    await answers(a.thread)
    await allAnswered(a.thread, [a.n])
    await allAnswered(b.thread, [b.n])
  })

  test('a chat over several products starts in the checkout of the factory', async () => {
    await begun(null, ['argo', 'software-factory'])
    await beat()
    expect(core.started[0]).toMatchObject({
      cwd: '/src/software-factory',
      env: { FACTORY_THREAD_REPOS: 'argo,argo-ios,software-factory' },
    })
  })

  test('nothing is started for a chat that is off, and with no product listed nothing is read', async () => {
    await begun()
    expect(await beat(serverOf(['software-factory']))).toEqual([])
    expect(await beat(serverOf([]))).toEqual([])
    expect([core.started, core.looks]).toEqual([[], 0])
  })
})

describe('the line', () => {
  test('three messages during a turn wait in it, and each gets its answer in order', async () => {
    const { thread, n } = await begun()
    await beat()
    await turnStarts(thread)
    await take(thread)
    const more: number[] = []
    for (let i = 0; i < 3; i++) {
      pass(2_000)
      more.push(await send(thread))
      await beat()
    }
    expect(core.typed.slice(1)).toEqual(more.map((m) => ({ text: pointerLine(m), force: true })))
    await turnEnds(thread, closing([n]))
    await answers(thread)
    await allAnswered(thread, [n, ...more])
  })

  test('a lost line is typed again after 30 seconds at the prompt', async () => {
    const { thread, n } = await begun()
    await beat()
    pass(29_000)
    await beat()
    expect(core.typed).toHaveLength(1)
    pass(1_000)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: false }])
    pass(2_000)
    await beat()
    expect(lines()).toEqual([pointerLine(n), pointerLine(n)])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('taken and not answered: typed again 30 seconds after the last hook, never during a turn', async () => {
    const { thread, n } = await begun()
    await beat()
    await turnStarts(thread)
    await take(thread)
    pass(600_000)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    // the turn was stopped by hand: no hook says so, the terminal does
    status(thread, 'idle')
    await hook(thread, 'turn_ended')
    pass(29_000)
    await beat()
    expect(core.typed).toHaveLength(1)
    pass(1_000)
    await beat()
    expect(lines()).toEqual([pointerLine(n), pointerLine(n)])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('an uncertain send counts as typed, and is typed again only when nothing comes of it', async () => {
    const { thread, n } = await begun()
    core.answers.push(err(portError('timeout', 'uncertain: the core did not answer')))
    expect(await beat()).toMatchObject([{ did: 'typed' }])
    pass(2_000)
    await beat()
    expect(core.typed).toHaveLength(1)
    pass(30_000)
    await beat()
    expect(core.typed).toHaveLength(2)
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('a send that was refused is said and typed on the next pass', async () => {
    const { thread, n } = await begun()
    core.answers.push(err(portError('refused', 'no')), ok('busy'))
    expect(await beat()).toMatchObject([{ did: 'failed', why: 'no' }])
    expect(await beat()).toMatchObject([{ did: 'held' }])
    expect(await beat()).toMatchObject([{ did: 'typed' }])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('a restart between typing and taking types nothing more', async () => {
    const { thread, n } = await begun()
    await beat()
    pass(10_000)
    expect(await beat(serverOf())).toEqual([{ thread, did: 'idle' }])
    expect([core.started.length, core.typed.length]).toEqual([1, 1])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('the terminal killed after taking: a fresh session is pointed at the message again', async () => {
    const { thread, n } = await begun()
    await beat()
    pass(40_000)
    await turnStarts(thread)
    await take(thread)
    core.terminals.clear()
    pass(1_000)
    // at once: how long ago the old session took it says nothing about the fresh one
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
    expect(await sessions(thread)).toMatchObject([{ end_why: 'crash' }, { end_why: null, ended_at: null }])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('a terminal that is gone with nothing open ends the row and starts nothing', async () => {
    const { thread, n } = await begun()
    await beat()
    await answers(thread)
    core.terminals.clear()
    pass(60_000)
    expect(await beat()).toEqual([{ thread, did: 'ended' }])
    expect(await beat()).toEqual([])
    expect(core.started).toHaveLength(1)
    const next = await send(thread)
    await beat()
    await answers(thread)
    await allAnswered(thread, [n, next])
  })

  test('a draft of his in the box holds the line, and it is typed once the box is empty', async () => {
    const { thread, n } = await begun()
    await beat()
    await answers(thread)
    const next = await send(thread)
    core.box.set(`thread-${thread}`, 'ich wollte hier noch')
    for (let i = 0; i < 3; i++) {
      pass(60_000)
      expect(await beat()).toMatchObject([{ did: 'held' }])
    }
    expect([core.typed.length, await heldWhy(next)]).toEqual([1, 'draft'])
    core.box.clear()
    await beat()
    expect([core.typed.length, await heldWhy(next)]).toEqual([2, null])
    await answers(thread)
    await allAnswered(thread, [n, next])
  })

  test('its own line, put back into the box by an interrupt, is no draft', async () => {
    const { thread, n } = await begun()
    await beat()
    core.box.set(`thread-${thread}`, pointerLine(n))
    pass(31_000)
    expect(await beat()).toMatchObject([{ did: 'typed' }])
    expect(POINTERS_ONLY.test(`${pointerLine(3)}${pointerLine(4)}`)).toBe(true)
    expect(POINTERS_ONLY.test(`${pointerLine(3)} and then`)).toBe(false)
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('an answer that lies only in the spool after a restart: nothing is typed', async () => {
    const { thread, n } = await begun()
    await beat()
    await turnStarts(thread)
    await take(thread)
    pass(1_000)
    const spooled = hookLine(thread, 'turn_ended', { closingText: closing([n]) })
    status(thread, 'idle')
    pass(120_000)
    replayed = false
    const restarted = serverOf()
    expect(await beat(restarted)).toEqual([])
    value(await hooks().record(thread, spooled))
    replayed = true
    expect(await beat(restarted)).toEqual([{ thread, did: 'idle' }])
    expect(core.typed).toHaveLength(1)
    await allAnswered(thread, [n])
  })

  test('a turn that ended with a subagent at work is left alone until its next turn', async () => {
    const { thread, n } = await begun()
    await beat()
    await turnStarts(thread)
    await take(thread)
    await turnEnds(thread, 'looking', true)
    pass(20 * 60_000)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    expect(core.typed).toHaveLength(1)
    await turnStarts(thread)
    await turnEnds(thread, closing([n]))
    await allAnswered(thread, [n])
  })
})

describe('the box of a fresh session', () => {
  const rule = '─'.repeat(40)
  const screen = (box: string) => ['', rule, `❯ ${box}`, rule, '  ? for shortcuts'].join('\n')

  // the box the trial's runner took for a draft on 2026-12-24
  test('the grey hint is no draft, and the prompt is ready', () => {
    expect(inputBoxText(screen('Try "how do I log an error?"'))).toBe('')
    expect(atPrompt(screen('Try "how do I log an error?"'))).toBe(true)
  })

  test('what he typed is one', () => {
    expect(inputBoxText(screen('Try "a" and then b'))).toBe('Try "a" and then b')
    expect(inputBoxText(screen('Try the other one'))).toBe('Try the other one')
  })
})

test('the loop says a failure once, and an empty pass does not take it back', async () => {
  const logged: string[] = []
  const passes: ThreadStep[][] = [
    [{ thread: 3, did: 'failed', why: 'no checkout' }],
    [],
    [{ thread: 3, did: 'failed', why: 'no checkout' }],
  ]
  const loop = threadsLoop(
    { intervalMs: 2_000, said: createSaid((line) => logged.push(line)) },
    { pass: async () => ok(passes.shift() ?? []) },
  )
  expect(value(await loop.run())).toBe('chat 3 failed')
  expect(value(await loop.run())).toBe('no chat waits')
  await loop.run()
  expect(logged).toEqual(['threads loop: chat 3: no checkout'])
  expect(loop.maxPasses).toBe(THREADS_LOOP.maxPasses)
})
