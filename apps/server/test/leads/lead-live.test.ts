import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { appendFile, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LeadLive } from '@software-factory/contract'
import { defaultLiveDir, type SpoolLine } from '@software-factory/contract/spool'
import * as z from 'zod'
import { liveFiles } from '../../src/adapters/leads/live-files.ts'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import { createApp } from '../../src/api/app.ts'
import type { LeadRoutes } from '../../src/api/leads.ts'
import { leadLive, sweepLive } from '../../src/app/lead-live.ts'
import { recordHook } from '../../src/app/leads-hooks.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { LIVE_TAIL_BYTES, readLive } from '../../src/domains/leads/live.ts'
import type { LiveFiles } from '../../src/domains/leads/ports.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import { ok } from '../../src/kernel/result.ts'
import { BASE, startWorld, type World } from './world.ts'

const TOKENS = { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789', read: 'read-token-0123456789' }
const SESSION = 'lead-1-1'

let w: World
let home: string
let dir: string
let files: LiveFiles

beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})
beforeEach(async () => {
  await w.reset()
  home = await mkdtemp(join(tmpdir(), 'lead-live-'))
  dir = defaultLiveDir(home)
  files = liveFiles(dir)
})

const Settings = z.object({
  hooks: z.record(
    z.string(),
    z.array(
      z.object({
        hooks: z.array(z.object({ command: z.string(), async: z.boolean(), timeout: z.number() })),
      }),
    ),
  ),
})

/** A lead's hooks as the program hands them to Claude Code, its directory made as before a spawn. */
async function hooks() {
  const program = claudeCode({ accountsFile: join(home, 'no-accounts.json'), home })
  const prepared = await program.prepare({ cwd: home, account: 'default', timeoutMs: 10_000 })
  expect(prepared.ok).toBe(true)
  const argv = program.start({ tier: 'sonnet', effort: 'high', prompt: 'brief' } as never)
  return Settings.parse(JSON.parse(argv[argv.indexOf('--settings') + 1] ?? '')).hooks
}

