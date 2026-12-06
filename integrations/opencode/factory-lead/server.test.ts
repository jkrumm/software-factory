import { expect, test } from 'bun:test'
// @ts-expect-error the plugin is plain JavaScript, loaded by OpenCode, with no types
import plugin, { createReporter, failureOf } from './server.js'

type Call = { name: string; input: Record<string, unknown> }

/** A reporter over a recording `run`: `answers` is what the next calls to `factory hook` answer, by hook name. */
function reporter(answers: Record<string, { code: number; out?: string; err?: string }> = {}) {
  const calls: Call[] = []
  const prompts: { sessionID: string; text: string }[] = []
  const r = createReporter({
    cwd: '/work/tree',
    run: async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input })
      const answer = answers[name]
      return { code: answer?.code ?? 0, out: answer?.out ?? '', err: answer?.err ?? '' }
    },
    reprompt: async (sessionID: string, text: string) => void prompts.push({ sessionID, text }),
  })
  return { r, calls, prompts }
}

const event = (type: string, data: Record<string, unknown>) => ({ type, data })

test('every session start names the session database as the transcript', async () => {
  const calls: Call[] = []
  const r = createReporter({
    cwd: '/work/tree',
    transcript: '/data/ses_a.db',
    run: async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input })
      return { code: 0, out: '', err: '' }
    },
  })
  await r.prompt({ sessionID: 'ses_a' })
  await r.event(event('session.compaction.ended', { sessionID: 'ses_a' }))
  expect(calls.filter((c) => c.name === 'session-start').map((c) => c.input.transcript_path)).toEqual([
    '/data/ses_a.db',
    '/data/ses_a.db',
  ])
})

test('the first prompt of a session is its start and its turn; the next one only a turn', async () => {
  const { r, calls } = reporter()
  await r.prompt({ sessionID: 'ses_a' })
  await r.prompt({ sessionID: 'ses_a' })
  expect(calls.map((c) => c.name)).toEqual(['session-start', 'user-prompt-submit', 'user-prompt-submit'])
  expect(calls[0]?.input).toEqual({
    cwd: '/work/tree',
    hook_event_name: 'SessionStart',
    session_id: 'ses_a',
    source: 'startup',
  })
  expect(calls[1]?.input).toEqual({ cwd: '/work/tree', hook_event_name: 'UserPromptSubmit', session_id: 'ses_a' })
})

test('a turn that succeeded or was interrupted is a stop; one that failed is a stop-failure with its error', async () => {
  const { r, calls } = reporter()
  await r.prompt({ sessionID: 'ses_a' })
  calls.length = 0
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  await r.event(event('session.execution.interrupted', { sessionID: 'ses_a' }))
  await r.event(
    event('session.execution.failed', { sessionID: 'ses_a', error: { type: 'provider.quota', message: 'HTTP 429' } }),
  )
  expect(calls).toEqual([
    {
      name: 'stop',
      input: { cwd: '/work/tree', hook_event_name: 'Stop', session_id: 'ses_a', stop_hook_active: false },
    },
    {
      name: 'stop',
      input: { cwd: '/work/tree', hook_event_name: 'Stop', session_id: 'ses_a', stop_hook_active: false },
    },
    {
      name: 'stop-failure',
      input: {
        cwd: '/work/tree',
        hook_event_name: 'StopFailure',
        session_id: 'ses_a',
        error: 'provider.quota',
        error_details: 'HTTP 429',
      },
    },
  ])
})

test('an error never reads as a Claude Code rate limit: that word is an account wall', () => {
  expect(failureOf({ error: { type: 'rate_limit', message: 'slow down' } }).error).toBe('provider_rate_limit')
  expect(failureOf({ error: {} })).toEqual({ error: 'error', error_details: '{}' })
})

test('a session a tool opens is none of the factory: only the root session reports', async () => {
  const { r, calls } = reporter()
  await r.prompt({ sessionID: 'ses_root' })
  await r.prompt({ sessionID: 'ses_child' })
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_child' }))
  expect(calls.map((c) => [c.name, c.input.session_id])).toEqual([
    ['session-start', 'ses_root'],
    ['user-prompt-submit', 'ses_root'],
  ])
})

