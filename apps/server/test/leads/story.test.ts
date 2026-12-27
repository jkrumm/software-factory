import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { appendFile, mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStory } from '@software-factory/contract'
import { defaultLiveDir } from '@software-factory/contract/spool'
import { liveFiles } from '../../src/adapters/leads/live-files.ts'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import { createApp } from '../../src/api/app.ts'
import { sweepLive } from '../../src/app/lead-live.ts'
import { recordHook } from '../../src/app/leads-hooks.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { type SessionEvents, sessionEvents } from '../../src/app/session-events.ts'
import { composeUow } from '../../src/compose-store.ts'
import {
  emptyStory,
  finishStory,
  foldStory,
  NAMES_MAX,
  presentStep,
  quietStory,
  SENTENCE_MAX,
  STAMP_EVENT,
  type StoryEntry,
  storyEvents,
  type StoryState,
  workOf,
} from '../../src/domains/leads/story.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import { ok } from '../../src/kernel/result.ts'
import { BASE, startWorld, type World } from './world.ts'

type Hook = Record<string, unknown>
const T0 = BASE / 1000

/** A line of a hook as the command leaves it: the input, and the time in a line behind it. */
const lines = (event: string, second: number, input: Hook) =>
  `${JSON.stringify({ hook_event_name: event, prompt_id: 'p1', cwd: '/w', ...input })}\n${JSON.stringify({ hook_event_name: STAMP_EVENT, at: T0 + second })}\n`
const said = (id: string, index: number, delta: string, final = false) =>
  `${JSON.stringify({ hook_event_name: 'MessageDisplay', message_id: id, index, delta, final })}\n`
const pre = (id: string, second: number, tool: string, input: Hook, more: Hook = {}) =>
  lines('PreToolUse', second, { tool_use_id: id, tool_name: tool, tool_input: input, ...more })
const post = (id: string, second: number, tool: string, input: Hook, more: Hook = {}) =>
  lines('PostToolUse', second, { tool_use_id: id, tool_name: tool, tool_input: input, ...more })
const edited = (id: string, second: number, path: string) =>
  pre(id, second, 'Edit', { file_path: path }) + post(id, second, 'Edit', { file_path: path })
const ran = (id: string, from: number, to: number, command: string) =>
  pre(id, from, 'Bash', { command }) + post(id, to, 'Bash', { command })

const at = (second: number) => new Date(BASE + second * 1000)
const secondOf = (date: Date) => (date.getTime() - BASE) / 1000

function fold(text: string, state: StoryState = emptyStory()) {
  return foldStory(state, storyEvents(text, BASE + 5_000_000).events, BASE + 5_000_000)
}
/** Everything a file comes to once its session is over. */
function whole(text: string): StoryEntry[] {
  const { state, entries } = fold(text)
  return [...entries, ...finishStory(state).entries]
}
const brief = (entries: readonly StoryEntry[]) =>
  entries.map((e) =>
    e.kind === 'stretch' ? `${e.work} ${e.count}` : e.kind === 'compaction' ? e.kind : `${e.kind}: ${e.text}`,
  )

