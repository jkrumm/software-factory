// scans: apps/console/src tests/e2e scripts/affected.ts
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { affected, matches, type Tree } from '../affected.ts'

const tree = (files: Record<string, string>): Tree => ({
  files: Object.keys(files),
  read: (path) => files[path] ?? '',
})
const small = tree({
  'apps/console/src/routes/index.tsx': "import { Home } from '@/home'\nexport const Route = Home",
  'apps/console/src/routes/work.tsx': "import { List } from '@/list'\nexport const Route = List",
  'apps/console/src/routes/work.$id.tsx': "import { One } from '@/one'\nexport const Route = One",
  'apps/console/src/home.tsx': 'export const Home = 1',
  'apps/console/src/list.tsx': 'export const List = 1',
  'apps/console/src/one.tsx': 'export const One = 1',
  'apps/console/src/one.test.ts': "import { One } from './one'\nOne",
  'tests/e2e/home.e2e.ts': "await page.goto('/')\nhref.split('/')",
  'tests/e2e/one.e2e.ts': ['await page.goto(`/work/$', '{id}?tab=all`)'].join(''),
  'tests/scenarios/boot.test.ts': '// scans: apps/server/src\n',
  'apps/server/src/main.ts': '',
  'apps/console/src/main.tsx': '',
  'scripts/run.ts': '',
  'docs/a.md': '',
  'bun.lock': '',
})

