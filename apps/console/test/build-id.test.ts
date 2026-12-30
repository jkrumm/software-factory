import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildId } from '../scripts/build-id.ts'

let root = ''

function put(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'build-id-'))
  for (const path of [
    'apps/console/src/pages/now.tsx',
    'apps/console/public/theme-init.js',
    'apps/console/index.html',
    'apps/console/vite.config.ts',
    'apps/console/package.json',
    'apps/console/tsconfig.json',
    'packages/contract/src/index.ts',
    'packages/contract/package.json',
    '.basalt/manifest.json',
    'bun.lock',
  ])
    put(path, path)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('buildId', () => {
  test('is equal for equal sources', () => {
    expect(buildId(root)).toBe(buildId(root))
    expect(buildId(root)).toMatch(/^[0-9a-f]{10}$/)
  })

  test.each([
    ['a changed byte', () => put('apps/console/src/pages/now.tsx', 'other')],
    [
      'a renamed file',
      () => renameSync(join(root, 'apps/console/src/pages/now.tsx'), join(root, 'apps/console/src/then.tsx')),
    ],
    ['a changed bun.lock', () => put('bun.lock', 'other')],
  ])('is another after %s', (_name, change) => {
    const before = buildId(root)
    change()
    expect(buildId(root)).not.toBe(before)
  })

  test('is the same after a change outside the list', () => {
    const before = buildId(root)
    put('README.md', 'words')
    put('apps/server/src/main.ts', 'words')
    expect(buildId(root)).toBe(before)
  })

  test('refuses a listed path that is missing', () => {
    rmSync(join(root, 'apps/console/public'), { recursive: true })
    expect(() => buildId(root)).toThrow('apps/console/public')
  })
})
