// heavy: apps/cli/test/landing.paths
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { dir, git, origin, useLandWorld, work } from './land-support.ts'

useLandWorld()

describe('the scratch repos of a land test', () => {
  test('background maintenance and auto gc are off in origin, the work clone and the other clone of every test', async () => {
    for (const repo of [origin, work, join(dir, 'other')]) {
      const values = await Promise.all(
        ['gc.auto', 'maintenance.auto', 'receive.autogc'].map((key) => git(repo, 'config', '--local', key)),
      )
      expect(values).toEqual(['0', 'false', 'false'])
    }
  })
})