test('a stop the server sends back (exit 2) becomes the next input once, and the next stop carries the loop guard', async () => {
  const { r, calls, prompts } = reporter({ stop: { code: 2, err: 'Report with one of the verbs.\n' } })
  await r.prompt({ sessionID: 'ses_a' })
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  expect(prompts).toEqual([{ sessionID: 'ses_a', text: 'Report with one of the verbs.' }])
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  expect(calls.filter((c) => c.name === 'stop').map((c) => c.input.stop_hook_active)).toEqual([false, true])
})

test('a re-prompt that runs the prompt hook before it resolves does not stop the reports (Issue 4451)', async () => {
  const calls: Call[] = []
  const r: ReturnType<typeof createReporter> = createReporter({
    cwd: '/w',
    run: async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input })
      return name === 'stop' && input.stop_hook_active === false
        ? { code: 2, out: '', err: 'Report.' }
        : { code: 0, out: '', err: '' }
    },
    // OpenCode's `session.prompt` answers only after the `prompt` hook did
    reprompt: async (sessionID: string) => r.prompt({ sessionID }),
  })
  await r.prompt({ sessionID: 'ses_a' })
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  expect(calls.map((c) => c.name)).toEqual([
    'session-start',
    'user-prompt-submit',
    'stop',
    'user-prompt-submit',
    'stop',
  ])
})

test('a sent-back stop that cannot be put back is reported as the end the server lets through', async () => {
  for (const reprompt of [undefined, async () => Promise.reject(new Error('no session'))]) {
    const calls: Call[] = []
    const r = createReporter({
      cwd: '/w',
      reprompt,
      run: async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, input })
        return name === 'stop' && input.stop_hook_active === false
          ? { code: 2, out: '', err: 'Report.' }
          : { code: 0, out: '', err: '' }
      },
    })
    await r.prompt({ sessionID: 'ses_a' })
    await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
    await Bun.sleep(5)
    expect(calls.filter((c) => c.name === 'stop').map((c) => c.input.stop_hook_active)).toEqual([false, true])
  }
})

test('a hook that does not run (exit -1) or throws never fails a turn', async () => {
  const failing = createReporter({
    cwd: '/w',
    run: async () => {
      throw new Error('no factory on PATH')
    },
  })
  await failing.prompt({ sessionID: 'ses_a' })
  await failing.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  const { r, prompts } = reporter({ stop: { code: -1, err: 'x' } })
  await r.prompt({ sessionID: 'ses_a' })
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  expect(prompts).toEqual([])
})

test('a compaction is a session-start of source compact; the line the server prints goes back in', async () => {
  const { r, calls, prompts } = reporter({
    'session-start': { code: 0, out: 'Context was compacted. Re-read Issue 7.\n' },
  })
  await r.prompt({ sessionID: 'ses_a' })
  prompts.length = 0
  calls.length = 0
  await r.event(event('session.compaction.ended', { sessionID: 'ses_a', reason: 'manual' }))
  expect(calls[0]?.name).toBe('session-start')
  expect(calls[0]?.input.source).toBe('compact')
  expect(prompts).toEqual([{ sessionID: 'ses_a', text: 'Context was compacted. Re-read Issue 7.' }])
})

test('the end is reported once the session started, and not before', async () => {
  const { r } = reporter()
  expect(r.ended()).toBeNull()
  await r.prompt({ sessionID: 'ses_a' })
  expect(r.ended()).toEqual({ session_id: 'ses_a', cwd: '/work/tree', hook_event_name: 'SessionEnd', reason: 'other' })
})

test('a turn OpenCode opens itself starts a turn when its execution starts; a turn a prompt opened is not reported twice', async () => {
  const { r, calls } = reporter()
  await r.prompt({ sessionID: 'ses_a' })
  calls.length = 0
  await r.event(event('session.execution.started', { sessionID: 'ses_a' }))
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  await r.event(event('session.execution.started', { sessionID: 'ses_a' }))
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  expect(calls.map((c) => c.name)).toEqual(['stop', 'user-prompt-submit', 'stop'])
  expect(calls[1]?.input).toEqual({ cwd: '/work/tree', hook_event_name: 'UserPromptSubmit', session_id: 'ses_a' })
})

