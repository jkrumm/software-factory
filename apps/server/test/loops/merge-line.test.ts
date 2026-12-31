import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FIX_SHIFT_MS } from '@software-factory/contract'
import { hostMergeLine, keptLines } from '../../src/adapters/selfwatch/merge-line.ts'
import { countLiveWork, type Idle, type LiveWorkDeps } from '../../src/app/loops/steward.ts'
import { decideIdle, DEFAULT_STEWARD_RULES } from '../../src/domains/planning/stall.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const NOW = new Date('2026-11-29T19:00:00Z')
const STARTED = 'Sun Nov 29 18:00:00 2026'
/** the lead whose `factory land` is in the line: a live process in its worktree */
const LAND = 4242
/** an entry whose process has exited */
const GONE = 4243

/**
 * `ps` and `lsof` are fakes answering from the tables the test writes, so the block does not depend on the host's tools
 * (the step image has no lsof), its process table, or its speed. The adapter's own rules are what is under test.
 */
const FAKE_PS = `#!/bin/sh
dir=$(dirname "$0")
pids=
while [ $# -gt 0 ]; do
  [ "$1" = -p ] && pids=$2
  shift
done
for pid in $(echo "$pids" | tr ',' ' '); do
  grep "^$pid " "$dir/ps.txt" || true
done
`

const FAKE_LSOF = `#!/bin/sh
dir=$(dirname "$0")
pids=
while [ $# -gt 0 ]; do
  [ "$1" = -p ] && pids=$2
  shift
done
awk -v want="$pids" 'BEGIN { n = split(want, a, ","); for (i = 1; i <= n; i++) w[a[i]] = 1 }
  /^p/ { keep = (substr($0, 2) in w) }
  keep' "$dir/lsof.txt"
`

/** A live process: its start time as `ps -o lstart=` prints it, and the directory `lsof` reports for it. */
interface Proc {
  start: string
  cwd: string | null
}

let root: string
let locks: string
let bin: string
const alive = new Map<number, Proc>()

const worktree = (name: string) => join(root, name)
/** the path `lsof` prints: resolved, as the adapter compares it */
const cwdOf = (name: string) => realpathSync(worktree(name))

const syncProcesses = () => {
  const ps = [...alive].map(([pid, p]) => `${pid} ${p.start}\n`).join('')
  const lsof = [...alive].flatMap(([pid, p]) => (p.cwd === null ? [] : [`p${pid}`, `n${p.cwd}`])).join('\n')
  writeFileSync(join(bin, 'ps.txt'), ps)
  writeFileSync(join(bin, 'lsof.txt'), lsof === '' ? '' : `${lsof}\n`)
}

const live = (pid: number, cwd: string | null, start = STARTED) => {
  alive.set(pid, { start, cwd })
  syncProcesses()
}

/** An entry as `factory land` leaves it; its path. */
const queued = (pid: number, identity = `${pid}@${STARTED}`) => {
  const line = join(locks, 'app.merge.queue')
  mkdirSync(line, { recursive: true })
  const entry = join(line, `${String(NOW.getTime()).padStart(15, '0')}-${pid}-0a1b2c3d`)
  writeFileSync(entry, identity)
  return entry
}

const hostLine = (over: Partial<Parameters<typeof hostMergeLine>[0]> = {}) =>
  hostMergeLine({ dir: locks, lsofBin: join(bin, 'lsof'), psBin: join(bin, 'ps'), ...over })

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'merge-line-'))
  locks = join(root, 'locks')
  bin = join(root, 'bin')
  mkdirSync(bin)
  for (const [name, body] of [
    ['ps', FAKE_PS],
    ['lsof', FAKE_LSOF],
  ] as const) {
    writeFileSync(join(bin, name), body)
    chmodSync(join(bin, name), 0o755)
  }
  for (const name of ['factory-1-1', 'factory-1-10']) mkdirSync(worktree(name))
  live(LAND, cwdOf('factory-1-10'))
  queued(LAND)
})
afterAll(() => {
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
      unheard: 0,
      lastEvent: 'v3 admitted',
      background: false,
      inMergeLine: false,
    },
    facts: {} as Idle['facts'],
  }
}

/** What the steward makes of it after the read of its live work. */
async function judged(idle: Idle) {
  const deps: LiveWorkDeps = {
    clock: { now: () => NOW },
    rules: DEFAULT_STEWARD_RULES,
    slots: async () => ok([]),
    ciLive: { running: async () => ok(false) },
    mergeLine: hostLine(),
  }
  await countLiveWork(deps, idle)
  return { nudge: decideIdle(idle.idle, NOW, DEFAULT_STEWARD_RULES).kind }
}

