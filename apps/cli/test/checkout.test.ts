import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkoutNameOf, repoNameOfCheckout } from '../src/checkout.ts'

const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...env } = process.env
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { env })

test('a clone is named by its hub origin, else by its directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'checkout-'))
  try {
    const clone = join(root, '13131-1')
    mkdirSync(join(clone, 'sub'), { recursive: true })
    git(clone, 'init', '-q')
    expect(repoNameOfCheckout(clone)).toBe('13131-1')

    git(clone, 'remote', 'add', 'origin', '../../hub/software-factory.git')
    git(clone, 'commit', '-q', '--allow-empty', '-m', 'first')
    const worktree = join(root, 'elsewhere')
    git(clone, 'worktree', 'add', '-q', '--detach', worktree)
    expect(repoNameOfCheckout(join(clone, 'sub'))).toBe('software-factory')
    expect(repoNameOfCheckout(worktree)).toBe('software-factory')

    git(clone, 'remote', 'set-url', 'origin', 'git@example.com:owner/other.git')
    expect(repoNameOfCheckout(clone)).toBe('13131-1')

    // a config git cannot read names no repo, never the attempt directory
    writeFileSync(join(clone, '.git', 'config'), '[broken')
    expect(checkoutNameOf(clone)).toBeNull()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
