import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ALLOW_FILE, checkConsoleSites, ROOT } from '../console-sites.ts'

let root: string | undefined

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function check(files: Record<string, string>, allow = '') {
  root = await mkdtemp('/tmp/factory-console-sites-')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return checkConsoleSites(root, allow)
}

const SRC = 'apps/server/src'

describe('console-sites', () => {
  test('refuses a bare console.error and a bare console.warn', async () => {
    const problems = await check({
      [`${SRC}/a.ts`]: "console.error('x')\n",
      [`${SRC}/app/b.ts`]: 'const log = (m: string) => console.warn(m)\n',
    })
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('apps/server/src/a.ts:1')
    expect(problems[1]).toContain('apps/server/src/app/b.ts:1')
  })

  test('lets through console.log, comments, tests, the telemetry, adapters/otel and the one-shot checks', async () => {
    expect(
      await check({
        [`${SRC}/a.ts`]: "console.log('x')\n// a console.error record\n/** console.warn */\n",
        [`${SRC}/a.test.ts`]: "console.error('x')\n",
        [`${SRC}/kernel/telemetry.ts`]: "console.error('x')\n",
        [`${SRC}/adapters/otel/console.ts`]: "console.warn('x')\n",
        [`${SRC}/issue-rows-check.ts`]: "console.error('x')\n",
        [`${SRC}/migrate-check.ts`]: "console.error('x')\n",
      }),
    ).toEqual([])
  })

  test('an allowed file passes at its count; more sites fail, fewer make the line stale', async () => {
    const allow = '# c\napps/server/src/adapters/x.ts 2  # site only\n'
    const at = (n: number) => ({ [`${SRC}/adapters/x.ts`]: "console.error('x')\n".repeat(n) })
    expect(await check(at(2), allow)).toEqual([])
    expect((await check(at(3), allow))[0]).toContain('x.ts:3')
    expect((await check(at(1), allow))[0]).toContain('has 1 bare site(s), not 2')
    expect((await check(at(0), allow))[0]).toContain('has 0 bare site(s), not 2')
  })

  test('an allow line for a missing file, or without a reason, is a problem', async () => {
    expect((await check({ [`${SRC}/a.ts`]: '' }, 'apps/server/src/gone.ts 1  # site only\n'))[0]).toContain(
      'does not exist',
    )
    expect((await check({ [`${SRC}/a.ts`]: '' }, 'apps/server/src/a.ts 1\n'))[0]).toContain('needs "<path> <count>')
  })

  test('the repo as it stands has no finding, and the script exits 1 on a root with a bare site', async () => {
    expect(await checkConsoleSites(ROOT, await Bun.file(ALLOW_FILE).text())).toEqual([])
    root = await mkdtemp('/tmp/factory-console-sites-')
    await mkdir(join(root, SRC), { recursive: true })
    await writeFile(join(root, SRC, 'bare.ts'), "console.error('x')\n")
    const bad = Bun.spawnSync(['bun', join(ROOT, 'scripts/console-sites.ts'), '--root', root], { stderr: 'pipe' })
    expect(bad.exitCode).toBe(1)
    const good = Bun.spawnSync(['bun', join(ROOT, 'scripts/console-sites.ts')], { stderr: 'pipe' })
    expect(good.exitCode).toBe(0)
  })
})
