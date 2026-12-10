import { expect, test } from 'bun:test'
import { join } from 'node:path'

const BIN = join(import.meta.dir, '..', 'bin', 'factory.ts')

test("a command run in a slot does not inherit a git hook's repository", async () => {
  const proc = Bun.spawn(['bun', BIN, 'slot', 'run', '--', 'env'], {
    // inside a slot already: nothing is asked of a server
    env: {
      ...process.env,
      FACTORY_SLOT_ACTIVE: '1',
      GIT_DIR: '/tmp/x/.git',
      GIT_WORK_TREE: '/tmp/x',
      GIT_INDEX_FILE: '/tmp/x/index',
    },
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const names = (await new Response(proc.stdout).text()).split('\n').map((line) => line.split('=')[0])
  expect(names).toContain('FACTORY_SLOT_ACTIVE')
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) expect(names).not.toContain(name)
  expect(await proc.exited).toBe(0)
})
