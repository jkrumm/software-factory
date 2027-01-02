import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { detachedReleases } from '../../src/adapters/quality/release.ts'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-runner-')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const runner = () => detachedReleases({ dir, factoryBin: 'factory', path: '/usr/bin:/bin', lockDir: dir })
const KEY = 'release:app:1'
const own = () => join(dir, 'release-app-1')
const read = async () => {
  const answer = await runner().read(KEY)
  if (!answer.ok) throw new Error(answer.error.detail)
  return answer.value
}

test('a release that never began is absent', async () => {
  expect(await read()).toBe('absent')
})

test('one that has not said its process yet is running, and gone only after a minute without one', async () => {
  await mkdir(own())
  expect(await read()).toBe('running')
  const old = new Date(Date.now() - 61_000)
  await utimes(own(), old, old)
  expect(await read()).toBe('gone')
})

test('a process that ended without its result is gone; with it, its steps are read', async () => {
  await mkdir(own())
  await writeFile(join(own(), 'pid'), '999999999\n')
  expect(await read()).toBe('gone')
  for (const [name, text] of Object.entries({ deploy: '0', verify: '2', back: '0', done: '0', log: 'red' }))
    await writeFile(join(own(), name), text)
  expect(await read()).toEqual({ deploy: 0, verify: 2, back: 0, log: 'red' })
})
