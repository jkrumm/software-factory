// The guard of the live account state (tests/support/state-guard.ts, paths.ts): a default state path under the guarded home is refused.
import { expect, test } from 'bun:test'
import { homedir } from 'node:os'
import { cacheDir, historyDir, modesPath, picksPath, refusedHomePaths, registryWritePath } from '../src/paths.ts'

test('a default state path under the real home is refused and noted; a path given by the environment is not', () => {
  const names = [
    'CLAUDE_ACCOUNTS_GUARD_HOME',
    'CLAUDE_ACCOUNTS_REGISTRY',
    'CLAUDE_ACCOUNTS_CACHE_DIR',
    'CLAUDE_ACCOUNTS_PICKS',
    'CLAUDE_ACCOUNTS_MODES',
    'CLAUDE_ACCOUNTS_HISTORY',
  ]
  const before = names.map((n) => [n, process.env[n]] as const)
  const noted = refusedHomePaths.length
  try {
    for (const n of names) delete process.env[n]
    process.env.CLAUDE_ACCOUNTS_GUARD_HOME = homedir()
    for (const path of [cacheDir, picksPath, modesPath, historyDir, registryWritePath])
      expect(path).toThrow('the real account state')
    expect(refusedHomePaths.length).toBe(noted + 5)
    process.env.CLAUDE_ACCOUNTS_MODES = '/tmp/x/modes.json'
    expect(modesPath()).toBe('/tmp/x/modes.json')
  } finally {
    // the refusals asked for here must not fail the run
    refusedHomePaths.splice(noted)
    for (const [n, v] of before)
      if (v === undefined) delete process.env[n]
      else process.env[n] = v
  }
})
