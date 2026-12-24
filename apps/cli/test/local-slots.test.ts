import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localSlots } from '../src/local-slots.ts'
import { slotVerb } from '../src/slot.ts'

const withDir = async (run: (dir: string) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'factory-local-slots-'))
  try {
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('an Apple step waiting for its class holds no slot, one without a slot holds no class', () =>
  withDir(async (dir) => {
    const env = { FACTORY_LOCAL_SLOT_DIR: dir, FACTORY_SLOTS: '2' }
    const first = localSlots(env, true)
    const other = localSlots(env)
    expect(first.take()).toBe('taken')
    expect(localSlots(env, true).take()).toBe('held')
    expect(other.take()).toBe('taken')
    first.release()
    const third = localSlots(env)
    expect(third.take()).toBe('taken')
    const apple = localSlots(env, true)
    expect(apple.take()).toBe('held')
    third.release()
    expect(apple.take()).toBe('taken')
  }))

test('two -apple steps started with the server down run one after the other', () =>
  withDir(async (dir) => {
    const lines: string[] = []
    const io = {
      env: {
        PATH: process.env.PATH,
        FACTORY_URL: 'http://127.0.0.1:1',
        FACTORY_TOKEN: 'test',
        FACTORY_LOCAL_SLOT_DIR: dir,
        FACTORY_SLOTS: '2',
        FACTORY_RESTART_WAIT_MS: '0',
        FACTORY_DEPLOY_WAIT_MS: '0',
        FACTORY_SLOT_POLL_MS: '100',
      },
      out: () => undefined,
      err: (line: string) => void lines.push(line),
      stdin: async () => '',
      readFile: async () => '',
    }
    const running = join(dir, 'running')
    // exits 9 when the other step is running at the same time
    const step = (repo: string) =>
      slotVerb(
        [
          'run',
          '--name',
          `${repo}-apple`,
          '--',
          'sh',
          '-c',
          `mkdir '${running}' || exit 9; sleep 1; rmdir '${running}'`,
        ],
        io,
      )
    expect(await Promise.all([step('one'), step('two')])).toEqual([0, 0])
    expect(lines.join('')).toContain('queued for a host-local slot')
  }))
