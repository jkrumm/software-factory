import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostMergeLine } from '../../src/adapters/selfwatch/merge-line.ts'
import { countLiveWork, type Idle, type LiveWorkDeps } from '../../src/app/loops/steward.ts'
import { idleFindings } from '../../src/domains/improve/selfwatch.ts'
import { decideIdle, DEFAULT_STEWARD_RULES, idleClockStart } from '../../src/domains/planning/stall.ts'
import { ok } from '../../src/kernel/result.ts'

const LSOF = Bun.which('lsof') ?? '/usr/sbin/lsof'
const NOW = new Date('2026-11-29T19:00:00Z')

let root: string
let locks: string
/** stands for a lead's `factory land`: a process whose directory is the lead's worktree */
let land: ReturnType<typeof Bun.spawn>

const worktree = (name: string) => join(root, name)

const queued = (pid: number) => {
  const line = join(locks, 'app.merge.queue')
  mkdirSync(line, { recursive: true })
  writeFileSync(join(line, `${String(NOW.getTime()).padStart(15, '0')}-${pid}-0a1b2c3d`), String(pid))
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'merge-line-'))
  locks = join(root, 'locks')
  for (const name of ['factory-1-1', 'factory-1-10']) mkdirSync(worktree(name))
  land = Bun.spawn(['sleep', '60'], { cwd: worktree('factory-1-10') })
  queued(land.pid)
})
afterAll(() => {
  land.kill()
  rmSync(root, { recursive: true, force: true })
})

/** A lead whose turn ended 30 minutes ago with nothing reported, and no background work, slot or CI run to show for it. */
const quietFor30Minutes = (name: string): Idle => {
  const since = new Date(NOW.getTime() - 30 * 60_000)
  return {
    work: { repo: 'app', worktree: worktree(name), branch: 'factory/1-1' },
    idle: {
      idleSince: since,
      quietSince: since,
      verdictAt: null,
      attempt: 1,
      pendingRevision: null,
      wakes: 0,
      lastEvent: 'v3 admitted',
      background: false,
      inMergeLine: false,
    },
    facts: {} as Idle['facts'],
  }
}

/** What the steward and self-watch make of it, each after the same read of its live work. */
async function judged(idle: Idle) {
  const deps: LiveWorkDeps = {
    clock: { now: () => NOW },
    rules: DEFAULT_STEWARD_RULES,
    slots: async () => ok([]),
    ciLive: { running: async () => ok(false) },
    mergeLine: hostMergeLine({ dir: locks, lsofBin: LSOF }),
  }
  await countLiveWork(deps, idle)
  return {
    nudge: decideIdle(idle.idle, NOW, DEFAULT_STEWARD_RULES).kind,
    findings: idleFindings(
      [
        {
          issue: 'issue_1',
          title: 'A change',
          lead: 'lead-1-1',
          idleSince: idleClockStart(idle.idle, DEFAULT_STEWARD_RULES),
          background: idle.idle.background,
          inMergeLine: idle.idle.inMergeLine,
        },
      ],
      NOW,
      DEFAULT_STEWARD_RULES,
    ).length,
  }
}

describe('a lead in the merge line is waiting, not idle', () => {
  test('30 minutes in line: no nudge and no lead_idle finding', async () => {
    expect(await judged(quietFor30Minutes('factory-1-10'))).toEqual({ nudge: 'wait', findings: 0 })
  })

  test('hours in line, past the background threshold: still neither, whatever its turn listed', async () => {
    const idle = quietFor30Minutes('factory-1-10')
    const since = new Date(NOW.getTime() - 3 * 60 * 60_000)
    Object.assign(idle.idle, { idleSince: since, quietSince: since, background: true })
    expect(await judged(idle)).toEqual({ nudge: 'wait', findings: 0 })
  })

  test('as quiet with no call in line (another worktree has one, with a name that begins alike): both', async () => {
    expect(await judged(quietFor30Minutes('factory-1-1'))).toEqual({ nudge: 'wake', findings: 1 })
  })

  test('an entry whose call is gone counts for nobody, and no directory is an empty line', async () => {
    const gone = Bun.spawn(['true'], { cwd: worktree('factory-1-1') })
    await gone.exited
    queued(gone.pid)
    const line = hostMergeLine({ dir: locks, lsofBin: LSOF })
    expect(await line.waiting(worktree('factory-1-1'))).toEqual(ok(false))
    expect(await line.waiting(worktree('factory-1-10'))).toEqual(ok(true))
    expect(await hostMergeLine({ dir: join(root, 'none'), lsofBin: LSOF }).waiting(worktree('factory-1-10'))).toEqual(
      ok(false),
    )
  })

  test('a line that cannot be asked about is an error, so the lead is judged by its clock', async () => {
    const line = hostMergeLine({ dir: locks, lsofBin: join(root, 'no-lsof') })
    expect((await line.waiting(worktree('factory-1-10'))).ok).toBe(false)
  })
})