describe('the fold', () => {
  test('a sentence in parts, out of order, is one sentence and ends the work before it', () => {
    const text = edited('e1', 1, '/w/a.ts') + said('m1', 1, 'then the gate.', true) + said('m1', 0, 'Tests first, ')
    expect(brief(fold(text).entries)).toEqual(['changing 1', 'sentence: Tests first, then the gate.'])
  })

  test('a sentence with a part missing is told when the next begins, and a late part changes nothing', () => {
    const text = said('m1', 0, 'One.') + said('m2', 0, 'Two.', true) + said('m1', 1, ' Late.', true)
    expect(brief(whole(text))).toEqual(['sentence: One.', 'sentence: Two.'])
  })

  test('a sentence is kept whole up to its limit, and never cut through an emoji', () => {
    const [entry] = whole(said('m1', 0, `${'a'.repeat(30)} ${'😀 '.repeat(2_000)}`, true))
    expect(entry?.text?.length).toBeLessThanOrEqual(SENTENCE_MAX)
    expect(entry?.text?.isWellFormed()).toBe(true)
  })

  test('30 edits in one second are one stretch with the files behind it', () => {
    const text = Array.from({ length: 30 }, (_, i) => edited(`e${i}`, 4, `/w/src/${i % 15}.ts`)).join('')
    const entries = whole(text)
    expect(brief(entries)).toEqual(['changing 30'])
    expect(entries[0]?.names).toHaveLength(15)
    expect(entries[0]?.names[0]).toBe('src/0.ts')
    expect(entries[0]?.namesCut).toBe(false)
  })

  test('at most 40 names are kept, and the entry says so', () => {
    const [entry] = whole(Array.from({ length: 50 }, (_, i) => edited(`e${i}`, i, `/w/${i}.ts`)).join(''))
    expect(entry).toMatchObject({ count: 50, namesCut: true })
    expect(entry?.names).toHaveLength(NAMES_MAX)
  })

  test('an end before its beginning is counted once, and an end alone counts from when it began', () => {
    const late = post('e1', 2, 'Edit', { file_path: '/w/a.ts' }) + pre('e1', 2, 'Edit', { file_path: '/w/a.ts' })
    expect(brief(whole(late))).toEqual(['changing 1'])
    const [alone] = whole(post('b1', 100, 'Bash', { command: 'make check-fast' }, { duration_ms: 60_000 }))
    expect(alone).toMatchObject({ work: 'checking', from: at(40), to: at(100) })
  })

  test('looking something up between two changes is changing; a minute of it is reading', () => {
    const quick = edited('e1', 0, '/w/a.ts') + ran('r1', 5, 6, 'rg x') + edited('e2', 9, '/w/b.ts')
    expect(brief(whole(quick))).toEqual(['changing 2'])
    const long =
      edited('e1', 0, '/w/a.ts') + ran('r1', 5, 6, 'rg x') + ran('r2', 90, 91, 'cat y') + edited('e2', 95, '/w/b.ts')
    expect(brief(whole(long))).toEqual(['changing 1', 'reading 2', 'changing 1'])
  })

  test('a helper inside a helper has its own title and the one that started it', () => {
    const agent = (description: string, type: string) => ({ description, subagent_type: type })
    const text =
      pre('a1', 0, 'Agent', agent('Review the change', 'reviewer')) +
      lines('SubagentStart', 1, { agent_id: 'h1', agent_type: 'reviewer' }) +
      pre('a2', 2, 'Agent', agent('Judge one finding', 'review-verifier'), { agent_id: 'h1' }) +
      lines('SubagentStart', 3, { agent_id: 'h2', agent_type: 'review-verifier' }) +
      post('r1', 4, 'Read', { file_path: '/w/a.ts' }, { agent_id: 'h2' }) +
      lines('SubagentStop', 5, { agent_id: 'h2', last_assistant_message: 'THE LAST WORDS' }) +
      lines('SubagentStop', 6, { agent_id: 'nobody' })
    const { state, entries } = fold(text)
    expect(entries).toMatchObject([{ kind: 'helper', text: 'Judge one finding', parent: 'h1', from: at(3), to: at(5) }])
    expect(state.helpers).toMatchObject([{ id: 'h1', title: 'Review the change', parent: null }])
    // the acts of a helper are none of the agent's
    expect(brief(finishStory(state).entries)).toEqual(['helper: Review the change'])
  })

  test('two helpers of one type get their titles from the answers of their calls', () => {
    const start = (call: string, title: string) =>
      pre(call, 0, 'Agent', { description: title, subagent_type: 'Explore' })
    const answer = (call: string, title: string, id: string) =>
      post(
        call,
        2,
        'Agent',
        { description: title, subagent_type: 'Explore' },
        { tool_response: { isAsync: true, agentId: id } },
      )
    const text =
      start('a1', 'First') +
      start('a2', 'Second') +
      lines('SubagentStart', 1, { agent_id: 'h2', agent_type: 'Explore' }) +
      answer('a2', 'Second', 'h2') +
      answer('a1', 'First', 'h1') +
      lines('SubagentStart', 3, { agent_id: 'h1', agent_type: 'Explore' })
    expect(fold(text).state.helpers.map(({ id, title }) => [id, title])).toEqual([
      ['h2', 'Second'],
      ['h1', 'First'],
    ])
  })

  test('an unknown event and a broken line change nothing', () => {
    const text = `${edited('e1', 1, '/w/a.ts')}{"hook_event_name":"PostTo\n${lines('SomethingNew', 2, { x: 1 })}${edited('e2', 3, '/w/a.ts')}`
    expect(storyEvents(text, null).skipped).toBe(1)
    expect(brief(whole(text))).toEqual(['changing 2'])
  })

  test('ten minutes without an event end the work, unless a call still runs', () => {
    const { state } = fold(edited('e1', 0, '/w/a.ts'))
    expect(quietStory(state, at(599)).entries).toEqual([])
    expect(brief(quietStory(state, at(600)).entries)).toEqual(['changing 1'])
    expect(presentStep(state, at(600))).toBeNull()
    // by the next event's time the same: a restart that reads both at once tells the same story
    const both = whole(edited('e1', 0, '/w/a.ts') + edited('e2', 700, '/w/a.ts'))
    expect(brief(both)).toEqual(['changing 1', 'changing 1'])

    const running = fold(pre('b1', 0, 'Bash', { command: 'make check' })).state
    expect(quietStory(running, at(1_200)).entries).toEqual([])
    expect(presentStep(running, at(1_200))).toMatchObject({ work: 'checking', since: at(0), name: 'make check' })
  })

  test('a call a hook denied never ends, and holds nothing up once the agent spoke', () => {
    const denied = fold(
      pre('b1', 0, 'Bash', { command: 'make check' }) +
        said('m1', 0, 'Refused; I wait.', true) +
        lines('Unknown', 5, {}),
    ).state
    expect(presentStep(denied, at(604))).toMatchObject({ work: 'checking' })
    expect(presentStep(denied, at(605))).toBeNull()
  })

  test('a call an interruption cut off does not run on in the next prompt', () => {
    const text =
      pre('b1', 0, 'Bash', { command: 'make check' }) +
      lines('PreToolUse', 9, {
        prompt_id: 'p2',
        tool_use_id: 'r1',
        tool_name: 'Read',
        tool_input: { file_path: '/w/a' },
      })
    expect(fold(text).state.running.map((call) => call.id)).toEqual(['r1'])
  })

  test('an interrupt ends what runs: nothing is at work after it', () => {
    const text = pre('b1', 0, 'Bash', { command: 'make check' }) + lines('Interrupt', 9, { source: 'user' })
    const { state, entries } = fold(text)
    expect(state.running).toEqual([])
    expect(presentStep(state, at(10))).toBeNull()
    expect(entries.length).toBeLessThanOrEqual(1)
  })

  test('a compaction ends the work; the step before a sentence is still the present one', () => {
    const { state, entries } = fold(
      ran('b1', 0, 3, 'factory land --log .land.log') + said('m1', 0, 'Landing.', true) + lines('Unknown', 5, {}),
    )
    expect(brief(entries)).toEqual(['landing 1', 'sentence: Landing.'])
    expect(presentStep(state, at(60))).toMatchObject({ work: 'landing', since: at(0) })
    expect(brief(fold(lines('PostCompact', 6, { compact_summary: 'THE SUMMARY' }), state).entries)).toEqual([
      'compaction',
    ])
  })

  test('a sentence has the time of the call it announces', () => {
    const { entries } = fold(said('m1', 0, 'Now the tests.', true) + ran('b1', 7, 9, 'bun test'))
    expect(entries.map((e) => secondOf(e.from))).toEqual([7])
  })

  test('secrets in a command and in a sentence are cut', () => {
    const token = ['ghp', 'abcdefghijklmnopqrstuvwxyz'].join('_')
    const [stretch, sentence] = whole(
      ran('b1', 0, 1, 'curl -H "Authorization: Bearer abcdefghijklmnop123" https://x.example') +
        said('m1', 0, `The key is ${token}.`, true),
    )
    expect(JSON.stringify([stretch, sentence])).not.toMatch(/abcdefghijkl/)
    expect(stretch?.names[0]).toContain('[redacted]')
    expect(sentence?.text).toContain('[redacted]')
  })
})

