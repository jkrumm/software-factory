// Preloaded into every `bun test` (bunfig.toml): no test reads or writes the account state of the person running it. A
// default path of packages/accounts under the real home is refused (src/paths.ts), here and in every CLI a test spawns with
// this environment, and the run fails even when the code under test swallowed the refusal. Seen 2026-12-01: a refresh test
// without a modes path ended the live mode override with its fake clock.
import { afterAll } from 'bun:test'
import { homedir } from 'node:os'
import { refusedHomePaths } from '../../packages/accounts/src/paths.ts'

process.env.CLAUDE_ACCOUNTS_GUARD_HOME = homedir()

afterAll(() => {
  if (refusedHomePaths.length)
    throw new Error(`tests reached for the real account state:\n${refusedHomePaths.join('\n')}`)
})
