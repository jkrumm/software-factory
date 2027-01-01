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