test('the kind comes from the tool and the command', () => {
  const kinds = (commands: string[]) => commands.map((command) => workOf('Bash', { command }, null)?.work)
  expect(
    kinds([
      'factory land --log .land.log',
      'git -C /x push -u origin a',
      'factory deploy-lock --project x -- make deploy',
    ]),
  ).toEqual(['landing', 'landing', 'landing'])
  expect(kinds(['agw review prepare a..b', 'cd /w && agw review submit'])).toEqual(['reviewing', 'reviewing'])
  expect(
    kinds([
      'make check-fast > .check.log 2>&1; echo rc=$?',
      'factory slot run --name x -- bunx tsc',
      'CI=1 bun test a.test.ts',
      'bunx vitest run',
    ]),
  ).toEqual(['checking', 'checking', 'checking', 'checking'])
  expect(
    kinds([
      'git add -A && git commit -m "make check"',
      "sed -i '' s/a/b/ x",
      'rm -rf dist',
      'cat <<EOF > a.md\nmake check\nEOF',
    ]),
  ).toEqual(['changing', 'changing', 'changing', 'reading'])
  expect(
    kinds([
      'rg "factory land" docs | head',
      'git status; git log; git merge-base a b',
      'test -f x',
      'echo "a; make check"',
    ]),
  ).toEqual(['reading', 'reading', 'reading', 'reading'])
  expect(workOf('Write', { file_path: '/w/a.ts' }, '/w')).toEqual({ work: 'changing', name: 'a.ts' })
  expect(workOf('Skill', { skill: 'review' }, null)).toEqual({ work: 'reviewing', name: 'review' })
  expect(workOf('REPL', { code: 'x' }, null)).toBeNull()
  expect(workOf('Bash', { command: 'cd /w && make check-fast' }, null)?.name).toBe('make check-fast')
})

