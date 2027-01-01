import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { $ } from 'bun'
import { gitGreen } from '../../src/adapters/git/green.ts'
import { ok } from '../../src/kernel/result.ts'

/** The `green` branch moved by real git: a bare origin, and the server's checkout of it. */
let work = ''
let checkout = ''
const commits: string[] = []
const GIT = ['-c', 'user.email=t@example.com', '-c', 'user.name=t']

const git = async (dir: string, ...args: string[]) => (await $`git -C ${dir} ${GIT} ${args}`.quiet().text()).trim()
const greenOnOrigin = async () =>
  (await git(join(work, 'origin.git'), 'for-each-ref', '--format=%(objectname)', 'refs/heads/green')) || null
const move = (sha: string) =>
  gitGreen({ locate: async () => ok(checkout) }).move({ repo: 'app', branch: 'master', sha })

beforeAll(async () => {
  work = await mkdtemp('/tmp/factory-green-')
  await $`git init --quiet --bare -b master ${join(work, 'origin.git')}`.quiet()
  const author = join(work, 'author')
  await $`git clone --quiet ${join(work, 'origin.git')} ${author}`.quiet()
  await git(author, 'checkout', '--quiet', '-b', 'master')
  for (const n of [1, 2, 3]) {
    await git(author, 'commit', '--quiet', '--allow-empty', '-m', `c${n}`)
    commits.push(await git(author, 'rev-parse', 'HEAD'))
  }
  await git(author, 'push', '--quiet', 'origin', 'master')
  await git(author, 'checkout', '--quiet', '-b', 'side', commits[0] as string)
  await git(author, 'commit', '--quiet', '--allow-empty', '-m', 'side')
  commits.push(await git(author, 'rev-parse', 'HEAD'))
  await git(author, 'push', '--quiet', 'origin', 'side')
  checkout = join(work, 'checkout')
  await $`git clone --quiet ${join(work, 'origin.git')} ${checkout}`.quiet()
})
afterAll(() => rm(work, { recursive: true, force: true }))

describe('moving green', () => {
  test('it is created, moves forward, and is never moved back or off master', async () => {
    const [first, second, third, side] = commits as [string, string, string, string]
    expect(await move(second)).toEqual(ok('moved'))
    expect(await greenOnOrigin()).toBe(second)
    expect(await move(second)).toEqual(ok('there'))
    expect(await move(first)).toEqual(ok('ahead'))
    expect(await greenOnOrigin()).toBe(second)
    expect(await move(side)).toMatchObject({ ok: false, error: { kind: 'refused' } })
    expect(await move(third)).toEqual(ok('moved'))
    expect(await greenOnOrigin()).toBe(third)
  })

  test('a green that left master is refused, not overwritten', async () => {
    const [, , third, side] = commits as [string, string, string, string]
    await git(join(work, 'origin.git'), 'update-ref', 'refs/heads/green', side)
    expect(await move(third)).toMatchObject({ ok: false, error: { kind: 'refused' } })
    expect(await greenOnOrigin()).toBe(side)
  })
})
