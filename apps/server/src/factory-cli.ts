import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** The factory's own CLI and the PATH a process gets that runs it: this server's own PATH may be launchd's short one. */
export function factoryCli(home: string): { factoryBin: string; path: string } {
  const ownBin = join(home, '.local', 'bin')
  const bin = join(ownBin, 'factory')
  return {
    factoryBin: existsSync(bin) ? bin : 'factory',
    path: [ownBin, join(home, '.bun', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH ?? ''].join(':'),
  }
}