/** Runs the hook of an event as Claude Code does: the input on stdin, one line with no newline. */
async function fire(all: Awaited<ReturnType<typeof hooks>>, event: string, input: Record<string, unknown>) {
  const command = all[event]?.[0]?.hooks[0]?.command ?? ''
  const run = Bun.spawn(['/bin/sh', '-c', command], {
    env: { PATH: process.env.PATH ?? '', FACTORY_SESSION: SESSION },
    stdin: new Blob([JSON.stringify({ hook_event_name: event, ...input })]),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  expect(await new Response(run.stdout).text()).toBe('')
  expect(await new Response(run.stderr).text()).toBe('')
  expect(await run.exited).toBe(0)
}

const said = (messageId: string, index: number, delta: string) => ({ message_id: messageId, index, delta })

const lines = (...inputs: Record<string, unknown>[]) => inputs.map((input) => `${JSON.stringify(input)}\n`).join('')

const hook = (event: string, input: Record<string, unknown>) => ({ hook_event_name: event, ...input })

async function running(): Promise<void> {
  const issue = await w.admitted()
  await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
}

const spooled = (kind: SpoolLine['kind'], secondsAfter: number): SpoolLine => ({
  key: `${SESSION}:${kind}:${secondsAfter}`,
  session: SESSION,
  kind,
  at: new Date(BASE + secondsAfter * 1000).toISOString(),
})

function app(open: readonly { name: string; repo: string }[] = [{ name: 'example', repo: 'example' }]) {
  const leads = { live: (session: string) => leadLive({ uow: w.deps.uow, live: files }, session) } as LeadRoutes
  return createApp({
    tokens: TOKENS,
    health: { read: () => Promise.reject(new Error('unused')) },
    log: () => {},
    leads,
    openProjects: async () => open.map((p) => ({ ...p })),
  })
}

const get = (token: string, session = SESSION, served = app()) =>
  served.handle(
    new Request(`http://localhost/v1/sessions/${session}/live`, { headers: { authorization: `Bearer ${token}` } }),
  )

const live = async () => LeadLive.parse(await (await get(TOKENS.owner)).json())

describe('the hooks of a lead', () => {
  test('are async commands of one second that start no factory and no bun, into a directory of the owner alone', async () => {
    const all = await hooks()
    expect(Object.keys(all).sort()).toEqual([
      'Interrupt',
      'MessageDisplay',
      'PostCompact',
      'PostToolUse',
      'PostToolUseFailure',
      'PreToolUse',
      'SubagentStart',
      'SubagentStop',
    ])
    for (const [entry] of Object.values(all)) {
      expect(entry?.hooks).toHaveLength(1)
      expect(entry?.hooks[0]).toMatchObject({ async: true, timeout: 1 })
      expect(entry?.hooks[0]?.command).not.toMatch(/\b(factory|bun) /)
    }
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
  })

  test('large events that append at once stay whole lines, and leave no staged file', async () => {
    const all = await hooks()
    // Larger than the trial's largest event (31 KB), and under one block of GNU `cat` (128 KiB): above it, one write is not certain.
    const content = 'x'.repeat(60_000)
    for (let round = 0; round < 5; round++) {
      await Promise.all(
        ['a', 'b'].map((name) =>
          fire(all, 'PostToolUse', {
            tool_name: 'Write',
            tool_input: { file_path: `/${name}`, content },
          }),
        ),
      )
    }
    await fire(all, 'MessageDisplay', said('m1', 0, 'Both written.'))
    const view = readLive(await Bun.file(join(dir, `${SESSION}.jsonl`)).text())
    expect(view.skipped).toBe(0)
    expect(view.acts).toHaveLength(10)
    expect(view.sentences).toEqual([{ messageId: 'm1', text: 'Both written.' }])
    expect(await readdir(dir)).toEqual([`${SESSION}.jsonl`])
  })
})

describe('GET /v1/sessions/:id/live', () => {
  beforeEach(async () => {
    await running()
    await hooks()
  })

  test('joins batches out of order, skips and counts a broken line, and names a helper’s act', async () => {
    await writeFile(
      join(dir, `${SESSION}.jsonl`),
      [
        lines(
          hook('MessageDisplay', said('m1', 1, 'then the gate.\n')),
          hook('PostToolUse', {
            tool_name: 'Bash',
            tool_input: { command: 'make check-fast\necho done' },
            tool_response: { stdout: 'THE ANSWER' },
          }),
          hook('MessageDisplay', said('m2', 0, 'Second.')),
        ),
        '{"hook_event_name":"PostTo\n',
        lines(
          hook('MessageDisplay', said('m1', 0, 'Tests first,\n')),
          hook('SubagentStart', { agent_id: 'h1', agent_type: 'Explore' }),
          hook('PostToolUseFailure', {
            tool_name: 'Read',
            tool_input: { file_path: '/a.ts' },
            agent_id: 'h1',
            error: 'THE ERROR',
          }),
          hook('SubagentStop', { agent_id: 'h1', last_assistant_message: 'THE LAST WORDS' }),
          hook('PostCompact', { compact_summary: 'THE SUMMARY' }),
        ),
      ].join(''),
    )
    const answer = await get(TOKENS.owner)
    expect(answer.status).toBe(200)
    const text = await answer.text()
    expect(text).not.toContain('THE ')
    expect(LeadLive.parse(JSON.parse(text))).toEqual({
      session: SESSION,
      issue: 'issue_1',
      sentences: [
        { messageId: 'm1', text: 'Tests first,\nthen the gate.' },
        { messageId: 'm2', text: 'Second.' },
      ],
      acts: [
        { tool: 'Bash', line: 'make check-fast', agentId: null, failed: false },
        { tool: 'Read', line: '/a.ts', agentId: 'h1', failed: true },
      ],
      skipped: 1,
    })
  })

  test('reads the last megabyte, from a whole line', async () => {
    const path = join(dir, `${SESSION}.jsonl`)
    await writeFile(path, lines(hook('MessageDisplay', said('old', 0, 'Long ago.'))))
    await appendFile(
      path,
      lines(hook('PostToolUse', { tool_name: 'Read', tool_response: 'y'.repeat(LIVE_TAIL_BYTES) })),
    )
    await appendFile(path, lines(hook('MessageDisplay', said('new', 0, 'Now.'))))
    expect(await live()).toMatchObject({ sentences: [{ messageId: 'new', text: 'Now.' }], acts: [], skipped: 0 })
  })

  test('a lead with no file yet has said nothing', async () => {
    expect(await live()).toMatchObject({ sentences: [], acts: [], skipped: 0 })
  })

  test('is the owner’s: the read token and a lead’s token are 403', async () => {
    expect((await get(TOKENS.read)).status).toBe(403)
    expect((await get(TOKENS.agent)).status).toBe(403)
  })

  test('a work repo’s lead and a lead nobody started are 404', async () => {
    expect((await get(TOKENS.owner, SESSION, app([]))).status).toBe(404)
    expect((await get(TOKENS.owner, 'lead-9-1')).status).toBe(404)
    expect((await get(TOKENS.owner, 'team-queue-manager')).status).toBe(404)
  })

  test('an ended session is 404 "ended", and the sweep removes its file and staged inputs', async () => {
    const path = join(dir, `${SESSION}.jsonl`)
    await writeFile(path, lines(hook('MessageDisplay', said('m1', 0, 'Done.'))))
    await writeFile(`${path}.4711`, '{}')
    await writeFile(join(dir, 'lead-9-1.jsonl'), '')
    expect(await sweepLive({ uow: w.deps.uow, live: files })).toEqual(ok(0))
    await recordHook(w.deps, spooled('session_ended', 5))
    const answer = await get(TOKENS.owner)
    expect(answer.status).toBe(404)
    expect(await answer.json()).toMatchObject({ error: 'ended' })
    expect(await sweepLive({ uow: w.deps.uow, live: files })).toEqual(ok(1))
    // a file this database knows no session of is another server's
    expect(await readdir(dir)).toEqual(['lead-9-1.jsonl'])
    await rm(home, { recursive: true })
  })
})
