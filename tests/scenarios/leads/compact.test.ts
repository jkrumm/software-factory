import { afterAll, beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type LeadsWorld, startLeadsWorld } from './support.ts'

let w: LeadsWorld

beforeAll(async () => {
  w = await startLeadsWorld()
  await w.admitted()
  await w.tick()
})

afterAll(async () => {
  await w.stop()
})

const SESSION = 'lead-1-1'
const LINE =
  "Context was compacted. Before acting, re-read Issue 1 and your brief's operating contract: `factory issue show issue_1 --format plain` says where it stands; `factory issue show issue_1 --format json | jq -r '.title, .filer.plan, .triage[0].text, .notes[].text'` prints its title, its plan row (<project>:<key>, null when no row filed it), the words of the first signal routed to it (null when none was) and what the owner or orchestrator wrote; the row's facts and their changes are in docs/plan/<plan>/<key>.yaml or its done/ (<plan> from the plain form's `plan:` line).\n"

test('compact: a session-start with source compact prints the one line; every other hook prints nothing', async () => {
  const compact = await w.hook('session-start', SESSION, {
    source: 'compact',
    session_id: 'c-1',
    transcript_path: '/x/c-1.jsonl',
  })
  expect(compact).toEqual({ code: 0, out: LINE, err: '' })

  const silent: [string, Record<string, unknown>][] = [
    ['session-start', { source: 'startup', session_id: 'c-1' }],
    ['session-start', { source: 'resume', session_id: 'c-1' }],
    ['user-prompt-submit', { session_id: 'c-1', prompt: 'secret words' }],
    ['stop', { stop_hook_active: false }],
    ['stop-failure', { error: 'rate_limit' }],
    ['notification', { notification_type: 'idle_prompt' }],
    ['session-end', { reason: 'other' }],
  ]
  for (const [event, input] of silent) {
    const out = await w.hook(event, SESSION, input)
    expect({ event, ...out }).toMatchObject({ event, out: '' })
  }
})

test("an Issue from a signal gives its title and the signal's words through the line's filter", async () => {
  const signal = ['--from', 'owner:hermes', '--repo', 'example', '--title', 'The export drops the header row']
  const filed = await w.cli(['signal', 'file', ...signal, '--text', 'seen on the CSV download'])
  const shown = await w.cli(['issue', 'show', (JSON.parse(filed.out) as { issue: string }).issue])

  const filter = /jq -r '([^']+)'/.exec(LINE)?.[1] ?? ''
  const jq = Bun.spawn(['jq', '-r', filter], { stdin: new Response(shown.out), stdout: 'pipe' })
  expect((await jq.stdout.text()).trim().split('\n')).toEqual([
    'The export drops the header row',
    'null',
    'seen on the CSV download',
  ])
})

test('a session that is no lead gets no line, and without FACTORY_SESSION the hook does nothing', async () => {
  expect(await w.hook('session-start', 'rd-agent', { source: 'compact' })).toEqual({ code: 0, out: '', err: '' })
  const none = await w.hook('session-start', '', { source: 'compact' })
  expect(none).toEqual({ code: 0, out: '', err: '' })
})

test('the hooks spooled first and the server derived the session from them', async () => {
  const spooled = readFileSync(join(w.spool, 'lead-1-1.jsonl'), 'utf8').trim().split('\n')
  expect(spooled.length).toBeGreaterThanOrEqual(6)
  expect(JSON.parse(spooled[0] ?? '')).toMatchObject({
    session: SESSION,
    kind: 'session_started',
    key: 'lead-1-1:session_started:0',
  })
  // The last event of the sequence above was session-end; the compact start came first.
  // the card's word for a session that is gone
  const lead = await w.cli(['read', 'sessions', '--issue', 'issue_1'])
  expect(JSON.parse(lead.out)).toMatchObject({ sessions: [{ state: 'dead', turn: 1 }] })
})
