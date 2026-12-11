import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { footprintMibOf, footprintReader } from '../src/footprint.ts'
import { lastTree } from '../src/process-tree.ts'
import { slotVerb } from '../src/slot.ts'

const darwin = process.platform === 'darwin'

test('the footprint of a tree is the sum of what can be read', () => {
  const read = (pid: number) => (pid === 3 ? null : pid * 1024 * 1024)
  expect(footprintMibOf([1, 2, 3], read)).toBe(3)
})

test('a listing that failed leaves the tree as last listed', () => {
  const row = (pid: number, ppid: number) => ({ pid, ppid, rssKib: 0, cpuSeconds: 0, command: '' })
  const pidsOf = lastTree(10)
  expect(pidsOf(null)).toEqual([10])
  expect(pidsOf([row(10, 1), row(11, 10), row(12, 1)])).toEqual([10, 11])
  expect(pidsOf(null)).toEqual([10, 11])
})

/** A quick run needs no server: its one place is a lock file. */
async function quick(ceilingMib: number, script: string) {
  const dir = await mkdtemp(join(tmpdir(), 'factory-slot-memory-'))
  const lines: string[] = []
  const io = {
    env: {
      PATH: process.env.PATH,
      FACTORY_URL: 'http://127.0.0.1:1',
      FACTORY_TOKEN: 'test',
      FACTORY_LOCAL_SLOT_DIR: dir,
      FACTORY_SLOT_MEMORY_MIB: String(ceilingMib),
      FACTORY_SLOT_KILL_GRACE_MS: '1000',
    },
    out: () => undefined,
    err: (line: string) => void lines.push(line),
    stdin: async () => '',
    readFile: async () => '',
  }
  try {
    const code = await slotVerb(['run', '--quick', '--name', 'grower', '--', 'sh', '-c', script], io)
    return { code, said: lines.join('') }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test.skipIf(!darwin)('a process reads its own footprint', () => {
  const read = footprintReader()
  expect(read?.(process.pid)).toBeGreaterThan(1024 * 1024)
  expect(read?.(2 ** 30)).toBeNull()
})

test.skipIf(!darwin)('a command whose child holds more than the ceiling is stopped and told why', async () => {
  const hold = 'my $x = "a" x (400 * 1024 * 1024); sleep 100'
  const { code, said } = await quick(200, `perl -e '${hold}'; true`)
  expect(code).toBe(137)
  expect(said).toContain('"grower" holds')
  expect(said).toContain('ceiling of 200 MiB')
  expect(said).toContain('slot memory ceiling, not the run limit')
})

test.skipIf(!darwin)('a command under the ceiling keeps its own exit code', async () => {
  const { code, said } = await quick(16_384, 'exit 3')
  expect(code).toBe(3)
  expect(said).not.toContain('ceiling')
})
