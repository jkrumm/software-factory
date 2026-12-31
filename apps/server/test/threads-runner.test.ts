import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { CHAT_MODEL } from './support/chat-model.ts'
import { defaultProject } from '@software-factory/contract/project'
import type { SpoolLine } from '@software-factory/contract/spool'
import type { TestCluster } from '@software-factory/tests/pg'
import { postgresPlanningStore } from '../src/adapters/postgres/planning-store.ts'
import { aboveStatusLine, atPrompt, inputBoxText } from '../src/adapters/programs/claude-code-screen.ts'
import { createSaid } from '../src/app/loops/runner.ts'
import { THREADS_LOOP, threadsLoop } from '../src/app/loops/threads.ts'
import { threadHooks } from '../src/app/thread-hooks.ts'
import { threadSessions, type ThreadStep } from '../src/app/thread-sessions.ts'
import { threads } from '../src/app/threads.ts'
import { threadWakes } from '../src/app/thread-wakes.ts'
import type { PlanLook } from '../src/domains/threads/news.ts'
import { readChatFacts } from '../src/read/chats.ts'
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
    revived: [] as (StartTerminal & { session: string })[],
    typed: [] as { text: string; force: boolean }[],
    answers: [] as Result<'typed' | 'busy'>[],
    /** the text in the input box, by key */
    box: new Map<string, string>(),
    startError: null as PortError | null,
    reviveError: null as PortError | null,
    /** what each terminal shows, by address; the same screen until a test changes it */
    screens: new Map<string, string>(),
    interrupted: [] as string[],
    closed: [] as string[],
    resumed: [] as string[],
    screen: async (address: string) => ok(core.screens.get(address) ?? 'the box'),
    interrupt: async (address: string) => {
      core.interrupted.push(address)
      return ok('stopped' as const)
    },
    resume: async ({ terminal }: { terminal: string; text: string }) => {
      core.resumed.push(terminal)
      return ok('continued' as const)
    },
    close: async (key: string) => {
      core.closed.push(key)
      core.terminals.delete(key)
      return ok(undefined)
    },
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
      // the first prompt reaches the agent as a typed line does
      if (input.prompt) core.typed.push({ text: input.prompt, force: true })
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
    revive: async (input: StartTerminal & { session: string }) => {
      core.revived.push(input)
      if (core.reviveError) return err(core.reviveError)
      const made = core.run(input.key)
      if (input.prompt) core.typed.push({ text: input.prompt, force: true })
      return ok({ ...made, wasRunning: false })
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
let charters: { parts: string[]; into: string }[]
let kicks: number
/** the accounts the picker would give, best first; a hit one is left out */
let accounts: string[]
let opens: Date | null
let hits: string[]
let contexts: number

const chatsOf = (listed: string[]) =>
  threads({
    model: CHAT_MODEL,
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
    account: async (except) => {
      // a reading may still show a walled account open: only `except` keeps it out
      const account = accounts.find((one) => one !== except) ?? null
      return ok({ account, opensAt: account === null ? opens : null })
    },
    hit: async (account) => {
      hits.push(account)
      return ok(undefined)
    },
    contextTokens: async () => ok(contexts),
    token: (thread) => threadToken(OWNER, thread),
    folder: async (path) => {
      folders.push(path)
      return ok(undefined)
    },
    charter: async (parts, into) => {
      charters.push({ parts: [...parts], into })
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
  charters = []
  kicks = 0
  accounts = ['max-2', 'max-3']
  opens = null
  hits = []
  contexts = 1_000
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
      prompt: `Message ${n} waits. Run: factory thread take`,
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

  test('a stop of his while the agent starts ends the turn its first line began', async () => {
    const { thread } = await begun()
    let open = () => {}
    core.gate = new Promise((resolve) => (open = resolve))
    const first = beat()
    while (core.started.length === 0) await Bun.sleep(5)
    value(await chats().stop(thread))
    open()
    await first
    expect(core.interrupted).toHaveLength(1)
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
    // a start writes the line's mark before it starts the program, which got the line as its first prompt
    await db.sql`UPDATE factory.thread_messages SET typed_at = ${now} WHERE n = ${n}`
    const { address } = core.run(`thread-${thread}`)
    pass(5_000)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    expect(core.typed).toEqual([])
    expect(core.started).toEqual([])
    expect(await sessions(thread)).toMatchObject([{ address, account: 'max-1', end_why: null }])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('a start whose agent came up and was not read types the line no second time', async () => {
    const { thread } = await begun()
    core.startError = portError('gone', 'state is unreadable')
    await beat()
    core.startError = null
    await beat()
    expect(core.typed).toHaveLength(1)
    await answers(thread)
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

const MIN = 60_000
const endWhys = async (thread: number) => (await sessions(thread)).map((row) => row.end_why)
/** a chat with one answered message, its agent live and at its prompt */
const settled = async () => {
  const chat = await begun()
  await beat()
  await answers(chat.thread)
  await beat()
  return chat
}
const transcript = async (thread: number) => {
  pass(1_000)
  await hook(thread, 'turn_ended', { transcriptPath: '/t.jsonl' })
}

describe('every product (`all`)', () => {
  test('a pass over 30 products is one query and starts nothing', async () => {
    for (let i = 0; i < 27; i++)
      await postgresPlanningStore(db.sql).saveProject({
        name: `product-${i}`,
        repo: `/src/product-${i}`,
        source: 'file',
        project: defaultProject(`product-${i}`),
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
    let transactions = 0
    const uow = composeUow(db.sql)
    const chats = threads({
      model: CHAT_MODEL,
      uow: {
        inTransaction: () => uow.inTransaction(),
        run: (work) => {
          transactions++
          return uow.run(work)
        },
      },
      clock,
      listed: ['all'],
      productsFile: async () => PRODUCTS,
      log: () => {},
    })
    expect(await beat(serverOf(['all'], chats.desk))).toEqual([])
    expect([transactions, core.started, core.looks]).toEqual([1, [], 0])
  })

  test('more than eight agents at once are said, eight are not', async () => {
    const said: number[] = []
    const desk = (agents: number) => async () =>
      ok({
        chats: Array.from({ length: agents }, (_, i) => ({
          thread: i + 1,
          product: 'argo',
          products: ['argo'],
          open: [],
          off: false,
          ended: null,
          session: { id: i + 1, address: `t${i}`, startedAt: now },
        })) as never,
        reposOf: () => ['argo'],
      })
    const runner = (agents: number) =>
      threadSessions({
        clock,
        uow: composeUow(db.sql),
        desk: desk(agents),
        // no terminal is found: a session just started is left as it is
        terminals: { ...core, findMany: async () => ok(new Map()) },
        spoolReplayed: () => true,
        crowded: async (n: number) => {
          said.push(n)
          return ok(true)
        },
      } as never)
    await runner(8).pass()
    const nine = runner(9)
    await nine.pass()
    await nine.pass()
    expect(said).toEqual([9])
  })
})

describe('a quiet agent', () => {
  test('is closed after 60 minutes, not at 59', async () => {
    const { thread } = await settled()
    pass(59 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    pass(MIN)
    expect(await beat()).toEqual([{ thread, did: 'ended' }])
    expect(await endWhys(thread)).toEqual(['quiet'])
    expect(core.closed).toEqual([`thread-${thread}`])
    expect(await beat()).toEqual([])
  })

  test('a subagent at work for 90 minutes keeps it', async () => {
    const { thread } = await begun()
    await beat()
    await turnStarts(thread)
    await turnEnds(thread, closing(await take(thread)), true)
    await beat()
    pass(90 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    expect(core.closed).toEqual([])
  })

  /** the foot of an idle Claude Code 2.1.358, once its remote flags brought the banner */
  const BANNER = [
    '⏺ Nine plans are open.',
    "  You've got mail · a letter from the Claude Code team",
    '─'.repeat(40),
    '❯\u00a0',
    '─'.repeat(40),
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
  ].join('\n')
  const shows = (thread: number, screen: string) =>
    core.screens.set(core.terminals.get(`thread-${thread}`)?.address ?? '', aboveStatusLine(screen))

  test('a banner that appears on a rested agent does not start the hour anew', async () => {
    const { thread } = await settled()
    pass(40 * MIN)
    shows(thread, BANNER)
    await beat()
    pass(19 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    pass(MIN)
    expect(await beat()).toEqual([{ thread, did: 'ended' }])
    expect(await endWhys(thread)).toEqual(['quiet'])
  })

  test('while the core says working, a change of the screen starts the hour anew', async () => {
    const { thread } = await settled()
    status(thread, 'working')
    pass(40 * MIN)
    shows(thread, BANNER)
    await beat()
    pass(40 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    pass(20 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'ended' }])
  })

  test('past 200,000 tokens of context it goes after 15 minutes, never during a turn', async () => {
    const { thread } = await settled()
    contexts = 200_001
    await transcript(thread)
    await turnStarts(thread)
    pass(16 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    await turnEnds(thread, 'done')
    pass(14 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    pass(2 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'ended' }])
    expect(await endWhys(thread)).toEqual(['quiet'])
  })

  test('a smaller context waits the whole hour', async () => {
    const { thread } = await settled()
    contexts = 200_000
    await transcript(thread)
    pass(20 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
  })

  test('text of his in the box keeps it', async () => {
    const { thread } = await settled()
    core.box.set(`thread-${thread}`, 'and one more thing')
    pass(3 * 60 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    expect(core.closed).toEqual([])
  })
})

describe('an ended chat', () => {
  test('his End closes its agent, and a message opens it with one fresh agent', async () => {
    const { thread } = await settled()
    value(await chats().end(thread, { agent: false }))
    expect(await beat()).toEqual([{ thread, did: 'ended' }])
    expect(await endWhys(thread)).toEqual(['asked'])
    pass(1_000)
    const n = await send(thread)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
    expect(core.started).toHaveLength(2)
  })

  test('one that closed its own chat may finish its turn, for two minutes', async () => {
    const { thread } = await settled()
    const n = await send(thread)
    await beat()
    await turnStarts(thread)
    await take(thread)
    value(
      await chats().end(thread, { agent: true, lines: { out: `message ${n}`, waits: 'nothing', yours: 'nothing' } }),
    )
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    pass(2 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'ended' }])
  })
})

describe('a full account', () => {
  const wall = async (thread: number) => {
    await turnStarts(thread)
    await take(thread)
    pass(1_000)
    await hook(thread, 'limit_stop')
    status(thread, 'idle')
  }

  test('is marked, the agent is closed and a new one on another account is typed the message again', async () => {
    const { thread, n } = await begun()
    await beat()
    await wall(thread)
    pass(1_000)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
    expect(hits).toEqual(['max-2'])
    expect(await sessions(thread)).toMatchObject([
      { account: 'max-2', end_why: 'account' },
      { account: 'max-3', end_why: null },
    ])
    expect(lines()).toEqual([pointerLine(n), pointerLine(n)])
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('with no other account the message says when one opens, and goes in by itself then', async () => {
    const { thread, n } = await begun()
    accounts = ['max-2']
    opens = new Date(T0.getTime() + 3 * 60 * MIN)
    await beat()
    await wall(thread)
    pass(1_000)
    expect(await beat()).toMatchObject([{ did: 'held' }])
    expect(await heldWhy(n)).toMatch(/^no account until \d\d:\d\d$/)
    expect(await endWhys(thread)).toEqual(['account'])
    pass(30 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
    expect(await heldWhy(n)).toBeNull()
  })
})

/** a turn begins and nothing more is heard of it */
const hangs = async (thread: number) => {
  await turnStarts(thread)
  await beat()
  pass(21 * MIN)
  return beat()
}

describe('a hung agent', () => {
  test('a turn with no sign for 20 minutes is interrupted and replaced', async () => {
    const { thread, n } = await begun()
    await beat()
    await turnStarts(thread)
    await beat()
    pass(19 * MIN)
    expect(await beat()).toEqual([{ thread, did: 'idle' }])
    const { address } = core.terminals.get(`thread-${thread}`) ?? { address: '' }
    pass(MIN)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
    expect(core.interrupted).toEqual([address])
    expect(await endWhys(thread)).toEqual(['hang', null])
  })

  test('three lines without an answer at the prompt are a hang', async () => {
    const { thread } = await begun()
    await beat()
    for (let i = 0; i < 2; i++) {
      pass(31_000)
      await beat()
    }
    expect(core.typed).toHaveLength(3)
    pass(31_000)
    await beat()
    expect(await endWhys(thread)).toEqual(['hang', null])
  })

  test('after three starts there is no fourth, until he writes again', async () => {
    const { thread, n } = await begun()
    await beat()
    await hangs(thread)
    await hangs(thread)
    expect(await hangs(thread)).toMatchObject([{ did: 'held' }])
    expect(core.started).toHaveLength(3)
    expect(await heldWhy(n)).toBe('stuck: 3 agents in a row hung')
    pass(60 * MIN)
    expect(await beat()).toMatchObject([{ did: 'held' }])
    expect(core.started).toHaveLength(3)
    const more = await send(thread)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n, more], started: true }])
    expect(core.started).toHaveLength(4)
  })

  test('after three starts a new comment on the chat is a fourth start', async () => {
    const { thread, n } = await begun()
    await beat()
    await hangs(thread)
    await hangs(thread)
    expect(await hangs(thread)).toMatchObject([{ did: 'held' }])
    expect(core.started).toHaveLength(3)
    pass(60 * MIN)
    const comment = value(
      await composeUow(db.sql).run(async ({ threads }) => ({
        ok: true as const,
        value: await threads.add({
          id: `annotation:${++sent}`,
          thread,
          plan: null,
          author: 'owner',
          kind: 'comment',
          to: null,
          text: 'why',
          at: now,
        }),
      })),
    )
    if (comment === null) throw new Error('the comment was not stored')
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n, comment.n], started: true }])
    expect(core.started).toHaveLength(4)
  })

  test('Try again starts the count anew', async () => {
    const { thread, n } = await begun()
    await beat()
    await hangs(thread)
    await hangs(thread)
    await hangs(thread)
    value(await chats().retry(thread))
    expect(await heldWhy(n)).toBeNull()
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
  })

  test('a server restart in the 15th minute does not start the 20 anew', async () => {
    const { thread } = await begun()
    await beat()
    await turnStarts(thread)
    await beat()
    pass(15 * MIN)
    await beat()
    pass(5 * MIN)
    expect(await beat(serverOf())).toMatchObject([{ did: 'typed', started: true }])
    expect(await endWhys(thread)).toEqual(['hang', null])
  })
})

describe('an API error', () => {
  const fails = async (thread: number) => {
    await turnStarts(thread)
    pass(1_000)
    await hook(thread, 'api_error', { error: 'overloaded' })
    status(thread, 'blocked')
  }

  test('is continued after 60 seconds, and an answer heals it', async () => {
    const { thread, n } = await begun()
    await beat()
    await take(thread)
    await fails(thread)
    pass(59_000)
    expect(await beat()).toMatchObject([{ did: 'held' }])
    expect(core.resumed).toEqual([])
    pass(1_000)
    expect(await beat()).toEqual([{ thread, did: 'resumed' }])
    expect(await beat()).toMatchObject([{ did: 'held' }])
    await answers(thread)
    await allAnswered(thread, [n])
    expect(core.resumed).toHaveLength(1)
    expect(await endWhys(thread)).toEqual([null])
  })

  test('one that does not heal is given up after three', async () => {
    const { thread, n } = await begun()
    await beat()
    await take(thread)
    for (let i = 0; i < 3; i++) {
      await fails(thread)
      pass(60_000)
      expect(await beat()).toEqual([{ thread, did: 'resumed' }])
    }
    await fails(thread)
    pass(60_000)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
    expect(await endWhys(thread)).toEqual(['crash', null])
  })
})

describe('a chat that goes off', () => {
  test('its agent is closed when its product leaves the list, and none is started', async () => {
    const { thread } = await begun()
    await beat()
    const off = serverOf(['software-factory'])
    expect(await beat(off)).toEqual([{ thread, did: 'ended' }])
    expect(await endWhys(thread)).toEqual(['asked'])
    expect(await beat(off)).toEqual([])
    expect(core.started).toHaveLength(1)
  })
})

describe('an empty list and a draft', () => {
  test('with nothing listed, a chat over several products is closed too', async () => {
    const { thread } = await begun(null, ['argo', 'software-factory'])
    await beat()
    const off = serverOf([])
    expect(await beat(off)).toEqual([{ thread, did: 'ended' }])
    expect(await endWhys(thread)).toEqual(['asked'])
    expect(core.started).toHaveLength(1)
  })

  test('his draft in the box of an agent stopped on an API error is never closed away', async () => {
    const { thread } = await begun()
    await beat()
    await turnStarts(thread)
    await take(thread)
    pass(1_000)
    await hook(thread, 'api_error', { error: 'overloaded' })
    status(thread, 'blocked')
    core.box.set(`thread-${thread}`, 'wait, one thing')
    await beat()
    pass(30 * MIN)
    expect(await beat()).toMatchObject([{ did: 'held' }])
    expect([core.closed, core.resumed]).toEqual([[], []])
  })
})

describe('the model of a chat', () => {
  const haiku = { tier: 'haiku', effort: 'low' } as const
  const transcript = '/home/.claude/projects/-src-argo/0f0f0f0f-aaaa-bbbb-cccc-000000000001.jsonl'
  const settled = async () => {
    const { thread, n } = await begun()
    await beat()
    pass(1_000)
    await hook(thread, 'turn_started', { transcriptPath: transcript })
    await answers(thread)
    return { thread, n }
  }

  test('a choice holds from his next message: the same talk is resumed on it, and no change of agent is shown', async () => {
    const { thread } = await settled()
    value(await chats().setSeat(thread, haiku))
    pass(60_000)
    await beat()
    // nothing waits: the agent stays as it is
    expect(core.revived).toEqual([])
    const n = await send(thread)
    expect(await beat()).toEqual([{ thread, did: 'typed', ns: [n], started: true }])
    expect(core.revived).toHaveLength(1)
    expect(core.revived[0]).toMatchObject({
      session: '0f0f0f0f-aaaa-bbbb-cccc-000000000001',
      tier: 'haiku',
      effort: 'low',
      prompt: `Message ${n} waits. Run: factory thread take`,
    })
    expect(core.closed).toContain(`thread-${thread}`)
    const page = value(await chats().read(thread, {}))
    expect(page.renewals).toEqual([])
    expect(page.seat).toMatchObject({ chosen: haiku, session: { seat: haiku } })
  })

  test('a running turn is not ended for it, and the message waits for the successor', async () => {
    const { thread } = await settled()
    await send(thread)
    await beat()
    await turnStarts(thread)
    value(await chats().setSeat(thread, haiku))
    await send(thread)
    const typed = core.typed.length
    expect(await beat()).toEqual([{ thread, did: 'held', why: 'another model waits for the turn to end' }])
    expect(core.typed.length).toBe(typed)
    expect(core.revived).toEqual([])
  })

  test('the choice survives a fresh agent, and giving it back resumes on the factory choice', async () => {
    const { thread } = await begun()
    value(await chats().setSeat(thread, haiku))
    await beat()
    expect(core.started[0]).toMatchObject(haiku)
    core.terminals.clear()
    pass(60_000)
    await send(thread)
    await beat()
    expect(core.started.at(-1)).toMatchObject(haiku)
    value(await chats().setSeat(thread, null))
    expect(value(await chats().read(thread, {})).seat.chosen).toBeNull()
  })

  test('a resume that fails is tried again with the talk, then a fresh agent takes over and the change is shown', async () => {
    const { thread } = await settled()
    value(await chats().setSeat(thread, haiku))
    core.reviveError = portError('timeout', 'the core did not answer')
    await send(thread)
    for (const tried of [1, 2]) {
      await beat()
      expect(core.revived.map((one) => one.session)).toHaveLength(tried)
      core.terminals.clear()
      pass(60_000)
    }
    expect(new Set(core.revived.map((one) => one.session))).toEqual(new Set(['0f0f0f0f-aaaa-bbbb-cccc-000000000001']))
    const started = core.started.length
    await beat()
    expect(core.started).toHaveLength(started + 1)
    expect(value(await chats().read(thread, {})).renewals.map((one) => one.why)).toEqual(['seat'])
  })

  test('with no transcript to resume, a fresh agent takes the choice over', async () => {
    const { thread } = await begun()
    await beat()
    await answers(thread)
    value(await chats().setSeat(thread, haiku))
    pass(60_000)
    await send(thread)
    await beat()
    expect(core.revived).toEqual([])
    expect(core.started.at(-1)).toMatchObject(haiku)
    expect(value(await chats().read(thread, {})).renewals.map((one) => one.why)).toEqual(['seat'])
  })
})

describe('the read of a chat', () => {
  test('shows one entry for each change of agent, none for an end that nothing followed', async () => {
    const { thread } = await settled()
    pass(61 * MIN)
    await beat()
    const renewals = async () => value(await chats().read(thread, {})).renewals
    expect(await renewals()).toEqual([])
    pass(MIN)
    await send(thread)
    await beat()
    expect(await renewals()).toMatchObject([{ why: 'quiet', account: 'max-2' }])
    await answers(thread)
    await beat()
    pass(61 * MIN)
    await beat()
    expect(await renewals()).toHaveLength(1)
  })
})

describe('what the agent of a chat is at', () => {
  const agent = async (thread: number) => value(await chats().read(thread, {})).agent
  const changes = async () =>
    Number((await db.sql`SELECT count(*) AS n FROM factory.changes WHERE kind = 'thread' AND subject = 'agent'`)[0].n)

  test('each state comes from its hooks, since it began', async () => {
    const { thread } = await begun()
    expect(await agent(thread)).toBeNull()
    await beat()
    expect(await agent(thread)).toEqual({
      session: `thread-${thread}`,
      state: 'starting',
      since: T0,
      background: false,
    })
    await hook(thread, 'session_started')
    expect((await agent(thread))?.state).toBe('starting')
    await turnStarts(thread)
    const began = now
    expect(await agent(thread)).toMatchObject({ state: 'working', since: began })
    pass(1_000)
    await hook(thread, 'session_started')
    expect(await agent(thread)).toMatchObject({ state: 'working', since: began })
    await turnEnds(thread, 'on it', true)
    expect(await agent(thread)).toMatchObject({ state: 'helpers', background: true })
    pass(1_000)
    await hook(thread, 'turn_ended', { backgroundTasks: false })
    expect(await agent(thread)).toMatchObject({ state: 'resting', since: now, background: false })
    pass(1_000)
    await hook(thread, 'api_error', { error: 'overloaded' })
    expect(await agent(thread)).toMatchObject({ state: 'error', since: now })
    pass(1_000)
    await hook(thread, 'session_ended')
    expect(await agent(thread)).toBeNull()
  })

  test('a start that fails says so from the first time on, and three leave no agent', async () => {
    const { thread, n } = await begun()
    core.startError = portError('gone', 'ended before the agent reported')
    for (let tries = 1; tries <= 3; tries++) {
      expect(await beat()).toMatchObject([{ did: 'failed' }])
      expect(await heldWhy(n)).toBe('its agent did not start, tried again')
      expect((await agent(thread))?.state).toBe('starting')
      core.terminals.clear()
      pass(31_000)
    }
    expect(await beat()).toMatchObject([{ did: 'held' }])
    expect(await heldWhy(n)).toBe('stuck: 3 agents in a row did not start')
    expect(await agent(thread)).toBeNull()
    core.startError = null
    value(await chats().retry(thread))
    await beat()
    expect(await heldWhy(n)).toBeNull()
  })

  test('a hook makes one change, a new picture of the screen none', async () => {
    const { thread } = await begun()
    await beat()
    await turnStarts(thread)
    let before = await changes()
    pass(1_000)
    await hook(thread, 'api_error', { error: 'overloaded' })
    expect(await changes()).toBe(before + 1)
    await hook(thread, 'turn_started')
    pass(1_000)
    await turnStarts(thread)
    await beat()
    before = await changes()
    for (let i = 0; i < 10; i++) {
      core.screens.set(core.terminals.get(`thread-${thread}`)?.address ?? '', `picture ${i}`)
      pass(1_000)
      await beat()
    }
    expect(await changes()).toBe(before)
  })

  test('a turn that starts by itself takes the model error back', async () => {
    const { thread, n } = await begun()
    await beat()
    await take(thread)
    await turnStarts(thread)
    pass(1_000)
    await hook(thread, 'api_error', { error: 'overloaded' })
    status(thread, 'blocked')
    await beat()
    await turnStarts(thread)
    expect(await heldWhy(n)).toBeNull()
  })

  test('a model error and a terminal that takes nothing are said', async () => {
    const { thread, n } = await begun()
    await beat()
    await take(thread)
    await turnStarts(thread)
    pass(1_000)
    await hook(thread, 'api_error', { error: 'overloaded' })
    status(thread, 'blocked')
    await beat()
    expect(await heldWhy(n)).toBe('its model gave an error, tried again')
    pass(60_000)
    expect(await beat()).toEqual([{ thread, did: 'resumed' }])
    expect(await heldWhy(n)).toBeNull()
    await answers(thread)
    const more = await send(thread)
    core.answers.push(ok('busy'))
    await beat()
    expect(await heldWhy(more)).toBe('its terminal waits for something')
    await beat()
    expect(await heldWhy(more)).toBeNull()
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
    await beat()
    pass(30_000)
    core.answers.push(err(portError('timeout', 'uncertain: the core did not answer')))
    expect(await beat()).toMatchObject([{ did: 'typed' }])
    pass(2_000)
    await beat()
    expect(core.typed).toHaveLength(2)
    pass(30_000)
    await beat()
    expect(core.typed).toHaveLength(3)
    await answers(thread)
    await allAnswered(thread, [n])
  })

  test('a send that was refused is said and typed on the next pass', async () => {
    const { thread, n } = await begun()
    await beat()
    pass(30_000)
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
    expect(await said(thread)).toEqual([
      ['news', n],
      ['answer', n],
    ])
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

// the idle chat of 2026-12-26 whose hour began anew at 56 and at 60 minutes
test('a redrawn status line is no change of the screen, a word in the box or above it is one', () => {
  const rule = '─'.repeat(40)
  const seen = (over: { said?: string; box?: string; status?: string }) =>
    aboveStatusLine(
      [
        over.said ?? '[#79] three wait',
        rule,
        `❯ ${over.box ?? ''}`,
        rule,
        over.status ?? '  88% | 56min',
        '  argo',
      ].join('\n'),
    )
  expect(seen({ status: '  88% cold | 1h 0min' })).toBe(seen({}))
  expect(seen({ said: '[#80] two wait' })).not.toBe(seen({}))
  expect(seen({ box: 'a draft' })).not.toBe(seen({}))
  // no input box: all of it counts
  for (const whole of ['a start in progress', [rule, 'a table', rule, 'its end'].join('\n')])
    expect(aboveStatusLine(whole)).toBe(whole)
})

test('a wake that fails holds no chat back', async () => {
  let served = 0
  const loop = threadsLoop(
    { intervalMs: 2_000, said: createSaid(() => {}) },
    {
      wake: async () => err(portError('timeout', 'the plan read')),
      pass: async () => {
        served++
        return ok([])
      },
    },
  )
  expect((await loop.run()).ok).toBe(false)
  expect(served).toBe(1)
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
    { wake: async () => ok([]), pass: async () => ok(passes.shift() ?? []) },
  )
  expect(value(await loop.run())).toBe('chat 3 failed')
  expect(value(await loop.run())).toBe('no chat waits')
  await loop.run()
  expect(logged).toEqual(['threads loop: chat 3: no checkout'])
  expect(loop.maxPasses).toBe(THREADS_LOOP.maxPasses)
})

// --- what wakes a chat on its own ---------------------------------------------------------------------------------

/** where the plans stand, as the record would say it */
let looks: PlanLook[]
let reads: number

const wakesOf = (listed = ['argo', 'software-factory']) =>
  threadWakes({
    clock,
    uow: composeUow(db.sql),
    chats: chatsOf(listed).list,
    questions: async () => [],
    news: async (refs) => {
      reads++
      return looks.filter((look) => refs.includes(look.ref))
    },
  })
let wakes: ReturnType<typeof wakesOf>
/** a minute later the plans are read again */
const woken = async (runner = wakes) => {
  pass(61_000)
  return value(await runner.tick())
}
const hold = async (thread: number, plan: string) => {
  await db.sql`INSERT INTO factory.thread_plans (thread, project, plan, since) VALUES (${thread}, 'argo', ${plan}, ${now})`
}
const look = (plan: string, state: PlanLook['state'], since = now): PlanLook => ({
  ref: `argo/${plan}`,
  name: plan,
  state,
  // open work unless it is over, so these chats are not asked to close
  holds: state !== 'over',
  until: null,
  since,
  rows: state === 'stopped' ? [{ key: 'a-one', title: 'the first step', why: 'its lead is gone' }] : [],
  card: null,
  still: null,
})
const news = async (
  thread: number,
): Promise<{ n: number; id: string; author: string; plan: string | null; text: string }[]> =>
  (
    await db.sql`SELECT n::int AS n, id, author, plan, text FROM factory.thread_messages
      WHERE thread = ${thread} AND author = 'factory' ORDER BY n`
  ).map((row: { n: number; id: string; author: string; plan: string | null; text: string }) => row)
/** a chat whose first message is answered and whose agent is gone, so what follows is what wakes it */
const quietChat = async () => {
  const { thread } = await begun()
  await beat()
  await answers(thread)
  return thread
}

describe('a plan wakes its chat', () => {
  beforeEach(() => {
    looks = []
    reads = 0
    wakes = wakesOf()
  })

  test('that ends wakes once, also over two restarts', async () => {
    const thread = await quietChat()
    await hold(thread, 'talk')
    looks = [look('talk', 'other')]
    expect(await woken()).toEqual([])
    looks = [look('talk', 'over')]
    expect(await woken()).toEqual([thread])
    expect(await woken(wakesOf())).toEqual([])
    expect(await woken(wakesOf())).toEqual([])
    const [message, ...more] = await news(thread)
    expect(more).toEqual([])
    expect(message).toMatchObject({ plan: 'argo/talk', id: expect.stringMatching(/^plan:argo\/talk:over:/) })
    expect(message?.text).toStartWith('Plan talk (argo/talk) is over since')
  })

  test('that stops, goes on and stops again wakes twice; the text names the rows and why', async () => {
    const thread = await quietChat()
    await hold(thread, 'talk')
    for (const state of ['stopped', 'stopped', 'other', 'stopped'] as const) {
      looks = [look('talk', state)]
      await woken()
    }
    const stored = await news(thread)
    expect(stored).toHaveLength(2)
    expect(stored[0]?.text).toContain('- a-one: the first step: its lead is gone')
  })

  test('that stops twice with no time of its own wakes twice', async () => {
    const thread = await quietChat()
    await hold(thread, 'talk')
    for (const state of ['stopped', 'other', 'stopped'] as const) {
      looks = [{ ...look('talk', state), since: null }]
      await woken()
    }
    expect(await news(thread)).toHaveLength(2)
  })

  test('with a step standing still is told once, by night too, and the next one three hours later', async () => {
    const thread = await quietChat()
    await hold(thread, 'talk')
    await hold(thread, 'walk')
    now = new Date(2026, 11, 27, 2, 0)
    // its agent has rested for days: it is closed, so the message is one start
    await beat()
    expect(core.terminals.size).toBe(0)
    const still = (plan: string, id: string): PlanLook => ({
      ...look(plan, 'other'),
      still: { id, key: `${plan}-one`, title: 'the step', words: 'held by the host (load)', since: now, behind: 2 },
    })
    looks = [still('talk', 'issue_1'), still('walk', 'issue_2')]
    expect(await woken()).toEqual([thread])
    expect((await news(thread)).map((one) => one.id)).toEqual(['plan:argo/talk:held:issue_1'])
    expect(await beat()).toMatchObject([{ thread }])
    expect(core.started.length + core.revived.length).toBe(2)
    expect(await woken()).toEqual([])
    expect(await woken(wakesOf())).toEqual([])
    await answers(thread)
    pass(2 * 3_600_000)
    expect(await woken()).toEqual([])
    pass(3_600_000)
    expect(await woken()).toEqual([thread])
    expect((await news(thread)).map((one) => one.id)).toEqual([
      'plan:argo/talk:held:issue_1',
      'plan:argo/walk:held:issue_2',
    ])
    await answers(thread)
    pass(4 * 3_600_000)
    expect(await woken(wakesOf())).toEqual([])
    const pages: unknown[] = await db.sql`SELECT 1 FROM factory.checkpoint_pages`
    expect(pages).toHaveLength(0)
  })

  test('that he paused, or that no chat holds, wakes none', async () => {
    const thread = await quietChat()
    looks = [look('elsewhere', 'stopped')]
    expect(await woken()).toEqual([])
    expect(reads).toBe(0)
    await hold(thread, 'talk')
    // a paused plan reads as no news (`read/plan-news.ts`)
    looks = [look('talk', 'other')]
    expect(await woken()).toEqual([])
    expect(await news(thread)).toEqual([])
  })

  test('that was over or stopped before the news began is seen, not told', async () => {
    const thread = await quietChat()
    await hold(thread, 'talk')
    await db.sql`UPDATE factory.thread_plans SET seen = 'adopt'`
    looks = [look('talk', 'stopped')]
    expect(await woken()).toEqual([])
    expect(await woken()).toEqual([])
    looks = [look('talk', 'over')]
    expect(await woken()).toEqual([thread])
  })

  test('five that end in one minute are one typed line', async () => {
    const thread = await quietChat()
    const plans = ['a', 'b', 'c', 'd', 'e']
    for (const plan of plans) await hold(thread, plan)
    looks = plans.map((plan) => look(plan, 'over'))
    const typed = core.typed.length
    expect(await woken()).toEqual(plans.map(() => thread))
    await beat()
    expect(core.typed.length).toBe(typed + 1)
    expect(await take(thread)).toHaveLength(5)
  })

  test('the plans are read once a minute', async () => {
    const thread = await quietChat()
    await hold(thread, 'talk')
    looks = [look('talk', 'other')]
    await woken()
    pass(2_000)
    await wakes.tick()
    expect(reads).toBe(1)
  })

  test('an ended chat is opened by a plan that stops, not by one that is over', async () => {
    const thread = await quietChat()
    await hold(thread, 'done')
    await hold(thread, 'stuck')
    await db.sql`UPDATE factory.threads SET ended_at = ${now} WHERE thread = ${thread}`
    looks = [look('done', 'over')]
    expect(await woken()).toEqual([])
    looks = [look('stuck', 'stopped')]
    expect(await woken()).toEqual([thread])
    const [row] = await db.sql`SELECT ended_at FROM factory.threads WHERE thread = ${thread}`
    expect(row.ended_at).toBeNull()
  })
})

describe('the clock', () => {
  const every = (thread: number, input: Record<string, string | boolean | undefined> = {}) =>
    chats().rhythm(thread, {
      every: '60m',
      until: '2026-12-27',
      from: undefined,
      to: undefined,
      what: 'read the throughput',
      ...input,
    })
  /** `hours` on, the clock looks; an agent that was waiting answers */
  const hour = async (runner = wakesOf()) => {
    pass(3_600_000)
    return value(await runner.tick())
  }
  const answer = async (thread: number, text = 'answer') => {
    await beat()
    await turnStarts(thread)
    const ns = await take(thread)
    await turnEnds(thread, ns.map((n) => `[#${n}]\n${text}`).join('\n'))
  }

  test('hourly over three hours with two server restarts is three messages', async () => {
    const thread = await quietChat()
    value(await every(thread))
    for (let at = 0; at < 3; at++) {
      expect(await hour()).toEqual([thread])
      await answer(thread)
    }
    expect((await news(thread)).map((m) => m.text.split('\n')[0])).toEqual(
      Array(3).fill('Rhythm: every 1h until 2026-12-27. Look now: read the throughput'),
    )
  })

  test('a look that is still open skips the next, and a missed one is never made up', async () => {
    const thread = await quietChat()
    value(await every(thread))
    expect(await hour()).toEqual([thread])
    expect(await hour()).toEqual([])
    await answer(thread)
    pass(5 * 3_600_000 + 30 * 60_000)
    expect(value(await wakesOf().tick())).toEqual([])
    expect(await news(thread)).toHaveLength(1)
  })

  test('outside its hours it looks not', async () => {
    const thread = await quietChat()
    const zoned = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23' })
    const from = `${zoned.format(new Date(now.getTime() + 2 * 3_600_000))}:00`
    const to = `${zoned.format(new Date(now.getTime() + 4 * 3_600_000))}:00`
    value(await every(thread, { from, to }))
    const told: number[] = []
    for (let at = 1; at <= 5; at++) {
      told.push((await hour()).length)
      if (told.at(-1)) await answer(thread)
    }
    expect(told).toEqual([0, 1, 1, 0, 0])
  })

  test('the end date stops it and says so once', async () => {
    const thread = await quietChat()
    value(await every(thread, { until: '2026-12-25' }))
    pass(2 * 86_400_000)
    expect(value(await wakesOf().tick())).toEqual([thread])
    expect(value(await wakesOf().tick())).toEqual([])
    const stored = await news(thread)
    expect(stored).toHaveLength(1)
    expect(stored[0]?.text).toStartWith('The rhythm ended on 2026-12-25')
    expect(value(await chats().read(thread, {})).rhythm).toBeNull()
  })

  /** the host's time of day, `hours` from now */
  const clockAt = (hours: number) =>
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(
      new Date(now.getTime() + hours * 3_600_000),
    )

  test('the read carries it; without an end date it is refused; off takes it away', async () => {
    const thread = await quietChat()
    for (const bad of [
      { until: undefined },
      { until: '2027-03-01' },
      { until: '2026-12-01' },
      { every: '9m' },
      { every: '8d' },
      { from: '07:00' },
      // a daily look keeps its time of day, so these hours are never met
      { every: '1d', from: clockAt(2), to: clockAt(3) },
    ])
      expect(await every(thread, bad)).toMatchObject({ ok: false, error: { kind: 'text' } })
    expect(value(await every(thread)).rhythm).toMatchObject({
      every: '1h',
      until: '2026-12-27',
      last: null,
      next: new Date(now.getTime() + 3_600_000),
    })
    await hour()
    expect(value(await chats().read(thread, {})).rhythm?.last).toEqual(now)
    value(await every(thread, { off: true }))
    expect(value(await chats().read(thread, {})).rhythm).toBeNull()
  })

  test('an answer that begins with "Nothing new" raises no dot, another one does', async () => {
    const thread = await quietChat()
    value(await chats().markRead(thread, 1_000_000))
    value(await every(thread))
    const isNew = async () => {
      const list = value(await chats().list())
      const [facts] = await readChatFacts(db.sql, list, async () => new Map())
      return facts?.new
    }
    await hour()
    await answer(thread, 'Nothing new.')
    expect(await isNew()).toBe(false)
    await hour()
    await answer(thread, 'The queue stopped.')
    expect(await isNew()).toBe(true)
  })

  test('a look that falls due during a turn is not typed into it, and goes to a fresh agent after', async () => {
    const thread = await quietChat()
    value(await every(thread))
    const typed = core.typed.length
    await turnStarts(thread)
    await hour()
    expect(await beat()).toMatchObject([{ thread, did: 'held' }])
    expect(core.typed.length).toBe(typed)
    await turnEnds(thread, 'done')
    expect(await beat()).toMatchObject([{ thread, did: 'typed', started: true }])
    expect(await sessions(thread)).toMatchObject([{ end_why: 'fresh' }, { end_why: null }])
  })

  test('each look starts a fresh agent, under an hour too', async () => {
    const thread = await quietChat()
    value(await every(thread))
    await hour()
    expect(await beat()).toMatchObject([{ thread, did: 'typed', started: true }])
    expect(await sessions(thread)).toMatchObject([{ end_why: 'fresh' }, { end_why: null }])
    await answer(thread)
    value(await every(thread, { every: '30m' }))
    pass(30 * 60_000)
    await wakesOf().tick()
    await beat()
    expect(await sessions(thread)).toMatchObject([{ end_why: 'fresh' }, { end_why: 'fresh' }, { end_why: null }])
  })

  test('a look within 30 minutes of a message of his goes to the running agent, the next one to a fresh agent', async () => {
    const thread = await quietChat()
    value(await every(thread, { every: '30m' }))
    pass(20 * 60_000)
    value(await chats().send(thread, { id: `m${++sent}`, text: 'his words', author: 'owner' }))
    await answer(thread)
    const before = (await sessions(thread)).length
    const look = async (minutes: number) => {
      pass(minutes * 60_000)
      expect(value(await wakesOf().tick())).toEqual([thread])
      await beat()
      return sessions(thread)
    }
    expect(await look(10)).toHaveLength(before)
    await answer(thread)
    const after = await look(30)
    expect(after).toHaveLength(before + 1)
    expect(after.at(-2)).toMatchObject({ end_why: 'fresh' })
  })
})

describe('a chat marked as new', () => {
  test('is new again, and reading it takes that back', async () => {
    const { thread, n } = await begun()
    await beat()
    await turnStarts(thread)
    await take(thread)
    await turnEnds(thread, closing([n]))
    value(await chats().markRead(thread, 1_000_000))
    const isNew = async () => {
      const [facts] = await readChatFacts(db.sql, value(await chats().list()), async () => new Map())
      return facts?.new
    }
    expect(await isNew()).toBe(false)
    const marks = value(await chats().markUnread(thread))
    expect(await isNew()).toBe(true)
    value(await chats().markRead(thread, marks.readN + 1_000))
    expect(await isNew()).toBe(false)
  })
})

// --- the steps of a plan that are done are told ------------------------------------------------------------------------

describe('the steps of a plan that are done are told', () => {
  /** the plan's steps close from here: after the day the news begins, and after the chat holds the plan */
  let t0 = new Date('2026-12-31T12:00:00Z')
  const minutes = (m: number) => new Date(t0.getTime() + m * 60_000)
  /** a read of the plans at minute m from t0; the plans are read a minute apart, so the reads are too */
  const tick = async (m: number) => {
    now = minutes(m)
    return value(await wakes.tick())
  }
  const built = async (thread: number) => (await news(thread)).filter((one) => one.id.includes(':built:'))
  const closed = async (id: string, at: Date, opts: { look?: string; plan?: string } = {}) => {
    await db.sql`INSERT INTO factory.issues (id, repo, state, outcome, closed_at, plan, version)
      VALUES (${id}, 'argo', 'closed', 'done', ${at}, ${opts.plan ?? 'argo/talk'}, 1)`
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, actor, result, version, to_state, payload, at)
      VALUES (${`filed_${id}`}, ${id}, ${`filed:${id}`}, 'filed', 'owner', 'applied', 1, 'queued', ${{ title: `Step of ${id}` }}, ${at})`
    if (opts.look === undefined) return
    await db.sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, actor, result, version, to_state, payload, at)
      VALUES (${`ship_${id}`}, ${id}, ${`ship-${id}`}, 'shipped', 'lead', 'applied', 2, 'watching', ${{ result: 'Mail saves at once.', look: opts.look }}, ${at})`
  }
  /** a chat that holds the talk plan, with the plan's steps to close from now */
  const holdingTalk = async () => {
    const thread = await quietChat()
    await hold(thread, 'talk')
    looks = [look('talk', 'other')]
    t0 = now
    return thread
  }

  beforeEach(() => {
    looks = []
    reads = 0
    wakes = wakesOf()
    now = new Date('2026-12-31T12:00:00Z')
  })

  test('three steps closed in 40 minutes are one message an hour after the first; the next three hours after that', async () => {
    const thread = await holdingTalk()
    await closed('issue_901', minutes(0))
    await closed('issue_902', minutes(20))
    await closed('issue_903', minutes(40))
    expect(await tick(19)).toEqual([])
    expect(await tick(20)).toEqual([])
    expect(await tick(59)).toEqual([])
    expect(await tick(60)).toEqual([thread])
    const [first, ...more] = await built(thread)
    expect(more).toEqual([])
    expect(first).toMatchObject({ plan: 'argo/talk', id: `plan:argo/talk:built:${minutes(59).toISOString()}` })
    expect(first?.text).toBe(
      'Plan talk (argo/talk): 3 steps are done since the last word:\n' +
        '- done: Step of issue_901 (issue_901)\n' +
        '- done: Step of issue_902 (issue_902)\n' +
        '- done: Step of issue_903 (issue_903)',
    )
    await answers(thread)
    await closed('issue_904', minutes(61))
    expect(await tick(239)).toEqual([])
    expect(await tick(240)).toEqual([thread])
    const second = (await built(thread))[1]
    expect(second?.text).toBe(
      'Plan talk (argo/talk): 1 step is done since the last word:\n- done: Step of issue_904 (issue_904)',
    )
  })

  test('with a look address on one of its ships it comes 20 minutes after the first close, and the next one an hour after the last', async () => {
    const thread = await holdingTalk()
    await closed('issue_911', minutes(0), { look: '/mail' })
    await closed('issue_912', minutes(20), { look: '/set' })
    expect(await tick(19)).toEqual([])
    expect(await tick(20)).toEqual([thread])
    const [first] = await built(thread)
    expect(first?.text).toContain('- done: Step of issue_911 (issue_911): Mail saves at once. · /mail')
    expect(first?.text).not.toContain('issue_912')
    // not while the message is unanswered
    expect(await tick(85)).toEqual([])
    await answers(thread)
    expect(await tick(86)).toEqual([thread])
    expect(await built(thread)).toHaveLength(2)
  })

  test('a loopback look address changes nothing: the hour after the first close', async () => {
    const thread = await holdingTalk()
    await closed('issue_921', minutes(0), { look: 'http://127.0.0.1:4000/mail' })
    expect(await tick(20)).toEqual([])
    expect(await tick(59)).toEqual([])
    expect(await tick(60)).toEqual([thread])
  })

  test('an Issue the chat filed on a message of his is not in its steps', async () => {
    const thread = await holdingTalk()
    await closed('issue_931', minutes(0))
    await closed('issue_932', minutes(0))
    await db.sql`INSERT INTO factory.thread_acts (thread, act, target, message, at)
      VALUES (${thread}, 'issue.new', 'issue_931', (SELECT min(n) FROM factory.thread_messages WHERE thread = ${thread}), ${t0})`
    // the Issue the chat filed is news of its order, which wakes it too: the steps' message is the one checked here
    await tick(60)
    const [first] = await built(thread)
    expect(first?.text).toBe(
      'Plan talk (argo/talk): 1 step is done since the last word:\n- done: Step of issue_932 (issue_932)',
    )
  })

  test('a plan that is over makes one message, its steps done above the card', async () => {
    const thread = await holdingTalk()
    await closed('issue_941', minutes(0))
    expect(await tick(1)).toEqual([])
    looks = [look('talk', 'over')]
    expect(await tick(10)).toEqual([thread])
    expect(await built(thread)).toEqual([])
    const over = (await news(thread)).filter((one) => one.id.includes(':over:'))
    expect(over).toHaveLength(1)
    expect(over[0]?.text).toContain('- done: Step of issue_941 (issue_941)')
    expect(await tick(20)).toEqual([])
  })

  test('at 02:00 it comes as by day', async () => {
    now = new Date(2027, 0, 2, 2, 0)
    const thread = await holdingTalk()
    await closed('issue_951', minutes(0))
    expect(await tick(60)).toEqual([thread])
    expect(await built(thread)).toHaveLength(1)
  })

  test('a step told above an over plan is not told again when the plan reopens', async () => {
    const thread = await holdingTalk()
    await closed('issue_961', minutes(0))
    looks = [look('talk', 'over')]
    expect(await tick(10)).toEqual([thread])
    looks = [look('talk', 'other')]
    await closed('issue_962', minutes(30))
    expect(await tick(90)).toEqual([thread])
    const [first, ...more] = await built(thread)
    expect(more).toEqual([])
    expect(first?.text).toBe(
      'Plan talk (argo/talk): 1 step is done since the last word:\n- done: Step of issue_962 (issue_962)',
    )
  })

  test('an Issue that replaced one the chat filed on a message of his is not in its steps', async () => {
    const thread = await holdingTalk()
    await closed('issue_971', minutes(0))
    await closed('issue_972', minutes(0))
    await closed('issue_973', minutes(0))
    await db.sql`INSERT INTO factory.thread_acts (thread, act, target, message, at)
      VALUES (${thread}, 'issue.new', 'issue_971', (SELECT min(n) FROM factory.thread_messages WHERE thread = ${thread}), ${t0})`
    await db.sql`INSERT INTO factory.planning_edges (issue_id, after_issue, kind, created_at)
      VALUES ('issue_972', 'issue_971', 'supersedes', ${t0})`
    await tick(60)
    const [first] = await built(thread)
    expect(first?.text).toBe(
      'Plan talk (argo/talk): 1 step is done since the last word:\n- done: Step of issue_973 (issue_973)',
    )
  })

  test('a built message still counts when an over message of its plan came after it', async () => {
    const thread = await holdingTalk()
    await closed('issue_981', minutes(0))
    expect(await tick(60)).toEqual([thread])
    await answers(thread)
    looks = [look('talk', 'over')]
    expect(await tick(70)).toEqual([thread])
    looks = [look('talk', 'other')]
    await closed('issue_982', minutes(75))
    // the chat's last built message is 140 minutes old here: a gap of three hours is not yet
    expect(await tick(200)).toEqual([])
    expect(await tick(240)).toEqual([thread])
    const [, second] = await built(thread)
    expect(second?.text).toBe(
      'Plan talk (argo/talk): 1 step is done since the last word:\n- done: Step of issue_982 (issue_982)',
    )
  })
})
