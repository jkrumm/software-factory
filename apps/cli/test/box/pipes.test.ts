import { describe, expect, test } from 'bun:test'
import { readPipes } from '../../src/box/pipes.ts'

const pipe = () => {
  let to!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({ start: (controller) => void (to = controller) })
  return { stream, say: (text: string) => to.enqueue(Buffer.from(text)), end: () => to.close() }
}
const read = (stream: ReadableStream<Uint8Array>, limits?: Parameters<typeof readPipes>[2]) => {
  let text = ''
  const pipes = readPipes([['stdout', stream]], (_, chunk) => void (text += Buffer.from(chunk).toString()), limits)
  return { rest: pipes.rest, text: () => text }
}

describe('the rest of a command output', () => {
  test('is all there after the host stalled for longer than a quiet pipe is waited for', async () => {
    const out = pipe()
    const it = read(out.stream)
    out.say('first ')
    setTimeout(() => {
      Bun.sleepSync(2_500)
      setTimeout(() => {
        out.say('last')
        out.end()
      }, 1)
    }, 20)
    expect(await it.rest()).toEqual({ cut: false })
    expect(it.text()).toBe('first last')
  })

  test('a pipe held open by nobody who writes is given up, and nothing is missing', async () => {
    const out = pipe()
    const it = read(out.stream, { turnMs: 5, quietTurns: 4, totalTurns: 100 })
    out.say('all')
    expect(await it.rest()).toEqual({ cut: false })
    expect(it.text()).toBe('all')
  })

  test('a pipe that is written to without end is given up, and the output is cut', async () => {
    const out = pipe()
    const it = read(out.stream, { turnMs: 20, quietTurns: 10, totalTurns: 15 })
    const writing = setInterval(() => out.say('.'), 5)
    expect(await it.rest()).toEqual({ cut: true })
    clearInterval(writing)
  })
})
