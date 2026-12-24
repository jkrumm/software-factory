import { afterEach, describe, expect, test } from 'bun:test'
import { connect, type Socket } from 'node:net'
import { boxClient, type BoxClient, BoxPipeCut } from '../../src/box/client.ts'
import { CUT_TIMES, heldRun } from '../../src/box/held.ts'
import { collector, sh, type TestBox, testBox, until } from './support.ts'

/** The figures of `CUT_TIMES` a tenth of a second per second. */
const TIMES = { beatMs: 200, silentMs: 1_000, lostMs: 3_000, cancelMs: 2_000 }
const seconds = (n: number): number => n * 100

const boxes: TestBox[] = []
const sockets: Socket[] = []
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy()
  for (const made of boxes.splice(0)) await made.end()
})

/**
 * Pipes to a box's agent over a network that can be stalled: while it is, neither side hears the other, and what was
 * sent arrives afterwards.
 */
function network(path: string) {
  let stalled: Promise<void> = Promise.resolve()
  const clients: BoxClient[] = []
  const open = (): BoxClient => {
    const socket = connect(path)
    sockets.push(socket)
    const chunks = async function* (): AsyncGenerator<Uint8Array> {
      for await (const chunk of socket) {
        await stalled
        yield chunk as Uint8Array
      }
    }
    const client = boxClient({
      chunks: chunks(),
      write: (bytes) => void stalled.then(() => socket.destroyed || socket.write(bytes)),
      close: () => void socket.destroy(),
    })
    clients.push(client)
    return client
  }
  return {
    open,
    pipes: (): number => clients.length,
    stall: (ms: number): void => {
      stalled = Bun.sleep(ms)
    },
  }
}

/** A run that says one line every 100 ms, stalled for `ms` after its first. */
async function stalledRun(ms: number, lines = 20) {
  const box = await testBox({ 'a.txt': 'a' })
  boxes.push(box)
  const net = network(box.options.socket)
  const out = collector()
  const held = heldRun({
    client: net.open(),
    connect: net.open,
    run: {
      id: 'one',
      command: sh(`i=0; while [ $i -lt ${lines} ]; do i=$((i + 1)); echo $i; sleep 0.1; done`),
      env: {},
      limitMs: 60_000,
    },
    onOutput: out.onOutput,
    times: TIMES,
  })
  held.end.catch(() => {})
  await until(() => out.text() !== '')
  net.stall(ms)
  return { held, out, net }
}

const all = (lines: number): string => Array.from({ length: lines }, (_, i) => `${i + 1}\n`).join('')

describe('a run held over a connection', () => {
  test('beats every 2 s, connects again after 10 s and gives up after 30 s', () => {
    expect(CUT_TIMES).toMatchObject({ beatMs: 2_000, silentMs: 10_000, lostMs: 30_000 })
  })

  test('5 s of silence changes nothing', async () => {
    const { held, out, net } = await stalledRun(seconds(5))
    expect(await held.end).toMatchObject({ end: 'passed' })
    expect(out.text()).toBe(all(20))
    expect(net.pipes()).toBe(1)
  }, 20_000)

  test('after 15 s it attaches again and the output is whole', async () => {
    const { held, out, net } = await stalledRun(seconds(15))
    expect(await held.end).toMatchObject({ end: 'passed' })
    expect(out.text()).toBe(all(20))
    expect(net.pipes()).toBeGreaterThan(1)
  }, 20_000)

  test('31 s of silence is a lost run, and what it says later is dropped', async () => {
    const { held, out } = await stalledRun(seconds(31))
    await expect(held.end).rejects.toThrow(BoxPipeCut)
    const read = out.text()
    await Bun.sleep(seconds(5))
    expect(out.text()).toBe(read)
  }, 20_000)

  test('a pipe that ends is replaced at once', async () => {
    const box = await testBox({ 'a.txt': 'a' })
    boxes.push(box)
    const net = network(box.options.socket)
    const out = collector()
    const first = net.open()
    const held = heldRun({
      client: first,
      connect: net.open,
      run: { id: 'one', command: sh('echo 1; sleep 1; echo 2'), env: {}, limitMs: 60_000 },
      onOutput: out.onOutput,
      times: TIMES,
    })
    await until(() => out.text() !== '')
    first.close()
    expect(await held.end).toMatchObject({ end: 'passed' })
    expect(out.text()).toBe(all(2))
  }, 20_000)
})

describe('a run nobody asks about', () => {
  test('is ended by the agent, and one that is beaten for is not', async () => {
    const box = await testBox({ 'a.txt': 'a' }, { orphanMs: 600 })
    boxes.push(box)
    const { client, cut } = await box.connect()
    client.run({ id: 'left', command: sh('sleep 30'), env: {}, limitMs: 60_000 }, () => {}).catch(() => {})
    for (let i = 0; i < 5; i++) {
      await Bun.sleep(200)
      await client.beat('left')
    }
    const other = await box.connect()
    expect((await other.client.status()).run?.id).toBe('left')
    cut()
    await Bun.sleep(1_500)
    expect((await other.client.status()).run).toBeNull()
    expect(await other.client.attach({ id: 'left', offset: 0 }, () => {})).toMatchObject({
      end: 'lost',
      message: 'no client asked about the run any more',
    })
  }, 20_000)
})