describe('the stories of a server', () => {
  const TOKENS = { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789', read: 'read-token-0123456789' }
  const SESSION = 'lead-1-1'
  let w: World
  let home: string
  let path: string
  let stories: SessionEvents

  const server = () =>
    sessionEvents({ uow: composeUow(w.db.sql), live: liveFiles(defaultLiveDir(home)), clock: w.clock })
  const get = (token: string, session = SESSION, query = '') =>
    createApp({
      tokens: TOKENS,
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      story: (session, after) => stories.story(session, after),
    }).handle(
      new Request(`http://localhost/v1/sessions/${session}/story${query}`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    )
  const story = async (query = '', session = SESSION) =>
    SessionStory.parse(await (await get(TOKENS.owner, session, query)).json())
  const told = (view: SessionStory) => view.entries.map((e) => (e.kind === 'stretch' ? `${e.work} ${e.count}` : e.text))
  /** The hooks write; the file's time is the world's. */
  async function write(text: string, second: number, file = path) {
    await appendFile(file, text)
    await utimes(file, at(second), at(second))
    w.clock.at_(second)
  }

  beforeAll(async () => {
    w = await startWorld()
  })
  afterAll(async () => {
    await w.db.stop()
  })
  beforeEach(async () => {
    await w.reset()
    w.clock.at_(0)
    home = await mkdtemp(join(tmpdir(), 'story-'))
    mkdirSync(defaultLiveDir(home), { recursive: true })
    path = join(defaultLiveDir(home), `${SESSION}.jsonl`)
    stories = server()
    const issue = await w.admitted()
    await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
  })
  afterEach(() => rm(home, { recursive: true, force: true }))

  test('a look reads what is new, `after` gives what follows, and a second look within a second reads nothing', async () => {
    await write(edited('e1', 1, '/w/a.ts') + said('m1', 0, 'Written.', true), 2)
    const first = await story()
    expect(told(first)).toEqual(['changing 1', 'Written.'])
    expect(first).toMatchObject({
      session: SESSION,
      more: false,
      present: { work: 'changing', since: at(1).toISOString() },
      lastSentence: { text: 'Written.', at: at(2).toISOString() },
      heardAt: at(2).toISOString(),
    })
    await appendFile(path, said('m2', 0, 'More.', true))
    expect(told(await story())).toEqual(['changing 1', 'Written.'])
    w.clock.at_(3)
    expect(told(await story(`?after=${first.entries.at(-1)?.n}`))).toEqual(['More.'])
  })

  test('a server restarted in the middle of a stretch and of a sentence tells the same story once', async () => {
    await write(
      edited('e1', 1, '/w/a.ts') +
        said('m1', 0, 'One.', true) +
        edited('e2', 2, '/w/b.ts') +
        pre('e3', 3, 'Edit', { file_path: '/w/c.ts' }),
      3,
    )
    await stories.pass()
    stories = server()
    await write(post('e3', 4, 'Edit', { file_path: '/w/c.ts' }) + said('m2', 0, 'Two '), 5)
    await stories.pass()
    stories = server()
    await write(said('m2', 1, 'parts.', true), 6)
    expect(told(await story())).toEqual(['changing 1', 'One.', 'changing 2', 'Two parts.'])
    const stored: unknown[] = await w.db.sql`SELECT state FROM factory.session_story_cursors`
    expect(stored).toHaveLength(1)
  })

  test('raw words of an open sentence are never stored', async () => {
    await write(edited('e1', 1, '/w/a.ts') + said('m1', 0, 'The key is ghp_abcdefghij'), 2)
    w.clock.at_(200)
    await stories.pass()
    const kept: unknown[] = await w.db.sql`SELECT state FROM factory.session_story_cursors`
    expect(JSON.stringify(kept)).not.toContain('ghp_')
  })

  test('the tick reads a file nobody looks at once a minute', async () => {
    await write(said('m1', 0, 'One.', true), 1)
    await stories.pass()
    await write(said('m2', 0, 'Two.', true), 30)
    await stories.pass()
    const count = async () =>
      ((await w.db.sql`SELECT count(*)::int AS n FROM factory.session_story`) as { n: number }[])[0]?.n
    expect(await count()).toBe(1)
    w.clock.at_(61)
    await stories.pass()
    expect(await count()).toBe(2)
  })

  test('when the session ends the rest is stored, the file goes and the story stays', async () => {
    await write(said('m1', 0, 'Checking.', true) + pre('b1', 1, 'Bash', { command: 'make check' }), 1)
    await recordHook(w.deps, {
      key: `${SESSION}:session_ended:5`,
      session: SESSION,
      kind: 'session_ended',
      at: at(5).toISOString(),
    })
    expect(await sweepLive({ uow: w.deps.uow, live: liveFiles(defaultLiveDir(home)), stories })).toEqual(ok(1))
    expect(await readdir(defaultLiveDir(home))).toEqual([])
    const view = await story()
    expect(told(view)).toEqual(['Checking.', 'checking 1'])
    expect(view).toMatchObject({ present: null, helpers: [], heardAt: at(1).toISOString() })
    expect(await w.db.sql`SELECT * FROM factory.session_story_cursors`).toHaveLength(0)
    // a resumed lead writes a file of its own under the same name
    await write(said('m9', 0, 'Back.', true), 90)
    expect(told(await story())).toEqual(['Checking.', 'checking 1', 'Back.'])
  })

  test('a look while the session is swept keeps no position for the file that goes', async () => {
    await write(said('m1', 0, 'Checking.', true), 1)
    await recordHook(w.deps, {
      key: `${SESSION}:session_ended:5`,
      session: SESSION,
      kind: 'session_ended',
      at: at(5).toISOString(),
    })
    const files = liveFiles(defaultLiveDir(home))
    let look: Promise<unknown> | undefined
    const live = {
      ...files,
      async remove(session: string) {
        look = story()
        // a look that does not wait for the removal is over well before this
        await Promise.race([look, Bun.sleep(500)])
        return files.remove(session)
      },
    }
    expect(await sweepLive({ uow: w.deps.uow, live, stories })).toEqual(ok(1))
    await look
    expect(await w.db.sql`SELECT * FROM factory.session_story_cursors`).toHaveLength(0)
  })

  test('a line longer than a piece is read whole, and what follows it too', async () => {
    const big = post('w1', 1, 'Write', { file_path: '/w/big.ts' }, { tool_response: 'x'.repeat(3 * 1024 * 1024) })
    await write(big + said('m1', 0, 'Done.', true), 2)
    expect(told(await story())).toEqual(['changing 1', 'Done.'])
  })

  test('a long file whose hooks left no times has the time of its last write, never 1970', async () => {
    const call = (id: string) =>
      `${JSON.stringify({ hook_event_name: 'PostToolUse', tool_use_id: id, tool_name: 'Read', tool_input: { file_path: '/w/a' }, tool_response: 'x'.repeat(700_000) })}\n`
    await write(call('r1') + said('m1', 0, 'Old.', true) + call('r2') + call('r3') + said('m2', 0, 'New.', true), 50)
    const view = await story()
    expect(told(view)).toEqual(['reading 1', 'Old.', 'reading 2', 'New.'])
    expect(new Set(view.entries.map((e) => e.to))).toEqual(new Set([at(50).toISOString()]))
  })

  test('a chat has a story too; its file goes once it has no agent', async () => {
    await w.db.sql`INSERT INTO factory.threads (made_id, products, made_at) VALUES ('t', '{}', ${at(0)})`
    await w.db.sql`INSERT INTO factory.thread_sessions (thread, key, started_at) VALUES (1, 'thread-1', ${at(0)})`
    const file = join(defaultLiveDir(home), 'thread-1.jsonl')
    await write(said('m1', 0, 'I look at the plan.', true), 1, file)
    const sweep = () => sweepLive({ uow: w.deps.uow, live: liveFiles(defaultLiveDir(home)), stories })
    expect(told(await story('', 'thread-1'))).toEqual(['I look at the plan.'])
    expect(await sweep()).toEqual(ok(0))
    await w.db.sql`UPDATE factory.thread_sessions SET ended_at = ${at(9)}, end_why = 'quiet'`
    expect(await sweep()).toEqual(ok(1))
    expect(told(await story('', 'thread-1'))).toEqual(['I look at the plan.'])
  })

  test('a lead’s story is kept 30 days after its Issue closed, a chat’s words 90 days', async () => {
    const uow = composeUow(w.db.sql)
    const entry = whole(said('m1', 0, 'Old.', true))
    const days = (n: number) => new Date(BASE + n * 86_400_000)
    await uow.run(async ({ stories: store }) => {
      await store.add({ name: SESSION, issue: 'issue_1' as never }, entry)
      await store.add({ name: 'thread-1', issue: null }, entry)
      expect(await store.prune({ leads: days(400), chats: days(0) })).toBe(0)
      expect(await store.prune({ leads: days(400), chats: days(90) })).toBe(1)
      return ok(undefined)
    })
    await w.db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'done', wait_reason = NULL`
    await w.db.sql`UPDATE factory.issue_events SET to_state = 'closed' WHERE result = 'applied'`
    await uow.run(async ({ stories: store }) => {
      expect(await store.prune({ leads: days(-1), chats: days(0) })).toBe(0)
      expect(await store.prune({ leads: days(1), chats: days(0) })).toBe(1)
      return ok(undefined)
    })
  })

  test('the read token is refused, a lead’s is not, and a session nobody had is 404', async () => {
    expect((await get(TOKENS.read)).status).toBe(403)
    expect((await get(TOKENS.agent)).status).toBe(200)
    expect((await get(TOKENS.owner, 'lead-9-1')).status).toBe(404)
    expect((await get(TOKENS.owner, 'thread-9')).status).toBe(404)
    expect((await get(TOKENS.owner, 'team-queue-manager')).status).toBe(404)
  })

  test('the hook of a tool’s event leaves its time behind it', async () => {
    const program = claudeCode({ accountsFile: join(home, 'none.json'), home })
    const argv = program.start({ key: SESSION, tier: 'sonnet', effort: 'high', prompt: 'go' })
    const { hooks } = JSON.parse(argv[argv.indexOf('--settings') + 1] ?? '') as {
      hooks: Record<string, { hooks: { command: string }[] }[]>
    }
    const run = Bun.spawn(['/bin/sh', '-c', hooks.PreToolUse?.[0]?.hooks[0]?.command ?? ''], {
      env: { PATH: process.env.PATH ?? '', FACTORY_SESSION: SESSION },
      stdin: new Blob([JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read' })]),
    })
    expect(await run.exited).toBe(0)
    const { events, skipped } = storyEvents(await Bun.file(path).text(), null)
    expect(skipped).toBe(0)
    expect(events).toHaveLength(1)
    expect(Math.abs((events[0]?.at ?? 0) - Date.now())).toBeLessThan(60_000)
  })
})