describe('a lead in the merge line is waiting, not idle', () => {
  test('30 minutes in line: no nudge', async () => {
    expect(await judged(quietFor30Minutes('factory-1-10'))).toEqual({ nudge: 'wait' })
  })

  test('hours in line, past the background threshold: still neither, whatever its turn listed', async () => {
    const idle = quietFor30Minutes('factory-1-10')
    const since = new Date(NOW.getTime() - 3 * 60 * 60_000)
    Object.assign(idle.idle, { idleSince: since, quietSince: since, background: true })
    expect(await judged(idle)).toEqual({ nudge: 'wait' })
  })

  test('as quiet with no call in line (another worktree has one, with a name that begins alike): a nudge', async () => {
    expect(await judged(quietFor30Minutes('factory-1-1'))).toEqual({ nudge: 'wake' })
  })

  test('an entry whose call is gone counts for nobody, and no directory is an empty line', async () => {
    queued(GONE, `${GONE}@${STARTED}`)
    const line = hostLine()
    expect(await line.waiting(worktree('factory-1-1'))).toEqual(ok(false))
    expect(await line.waiting(worktree('factory-1-10'))).toEqual(ok(true))
    expect(await hostLine({ dir: join(root, 'none') }).waiting(worktree('factory-1-10'))).toEqual(ok(false))
  })

  test('since when it waits is the entry it left, and since when it holds is its lock', async () => {
    expect(await hostLine().standing(worktree('factory-1-10'))).toEqual(ok({ askedAt: NOW, heldSince: null }))
    const lock = join(locks, 'app.merge.lock')
    symlinkSync(`${LAND}@${STARTED}`, lock)
    try {
      expect(await hostLine().standing(worktree('factory-1-10'))).toEqual(
        ok({ askedAt: NOW, heldSince: lstatSync(lock).mtime }),
      )
      expect(await hostLine().standing(worktree('factory-1-1'))).toEqual(ok({ askedAt: null, heldSince: null }))
    } finally {
      rmSync(lock)
    }
  })

  test('an entry sorted to the front, the fix of a red default branch, reads as asked when it asked', async () => {
    const entry = join(locks, 'app.merge.queue', `${String(NOW.getTime() - FIX_SHIFT_MS).padStart(15, '0')}-${LAND}-0f`)
    const own = queued(LAND)
    rmSync(own)
    writeFileSync(entry, `${LAND}@${STARTED}`)
    try {
      expect(await hostLine().standing(worktree('factory-1-10'))).toEqual(ok({ askedAt: NOW, heldSince: null }))
    } finally {
      rmSync(entry)
      queued(LAND)
    }
  })

  test("a land's CI wait is read since its entry, and one of a call that is gone counts for nobody", async () => {
    const waits = join(locks, 'app.ci.waits')
    mkdirSync(waits)
    const entry = (pid: number) => join(waits, `${String(NOW.getTime()).padStart(15, '0')}-${pid}-0a`)
    writeFileSync(entry(GONE), `${GONE}@${STARTED}`)
    const ciSince = async () => {
      const found = await hostLine().standings([worktree('factory-1-10')])
      return found.ok ? found.value.get(worktree('factory-1-10'))?.ciSince : found.error
    }
    try {
      expect(await ciSince()).toBeNull()
      writeFileSync(entry(LAND), `${LAND}@${STARTED}`)
      expect(await ciSince()).toEqual(NOW)
    } finally {
      rmSync(waits, { recursive: true })
    }
  })

  test('the mark of the locks differs once one is taken or dropped', () => {
    const lock = join(locks, 'app.lock')
    const before = hostLine().lockMarks?.()
    symlinkSync(`${LAND}@${STARTED}`, lock)
    expect(hostLine().lockMarks?.()).not.toBe(before)
    rmSync(lock)
    expect(hostLine().lockMarks?.()).toBe(before)
  })

  test('every worktree is read at once, the deploy lock a call holds with it', async () => {
    const window = join(locks, 'app.merge.lock')
    const deploy = join(locks, 'app.lock')
    symlinkSync(`${LAND}@${STARTED}`, window)
    symlinkSync(`${LAND}@${STARTED}`, deploy)
    try {
      expect(await hostLine().standings([worktree('factory-1-10'), worktree('factory-1-1')])).toEqual(
        ok(
          new Map([
            [
              worktree('factory-1-10'),
              {
                askedAt: NOW,
                heldSince: lstatSync(window).mtime,
                deployingSince: lstatSync(deploy).mtime,
                ciSince: null,
              },
            ],
            [worktree('factory-1-1'), { askedAt: null, heldSince: null, deployingSince: null, ciSince: null }],
          ]),
        ),
      )
      // the deploy lock is no merge window
      expect(await hostLine().heldProjects()).toEqual(ok(new Set(['app'])))
      rmSync(window)
      expect(await hostLine().heldProjects()).toEqual(ok(new Set()))
    } finally {
      rmSync(window, { force: true })
      rmSync(deploy)
    }
  })

  test('an entry left behind whose pid another process has now counts for nobody', async () => {
    const REUSED = 4300
    live(REUSED, cwdOf('factory-1-1'), 'Mon Nov 30 09:00:00 2026')
    try {
      const entry = queued(REUSED, `${REUSED}@${STARTED}`)
      expect(await hostLine().waiting(worktree('factory-1-1'))).toEqual(ok(false))
      // a bare pid, written before entries named a start time, is judged by the pid alone, as the lock judges it
      writeFileSync(entry, String(REUSED))
      expect(await hostLine().waiting(worktree('factory-1-1'))).toEqual(ok(true))
      rmSync(entry)
    } finally {
      alive.delete(REUSED)
      syncProcesses()
    }
  })

  test('a line that cannot be asked about is an error, so the lead is judged by its clock', async () => {
    for (const broken of [{ lsofBin: join(root, 'no-lsof') }, { psBin: join(root, 'no-ps') }]) {
      expect((await hostLine(broken).waiting(worktree('factory-1-10'))).ok).toBe(false)
    }
  })
})