// The shapes OpenCode 2.0.32 publishes for a shell tool call: nothing says whether it is in the background.
const shellCreated = (id: string, sessionID: string) =>
  event('shell.created', { info: { id, status: 'running', command: 'factory land', metadata: { sessionID } } })

test('a shell still running when the turn stops is carried on the stop, so it is not sent back; once it exited, a quiet stop is', async () => {
  const calls: Call[] = []
  const prompts: string[] = []
  const r = createReporter({
    cwd: '/w',
    reprompt: async (_sessionID: string, text: string) => void prompts.push(text),
    // the server: a stop with work in flight is let through, a quiet one sent back
    run: async (name: string, input: Record<string, unknown>) => {
      calls.push({ name, input })
      const quiet = name === 'stop' && !input.background_tasks
      return { code: quiet ? 2 : 0, out: '', err: quiet ? 'Report.' : '' }
    },
  })
  await r.prompt({ sessionID: 'ses_a' })
  // a shell that exited before the turn ended, one of another session, and one moved to the background
  await r.event(shellCreated('sh_fg', 'ses_a'))
  await r.event(event('shell.exited', { id: 'sh_fg', status: 'exited', exit: 0 }))
  await r.event(shellCreated('sh_child', 'ses_child'))
  await r.event(shellCreated('sh_bg', 'ses_a'))
  calls.length = 0
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  expect(calls.map((c) => c.input.background_tasks)).toEqual([[{ id: 'sh_bg', status: 'running' }]])
  expect(prompts).toEqual([])

  await r.event(event('shell.exited', { id: 'sh_bg', status: 'exited', exit: 0 }))
  calls.length = 0
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  expect(calls.map((c) => c.input.background_tasks)).toEqual([undefined])
  expect(prompts).toEqual(['Report.'])
})

test('a shell that was removed is no longer in flight', async () => {
  const { r, calls } = reporter()
  await r.prompt({ sessionID: 'ses_a' })
  await r.event(shellCreated('sh_a', 'ses_a'))
  await r.event(event('shell.deleted', { id: 'sh_a' }))
  calls.length = 0
  await r.event(event('session.execution.succeeded', { sessionID: 'ses_a' }))
  expect(calls[0]?.input.background_tasks).toBeUndefined()
})

test("a running shell, a subagent's too, keeps the directory active until it exits", async () => {
  let touched = 0
  const r = createReporter({
    cwd: '/w',
    run: async () => ({ code: 0, out: '', err: '' }),
    touch: async () => void touched++,
  })
  await r.prompt({ sessionID: 'ses_a' })
  await r.keepAlive()
  expect(touched).toBe(0)
  await r.event(shellCreated('sh_child', 'ses_child'))
  await r.keepAlive()
  expect(touched).toBe(1)
  await r.event(event('shell.exited', { id: 'sh_child', status: 'exited', exit: 0 }))
  await r.keepAlive()
  expect(touched).toBe(1)
})

test('a touch that fails is nothing to the session', async () => {
  const r = createReporter({
    cwd: '/w',
    run: async () => ({ code: 0, out: '', err: '' }),
    touch: async () => Promise.reject(new Error('no session')),
  })
  await r.prompt({ sessionID: 'ses_a' })
  await r.event(shellCreated('sh_a', 'ses_a'))
  expect(await r.keepAlive()).toBeUndefined()
})

test('outside a factory session the plugin registers nothing', async () => {
  const saved = process.env.FACTORY_SESSION
  delete process.env.FACTORY_SESSION
  try {
    const hooks: string[] = []
    await plugin.setup({ session: { hook: async (name: string) => void hooks.push(name) }, event: {} })
    expect(hooks).toEqual([])
    expect(plugin.id).toBe('factory-lead')
  } finally {
    if (saved !== undefined) process.env.FACTORY_SESSION = saved
  }
})
