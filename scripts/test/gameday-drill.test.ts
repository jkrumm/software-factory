import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DRILL = join(import.meta.dir, '..', 'gameday', 'drill.sh')
const SETUP = join(import.meta.dir, '..', 'gameday', 'drill-setup.sh')

const run = async (script: string, env: Record<string, string>) => {
  const proc = Bun.spawn(['bash', script], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { out, err, code }
}

test('DRY_RUN=1 drill prints the five cases and touches nothing', async () => {
  const home = await mkdtemp(join(tmpdir(), 'drill-home-'))
  try {
    const evidence = join(home, 'evidence')
    const { out, code } = await run(DRILL, {
      DRY_RUN: '1',
      HOME: home,
      GAMEDAY_EVIDENCE: evidence,
      GAMEDAY_REMOTES: join(home, 'remotes'),
      GAMEDAY_SOURCE_ROOT: join(home, 'src'),
    })
    expect(code).toBe(0)
    const lines = out.trim().split('\n')
    expect(lines).toHaveLength(5)
    for (const name of ['killed server', 'hung pass', 'lost program', 'deploy killed half way', 'rollback'])
      expect(lines.some((line) => line.startsWith(`[dry-run] would run ${name}:`))).toBe(true)
    expect(existsSync(evidence)).toBe(false)
    expect(existsSync(join(home, 'remotes'))).toBe(false)
    expect(existsSync(join(home, '.software-factory'))).toBe(false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('DRY_RUN=1 drill-setup renders the schedule and installs nothing', async () => {
  const home = await mkdtemp(join(tmpdir(), 'drill-home-'))
  try {
    const { out, err, code } = await run(SETUP, { DRY_RUN: '1', HOME: home })
    // a worktree checkout refuses before it renders; the main checkout prints the plist
    if (code === 0) {
      expect(out).toContain('com.jkrumm.software-factory-drill')
      expect(out).toContain(join(home, '.local', 'bin', 'jobrun'))
      expect(out).not.toContain('__')
    } else {
      expect(err).toContain('worktree')
    }
    expect(existsSync(join(home, 'Library'))).toBe(false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
