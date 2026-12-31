import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reapHygieneDir, withCheckout } from '../../src/adapters/hygiene/checkout.ts'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import { AGW_CALL_LEASE_MS } from '../../src/kernel/agw.ts'
import { withPassStop } from '../../src/kernel/pass-stop.ts'
import { ok } from '../../src/kernel/result.ts'

describe('reapHygieneDir', () => {
  test('a boot removes the throwaway checkouts a killed pass left under the data directory, target and all', async () => {
    const data = mkdtempSync(join(tmpdir(), 'reap-'))
    const hygiene = join(data, 'hygiene')
    mkdirSync(join(hygiene, 'shutterflow-e3b8d5c-ClgeSk', 'target', 'debug'), { recursive: true })
    writeFileSync(join(hygiene, 'shutterflow-e3b8d5c-ClgeSk', 'target', 'debug', 'artifact'), 'x'.repeat(4096))
    mkdirSync(join(hygiene, 'software-factory-484d7c5-UwhmU6'))
    expect(await reapHygieneDir(data, { openCalls: false })).toBe(2)
    expect(readdirSync(hygiene)).toEqual([])
  })

  test('a boot with a lapsed call keeps the checkout its run may still read and removes an old one; one without removes both', async () => {
    const data = mkdtempSync(join(tmpdir(), 'reap-'))
    const hygiene = join(data, 'hygiene')
    mkdirSync(join(hygiene, 'app-484d7c5-fresh'), { recursive: true })
    mkdirSync(join(hygiene, 'app-e3b8d5c-old'))
    const old = new Date(Date.now() - AGW_CALL_LEASE_MS - 60_000)
    utimesSync(join(hygiene, 'app-e3b8d5c-old'), old, old)
    expect(await reapHygieneDir(data, { openCalls: true })).toBe(1)
    expect(readdirSync(hygiene)).toEqual(['app-484d7c5-fresh'])
    mkdirSync(join(hygiene, 'app-e3b8d5c-old'))
    expect(await reapHygieneDir(data, { openCalls: false })).toBe(2)
    expect(readdirSync(hygiene)).toEqual([])
  })

  test('no hygiene directory yet is nothing to reap', async () => {
    const data = mkdtempSync(join(tmpdir(), 'reap-'))
    expect(await reapHygieneDir(data, { openCalls: false })).toBe(0)
  })
})

describe('withCheckout at a stop', () => {
  test('a stop that lands while the checkout is removed keeps what the finished pass came to', async () => {
    const base = mkdtempSync(join(tmpdir(), 'checkout-stop-'))
    const repo = join(base, 'repo')
    const run = (...args: string[]) => {
      const done = Bun.spawnSync(['git', '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-C', repo, ...args])
      if (done.exitCode !== 0) throw new Error(done.stderr.toString())
    }
    mkdirSync(repo)
    run('init', '-q', '-b', 'master')
    // the checkout below adds a worktree: git's auto maintenance would prune its record mid-add (see stale.test.ts)
    run('config', 'maintenance.auto', 'false')
    run('commit', '-q', '--allow-empty', '-m', 'init')
    run('remote', 'add', 'origin', repo)
    // git, but a worktree removal that never ends by itself
    const removing = join(base, 'removing')
    const git = join(base, 'git')
    writeFileSync(
      git,
      `#!/bin/sh\ncase "$*" in *"worktree remove"*) : > ${removing}; exec sleep 300 ;; esac\nexec git "$@"\n`,
    )
    chmodSync(git, 0o755)
    const draining = new AbortController()
    const pass = withPassStop(draining.signal, () =>
      withCheckout(
        { ...defaultTools(git) },
        { locate: async () => ok(repo) },
        join(base, 'data'),
        'repo',
        null,
        async () => 'swept',
      ),
    )
    while (!existsSync(removing)) await Bun.sleep(10)
    draining.abort()
    expect(await pass).toEqual(ok('swept'))
  }, 20_000)
})
