import { describe, expect, test } from 'bun:test'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import { openCode } from '../../src/adapters/programs/opencode.ts'
import { quiesceVerdict } from '../../src/domains/leads/quiesce.ts'
import type { QuiesceProcess } from '../../src/domains/leads/ports.ts'
import type { SessionView } from '../../src/domains/leads/session.ts'

const NOW = new Date('2026-11-14T12:00:00Z')
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000)
const NAME = 'lead-7-1'
const WORKTREE = '/w/factory-7-1'

const idle: SessionView = {
  state: 'idle',
  turns: 3,
  turnStartedAt: null,
  lastTurnAt: minutesAgo(50),
  previousTurnAt: minutesAgo(90),
  lastEventAt: minutesAgo(45),
  idleSince: minutesAgo(45),
  walled: false,
  backgroundTasks: false,
  apiIncident: null,
  claudeSession: 'c0ffee00-0000-4000-8000-000000000001',
  transcriptPath: '/x/c.jsonl',
}

const root: QuiesceProcess = { pid: 100, ppid: 1, comm: 'claude', session: NAME }
const verdict = (over: Partial<Parameters<typeof quiesceVerdict>[0]> = {}) =>
  quiesceVerdict({
    now: NOW,
    afterMs: 30 * 60_000,
    session: NAME,
    waitingFree: true,
    waitSince: minutesAgo(40),
    view: idle,
    processes: [{ pid: 1, ppid: 0, comm: 'launchd', session: null }, root],
    worktree: WORKTREE,
    slotCwds: [],
    ...over,
  })

describe('quiescing a waiting lead', () => {
  test('a quiet idle lead alone in its tree is dormant', () => {
    expect(verdict()).toEqual({ quiesce: true })
  })

  test.each([
    ['a stall, which keeps its lead', { waitingFree: false }, 'claim'],
    ['a wait of unknown start', { waitSince: null }, 'unknown'],
    [
      'a wait younger than the threshold',
      { waitSince: minutesAgo(10), view: { ...idle, lastEventAt: minutesAgo(45) } },
      'long enough',
    ],
    ['a session that spoke inside the threshold', { view: { ...idle, lastEventAt: minutesAgo(5) } }, 'long enough'],
    ['a session mid-turn', { view: { ...idle, state: 'working' as const } }, 'working'],
    ['background work in flight', { view: { ...idle, backgroundTasks: true } }, 'background'],
    ['a session that is not known', { view: { ...idle, claudeSession: null } }, 'session id'],
    ['an unreadable process table', { processes: null }, 'process table'],
  ] as const)('not dormant: %s', (_name, over, why) => {
    const answer = verdict(over)
    expect(answer.quiesce).toBe(false)
    expect(JSON.stringify(answer)).toContain(why)
  })

  test('a process under the lead (a lock, a test, a shell) keeps it running; one of another session does not', () => {
    const child: QuiesceProcess = { pid: 200, ppid: 100, comm: 'zsh', session: NAME }
    const grandchild: QuiesceProcess = { pid: 300, ppid: 200, comm: 'bun', session: NAME }
    const other: QuiesceProcess = { pid: 400, ppid: 1, comm: 'claude', session: 'lead-8-1' }
    expect(verdict({ processes: [root, child] })).toMatchObject({ quiesce: false, why: 'process 200 runs in its tree' })
    expect(verdict({ processes: [root, grandchild, child] }).quiesce).toBe(false)
    expect(verdict({ processes: [root, other] })).toEqual({ quiesce: true })
  })

  test('a shell whose environment macOS hides, and what it runs, is below the lead (Issue 5388)', () => {
    const { helpers } = openCode({ bin: '/x/oc-lead', pluginDir: '/x/plugin', dbDir: '/x/db' })
    // the lead's own process has the terminal's core above it, never launchd
    const lead: QuiesceProcess = { pid: 100, ppid: 50, comm: 'opencode', session: NAME }
    const serve: QuiesceProcess = { pid: 200, ppid: 100, comm: 'opencode.exe', session: NAME }
    const shell: QuiesceProcess = { pid: 300, ppid: 200, comm: 'zsh', session: null }
    const land: QuiesceProcess = { pid: 400, ppid: 300, comm: 'bun', session: NAME }
    expect(verdict({ processes: [land, lead, serve, shell], helpers })).toMatchObject({ quiesce: false })
    expect(verdict({ processes: [lead, serve, shell], helpers })).toMatchObject({
      quiesce: false,
      why: 'process 300 runs in its tree',
    })
  })

  test('what a server a test left behind forked is not work of the lead', () => {
    const lead: QuiesceProcess = { ...root, ppid: 50 }
    const server: QuiesceProcess = { pid: 500, ppid: 1, comm: 'postgres', session: NAME }
    const worker: QuiesceProcess = { pid: 501, ppid: 500, comm: 'postgres:', session: null }
    expect(verdict({ processes: [lead, server, worker] })).toEqual({ quiesce: true })
  })

  test("Claude Code's caffeinate is no tool", () => {
    const { helpers } = claudeCode({ bin: '/x/claude', accountsFile: '/x/accounts.json', home: '/x' })
    const awake: QuiesceProcess = { pid: 600, ppid: 100, comm: 'caffeinate', session: null }
    expect(verdict({ processes: [{ ...root, ppid: 50 }, awake], helpers })).toEqual({ quiesce: true })
  })

  test('a lead the table does not show is not dormant on a guess', () => {
    expect(verdict({ processes: [{ pid: 1, ppid: 0, comm: 'launchd', session: null }] })).toMatchObject({
      quiesce: false,
      why: 'its process is not in the process table',
    })
  })

  test("OpenCode's own server below the lead is no tool; a process below the server is one", () => {
    const { helpers } = openCode({ bin: '/x/oc-lead', pluginDir: '/x/plugin', dbDir: '/x/db' })
    const lead: QuiesceProcess = { pid: 100, ppid: 1, comm: 'opencode', session: NAME }
    const serve: QuiesceProcess = { pid: 200, ppid: 100, comm: 'opencode.exe', session: NAME }
    const tool: QuiesceProcess = { pid: 300, ppid: 200, comm: 'zsh', session: NAME }
    expect(verdict({ processes: [lead, serve], helpers })).toEqual({ quiesce: true })
    expect(verdict({ processes: [lead, serve, tool], helpers })).toMatchObject({
      quiesce: false,
      why: 'process 300 runs in its tree',
    })
    // a second server a tool started is not the program's own
    expect(verdict({ processes: [lead, serve, { ...serve, pid: 400, ppid: 200 }], helpers }).quiesce).toBe(false)
    expect(verdict({ processes: [lead, serve] }).quiesce).toBe(false)
  })

  test('a slot granted to its worktree or below keeps it; a sibling directory does not', () => {
    expect(verdict({ slotCwds: [WORKTREE] }).quiesce).toBe(false)
    expect(verdict({ slotCwds: [`${WORKTREE}/apps/server`] }).quiesce).toBe(false)
    expect(verdict({ slotCwds: [`${WORKTREE}-other`, '/w/factory-8-1'] })).toEqual({ quiesce: true })
  })
})