describe('affected', () => {
  test('a Console file picks the browser tests of its screen and of the screens under it', () => {
    expect(affected(small, ['apps/console/src/one.tsx']).picked).toEqual({
      unit: ['apps/console/src/one.test.ts'],
      scenarios: [],
      e2e: ['tests/e2e/one.e2e.ts'],
    })
    expect(affected(small, ['apps/console/src/list.tsx']).picked.e2e).toEqual(['tests/e2e/one.e2e.ts'])
  })

  const barrel = tree({
    'packages/c/package.json': '{"name":"@x/c"}',
    'packages/c/src/index.ts': [
      '// one line a module',
      "export * from './a.ts'",
      "export { b as renamed } from './b.ts'",
      "export * from './d.ts'",
    ].join('\n'),
    'packages/c/src/a.ts': 'export const a = 1',
    'packages/c/src/b.ts': 'export const b = 1',
    'packages/c/src/d.ts': 'export const d = 1\nexport type D = string',
    'apps/s/named-a.test.ts': "import { a, type D } from '@x/c'\na",
    'apps/s/named-b.test.ts': "import type { D } from '@x/c'\nimport {\n  renamed as r,\n} from '@x/c'\nr",
    'apps/s/space.test.ts': "import * as c from '@x/c'\nc",
    'apps/s/gone.test.ts': "import { removed } from '@x/c'\nremoved",
    'apps/s/lazy.test.ts': "import { a } from '@x/c'\nawait import('@x/c')\na",
  })
  const index = barrel.read('packages/c/src/index.ts')
  const unit = (changed: string[], before = index): string[] =>
    affected({ ...barrel, before: () => before }, changed).picked.unit.map((file) =>
      file.slice('apps/s/'.length, -'.test.ts'.length),
    )

  test('a name taken from a barrel reaches its module alone', () => {
    expect(unit(['packages/c/src/a.ts'])).toEqual(['named-a', 'space', 'gone', 'lazy'])
    expect(unit(['packages/c/src/b.ts'])).toEqual(['named-b', 'space', 'gone', 'lazy'])
    expect(unit(['packages/c/src/d.ts'])).toEqual(['space', 'gone', 'lazy'])
  })

  test('a changed barrel that hands on as before picks who takes all of it or a name it no longer has', () => {
    const changed = ['packages/c/src/index.ts']
    expect(unit(changed)).toEqual(['space', 'gone', 'lazy'])
    expect(affected({ ...barrel, before: () => index }, changed).everything).toEqual([])
  })

  test('a changed barrel that points a name at an unchanged module picks every taker', () => {
    const changed = ['packages/c/src/index.ts']
    const all = ['named-a', 'named-b', 'space', 'gone', 'lazy']
    expect(unit(changed, index.replace("from './b.ts'", "from './other.ts'"))).toEqual(all)
    expect(unit(changed, index.replace("export * from './a.ts'", ''))).toEqual(all)
    expect(affected(barrel, changed).picked.unit).toHaveLength(5)
    // a line added for a module that changed with it moves nothing else
    const added = index.replace("export * from './d.ts'", '')
    expect(unit([...changed, 'packages/c/src/d.ts'], added)).toEqual(['space', 'gone', 'lazy'])
  })

  test('a changed barrel that drops a line picks every taker, even of a module that changed with it', () => {
    const before = `${index}\nexport { d as a } from './d.ts'`
    const changed = ['packages/c/src/index.ts', 'packages/c/src/d.ts']
    expect(unit(changed, before)).toEqual(['named-a', 'named-b', 'space', 'gone', 'lazy'])
  })

  test('a docs change picks no browser test', () => {
    expect(affected(small, ['docs/a.md']).picked).toEqual({ unit: [], scenarios: [], e2e: [] })
  })

  test('a scans line picks the test that starts the code', () => {
    expect(affected(small, ['apps/server/src/main.ts']).picked.scenarios).toEqual(['tests/scenarios/boot.test.ts'])
  })

  test('a lockfile or a file nothing places picks everything', () => {
    for (const file of ['bun.lock', 'config/new.toml', 'scripts/run.ts', 'gone.config.ts']) {
      const result = affected(small, [file])
      expect(result.picked).toEqual(result.all)
    }
  })

  test('a distance is 0 for an edited test, 1 beside or importing the change, then one a step of imports', () => {
    const chain = tree({
      'apps/s/a.ts': 'export const a = 1',
      'apps/s/b.ts': "import { a } from './a.ts'\nexport const b = a",
      'apps/s/a.test.ts': "import { b } from './b.ts'\nb",
      'apps/s/near.test.ts': "import { a } from './a.ts'\na",
      'apps/s/far.test.ts': "import { b } from './b.ts'\nb",
      'apps/s/own.test.ts': '',
    })
    expect(affected(chain, ['apps/s/a.ts', 'apps/s/own.test.ts']).distance).toEqual({
      'apps/s/a.test.ts': 1,
      'apps/s/near.test.ts': 1,
      'apps/s/far.test.ts': 2,
      'apps/s/own.test.ts': 0,
    })
  })

  test('CI, the test setup and a migration are whole, a dependency is not', () => {
    for (const file of ['.github/workflows/ci.yml', 'tests/support/a.ts', 'apps/server/migrations/0001_a.sql'])
      expect(affected(small, [file]).whole).toBe(true)
    expect(affected(small, ['bun.lock']).whole).toBe(false)
  })

  const lock = (versions: Record<string, string>): string => `{
    "lockfileVersion": 1,
    "workspaces": { "": { "dependencies": { "elysia": "${versions.elysia}", }, "devDependencies": { "typescript": "${versions.typescript}", }, }, },
    "packages": {
      "elysia": ["elysia@${versions.elysia}", "", { "dependencies": { "cookie": "1" } }, "x"],
      "cookie": ["cookie@${versions.cookie}", "", {}, "x"],
      "typescript": ["typescript@${versions.typescript}", "", { "dependencies": { "native": "1" } }, "x"],
      "native": ["native@${versions.typescript}", "", {}, "x"],
    }
  }`
  const pkg = (versions: Record<string, string>): string =>
    JSON.stringify({
      dependencies: { elysia: versions.elysia },
      devDependencies: { typescript: versions.typescript },
    })
  const old = { elysia: '1', cookie: '1', typescript: '1' }
  const moved = (change: Partial<typeof old>) => {
    const now = { ...old, ...change }
    const at = tree({ 'package.json': pkg(now), 'bun.lock': lock(now), 'apps/s/a.test.ts': '' })
    const before = (path: string): string => (path === 'bun.lock' ? lock(old) : pkg(old))
    return affected({ ...at, before }, ['package.json', 'bun.lock']).picked.unit
  }

  test('a move of lint, format and type tools alone picks no test', () => {
    expect(moved({ typescript: '2' })).toEqual([])
    // cookie reached as a peer alone, which bun installs itself
    const asPeer = (text: string) => text.replace('"dependencies": { "cookie"', '"peerDependencies": { "cookie"')
    const now = { ...old, cookie: '2' }
    const at = tree({ 'bun.lock': asPeer(lock(now)), 'apps/s/a.test.ts': '' })
    expect(affected({ ...at, before: () => asPeer(lock(old)) }, ['bun.lock']).picked.unit).toEqual(['apps/s/a.test.ts'])
  })

  test('a move of anything a dependency reaches picks the tests', () => {
    expect(moved({ elysia: '2' })).toEqual(['apps/s/a.test.ts'])
    expect(moved({ cookie: '2' })).toEqual(['apps/s/a.test.ts'])
    expect(moved({ typescript: '2', cookie: '2' })).toEqual(['apps/s/a.test.ts'])
  })

  test('the entry module and a deleted code file pick nothing', () => {
    for (const file of ['apps/console/src/main.tsx', 'scripts/gone.ts'])
      expect(affected(small, [file]).picked).toEqual({ unit: [], scenarios: [], e2e: [] })
  })

  test('a deleted route picks every browser test', () => {
    expect(affected(small, ['apps/console/src/routes/gone.tsx']).picked.e2e).toEqual(affected(small, []).all.e2e)
  })

  test('a scans pathspec is a file, a directory or a glob', () => {
    expect(matches('apps/server/src/', 'apps/server/src/a.ts')).toBe(true)
    expect(matches('scripts/*.sh', 'scripts/a.sh')).toBe(true)
    expect(matches('apps/server', 'apps/server-two/a.ts')).toBe(false)
  })

  test('in this repository one page’s own component picks at most 25 browser files', () => {
    const root = join(import.meta.dir, '..', '..')
    const listed = Bun.spawnSync(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root })
    const here: Tree = {
      files: String(listed.stdout).split('\0').filter(Boolean),
      read: (path) => readFileSync(join(root, path), 'utf8'),
    }
    for (const component of [
      'apps/console/src/components/agent/part.tsx',
      'apps/console/src/components/project/chrome.tsx',
      'apps/console/src/components/fast/lost.tsx',
    ]) {
      const { e2e } = affected(here, [component]).picked
      expect(e2e.length).toBeGreaterThan(0)
      expect(e2e.length).toBeLessThanOrEqual(25)
    }
  })
})
