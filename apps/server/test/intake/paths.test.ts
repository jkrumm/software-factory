import { describe, expect, test } from 'bun:test'
import { citedPaths } from '../../src/domains/intake/paths.ts'

describe('the file paths a signal cites', () => {
  test('are read with their line numbers and sentence ends cut, once each', () => {
    expect(
      citedPaths(
        'what: apps/share/src/a.test.ts:294-295 and (./scripts/verify.sh). See `docs/plan.yaml`, apps/share/src/a.test.ts:12:4.',
      ),
    ).toEqual(['apps/share/src/a.test.ts', 'scripts/verify.sh', 'docs/plan.yaml'])
  })

  test('leave out what names no project file: URLs, absolute and home paths, climbs, dependencies, names, directories', () => {
    expect(
      citedPaths(
        'https://example.com/a/b.ts /etc/hosts.conf ~/SourceRoot/x/y.ts ../x/y.ts node_modules/zod/index.js prewarm.test.ts apps/share and/or 1/2.5',
      ),
    ).toEqual([])
  })

  test('are capped', () => {
    expect(citedPaths(Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`).join(' '))).toHaveLength(20)
  })
})
