import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { memberToken } from '../../../apps/server/src/kernel/member-token.ts'
import { type FakeTerminal, readState, statePathOf, withState } from '../fakes/hc-state.ts'
import { hook } from '../flow.ts'
import { bearer, startWorld, TOKENS } from '../harness.ts'
import { loops, runLoop } from '../loops/support.ts'
import { type Lab, startLab } from '../planning/lab.ts'

/**
 * The Queue Manager switched on (row tm-qm-live), through the real server: `FACTORY_TEAM` composes the wake check and the
 * shift runner. Three Issues filed to one repo at once wake nobody; an owner's note wakes it, its tab starts and takes the shift, its own token logs the line, a full context
 * is cleared, a killed program is replaced on the next wake, and `team pause --all` ends a running shift until `resume`.
 * The fake herdr-core stands for the terminals; nothing here reaches the host's.
 */
const REPO = 'software-factory'
const KEY = 'team-queue-manager'
const MEMBER = 'queue-manager'

let lab: Lab
let statePath: string

beforeAll(async () => {
  const world = await startWorld()
  statePath = statePathOf(join(world.bin, 'calls.jsonl'))
  // where the transcript of the member's session lies, as a Claude Code home has it
  await mkdir(join(world.bin, 'home', '.claude', 'projects', 'member'), { recursive: true })
  lab = await startLab({
    world,
    repos: { [REPO]: { project: `apiVersion: factory/v2\nname: ${REPO}\nleads: 1\n` } },
    accounts: [{ id: 'me', five_hour: 10, seven_day: 10 }],
    env: { FACTORY_TEAM: MEMBER },
  })
  await mkdir(join(lab.root, REPO, 'team'), { recursive: true })
  await writeFile(join(lab.root, REPO, 'team', `${MEMBER}.md`), '# Queue Manager\n')
  expect((await lab.cli(['capacity', 'refresh'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const tabs = (): FakeTerminal[] =>
  Object.values(readState(statePath).terminals).filter((t) => t.labels['factory.key'] === KEY)
const liveTab = (): FakeTerminal => {
  const live = tabs().filter((t) => t.state === 'live')
  expect(live).toHaveLength(1)
  return live[0] as FakeTerminal
}

const note = async (text: string) => {
  expect((await lab.cli(['team', 'note', '--text', text])).code).toBe(0)
  await runLoop(lab, 'team')
}
const shift = async () => (await runLoop(lab, 'shifts')).summary

/** The member's own call: `team log` with its derived token, naming the shift after its packet file, as a member does. */
const log = async () => {
  const result = await lab.cli(['team', 'log', '--shift', 'shift-1', '--end-state', 'acted', '--line', 'done'], {
    FACTORY_TOKEN: memberToken(TOKENS.owner, MEMBER),
  })
  expect(result.err).toBe('')
  expect(result.code).toBe(0)
}

const stop = (transcript: string) => hook(lab.world, 'stop', KEY, { transcript_path: transcript })

const events = async (kind: string): Promise<unknown[]> =>
  lab.world.db.sql`SELECT payload FROM factory.team_events WHERE kind = ${kind} ORDER BY at`

const read = async () => {
  const response = await fetch(`${lab.server.url}/v1/team`, { headers: bearer() })
  const body = (await response.json()) as { members: { member: string; state: string | null }[] }
  return body.members.find((member) => member.member === MEMBER)?.state
}

test('wake, shift, log, clear, kill, restart, pause and resume', async () => {
  expect((await loops(lab)).map((loop) => loop.name)).toEqual(expect.arrayContaining(['team', 'shifts']))

  // a burst of filings is no wake
  const filed: string[] = []
  for (const title of ['one', 'two', 'three']) {
    const out = await lab.cli(['issue', 'new', '--repo', REPO, '--title', title, '--alone', '--format', 'json'])
    expect(out.err).toBe('')
    filed.push(...(out.out.match(/issue_\d+/) ?? []))
  }
  expect(filed).toHaveLength(3)
  await runLoop(lab, 'team')
  const reasons = ((await events('wake_queued')) as { payload: { reason: string } }[]).map((e) => e.payload.reason)
  expect(reasons.filter((reason) => filed.some((id) => reason.includes(id)))).toEqual([])

  // wake and shift
  await note('look at the queue')
  expect(await shift()).toBe(`${MEMBER} sent 1`)
  const first = liveTab()
  expect(first.labels['factory.tab_name']).toBe('Queue Manager')
  expect(first.sent).toEqual([expect.stringMatching(/^Shift 1\. Wake: .*a note from the owner.*\. Packet: /)])
  expect(await read()).toBe('in_shift')

  // log, with a context past the bound: `/clear` before any next shift
  const transcript = join(lab.world.bin, 'home', '.claude', 'projects', 'member', 's1.jsonl')
  const usage = { input_tokens: 10, cache_read_input_tokens: 190_000, cache_creation_input_tokens: 1_000 }
  await writeFile(transcript, `${JSON.stringify({ type: 'assistant', message: { usage, content: [] } })}\n`)
  expect((await stop(transcript)).code).toBe(0)
  await log()
  expect((await stop(transcript)).code).toBe(0)
  expect(await events('shift_logged')).toHaveLength(1)
  expect(await read()).toBe('warm')
  expect(await shift()).toBe(`${MEMBER} cleared 1`)
  expect(liveTab().sent.at(-1)).toBe('/clear')

  // kill the program: the next wake starts a fresh session
  await withState(statePath, (state) => {
    Object.assign(state.terminals[first.address] as FakeTerminal, { state: 'finished', status: null, exit_code: 137 })
  })
  expect(await shift()).toBe(`${MEMBER} idle`)
  await note('are you back')
  expect(await shift()).toBe(`${MEMBER} sent 2`)
  expect(liveTab().address).not.toBe(first.address)

  // pause all ends the running shift and starts nothing; the member's token is refused
  expect((await lab.cli(['team', 'pause', '--all', '--reason', 'a drill'])).code).toBe(0)
  expect(await shift()).toBe(`${MEMBER} failed 2`)
  expect(await read()).toBe('paused')
  await note('while paused')
  expect(await shift()).toBe(`${MEMBER} idle`)

  expect((await lab.cli(['team', 'resume', '--all'])).code).toBe(0)
  await note('go on')
  expect(await shift()).toBe(`${MEMBER} sent 3`)
}, 120_000)