describe('the deploy lock of a project', () => {
  test('held while its caller lives; a merge window or a dead caller is no deploy; an unreadable lock is an error', async () => {
    const lock = join(locks, 'app.lock')
    const window = join(locks, 'app.merge.lock')
    symlinkSync(`${LAND}@${STARTED}`, window)
    try {
      expect(await hostLine().deploying('app')).toEqual(ok(false))
      symlinkSync(`${LAND}@${STARTED}`, lock)
      expect(await hostLine().deploying('app')).toEqual(ok(true))
      expect(await hostLine().deploying('other')).toEqual(ok(false))
      rmSync(lock)
      symlinkSync(`${GONE}@${STARTED}`, lock)
      expect(await hostLine().deploying('app')).toEqual(ok(false))
      rmSync(lock)
      writeFileSync(lock, 'not a symlink')
      expect((await hostLine().deploying('app')).ok).toBe(false)
    } finally {
      rmSync(lock, { force: true })
      rmSync(window, { force: true })
    }
  })
})

describe('who holds the merge window', () => {
  const holding = (name: string) => hostLine().holding([worktree(name)])

  test("the lock's live caller, not the waiter in line or a lock left behind", async () => {
    const lock = join(locks, 'app.merge.lock')
    // a call in line holds nothing
    expect(await holding('factory-1-10')).toEqual(ok(false))
    symlinkSync(`${LAND}@${STARTED}`, lock)
    expect(await holding('factory-1-10')).toEqual(ok(true))
    expect(await holding('factory-1-1')).toEqual(ok(false))
    rmSync(lock)
    symlinkSync(`${GONE}@${STARTED}`, lock)
    expect(await holding('factory-1-10')).toEqual(ok(false))
    rmSync(lock)
  })

  test('the projects held are those whose lock names a live caller', async () => {
    symlinkSync(`${LAND}@${STARTED}`, join(locks, 'app.merge.lock'))
    symlinkSync(`${GONE}@${STARTED}`, join(locks, 'other.merge.lock'))
    try {
      expect(await hostLine().heldProjects()).toEqual(ok(new Set(['app'])))
    } finally {
      rmSync(join(locks, 'app.merge.lock'))
      rmSync(join(locks, 'other.merge.lock'))
    }
  })

  test('a lock that cannot be read is an error, never a free window', async () => {
    const lock = join(locks, 'app.merge.lock')
    writeFileSync(lock, 'not a symlink')
    try {
      expect((await holding('factory-1-10')).ok).toBe(false)
    } finally {
      rmSync(lock)
    }
  })
})

test('the merge lines are read once for some seconds, and a failed read is read again', async () => {
  let reads = 0
  let fails = true
  let now = NOW.getTime()
  const kept = keptLines(
    {
      lines: async () => {
        reads++
        return fails ? err(portError('timeout', 'ps did not answer')) : ok([])
      },
    },
    { now: () => new Date(now) },
    10_000,
  )
  expect((await kept.lines()).ok).toBe(false)
  fails = false
  await kept.lines()
  await kept.lines()
  expect(reads).toBe(2)
  now += 10_000
  await kept.lines()
  expect(reads).toBe(3)
})
