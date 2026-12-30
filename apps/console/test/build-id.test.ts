// scans: apps/console/src packages/contract/src
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { buildId, INPUTS } from '../scripts/build-id.ts'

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
    'config/team.json',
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
    ['a changed config file', () => put('config/team.json', 'other')],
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

test('every file the sources import from outside their folders is an input', () => {
  const repo = join(import.meta.dir, '../../..')
  const folders = ['apps/console/src', 'packages/contract/src']
  const outside = folders.flatMap((folder) =>
    [...new Bun.Glob('**/*.{ts,tsx}').scanSync(join(repo, folder))].flatMap((name) => {
      const file = join(repo, folder, name)
      return [...readFileSync(file, 'utf8').matchAll(/(?:from |import\()'(\.\.?\/[^']*)'/g)]
        .map((match) => relative(repo, join(dirname(file), match[1] ?? '')))
        .filter((path) => !folders.some((own) => path.startsWith(`${own}/`)))
    }),
  )
  expect(outside).toContain('config/team.json')
  expect(outside.filter((path) => !INPUTS.includes(path))).toEqual([])
})
