import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installLoop, nestedInstalls } from '../src/remote-step.ts'

const put = (root: string, path: string): void => {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), '')
}

describe('the lockfiles a step host installs', () => {
  test("the tracked ones below the root whose packages this worktree has, and the root's", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-installs-')))
    try {
      for (const path of ['bun.lock', 'web/bun.lock', 'fixtures/x/bun.lock', 'apps/a b/bun.lock']) put(root, path)
      Bun.spawnSync(['git', 'init', '-q'], { cwd: root })
      Bun.spawnSync(['git', 'add', '-A'], { cwd: root })
      put(root, 'untracked/bun.lock')
      for (const folder of ['web', 'apps/a b', 'untracked']) put(root, `${folder}/node_modules/p/index.js`)
      const folders = nestedInstalls(root)
      expect(folders).toEqual(['apps/a b', 'web'])

      // run as the host runs it, with a bun that only says where it stands
      put(root, 'bin/bun')
      writeFileSync(join(root, 'bin/bun'), '#!/bin/sh\npwd\n')
      chmodSync(join(root, 'bin/bun'), 0o755)
      const ran = Bun.spawnSync(['sh', '-c', installLoop(folders, '|| exit 125').join('\n')], {
        cwd: root,
        env: { PATH: `${join(root, 'bin')}:/usr/bin:/bin` },
      })
      expect(ran.stdout.toString().trim().split('\n')).toEqual([root, `${root}/apps/a b`, `${root}/web`])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
