import { expect, test } from 'bun:test'
import { encodeFrame, type Frame, readFrames } from '../../src/box/frames.ts'

async function* pieces(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size)
}

async function framesOf(chunks: AsyncIterable<Uint8Array>): Promise<Frame[]> {
  const frames: Frame[] = []
  for await (const frame of readFrames(chunks)) frames.push(frame)
  return frames
}

const stream = Buffer.concat([
  encodeFrame({ seq: 1, word: 'häßlich' }, Buffer.from([0, 255, 10])),
  encodeFrame({ seq: 2 }),
  encodeFrame({ seq: 3 }, Buffer.from('last')),
])

test.each([1, 3, 7, 1000])('frames come out whole from chunks of %d bytes', async (size) => {
  const frames = await framesOf(pieces(stream, size))
  expect(frames.map(({ head }) => head)).toEqual([{ seq: 1, word: 'häßlich' }, { seq: 2 }, { seq: 3 }])
  expect(frames.map(({ bytes }) => [...bytes])).toEqual([[0, 255, 10], [], [...Buffer.from('last')]])
})

test('a stream cut inside a frame gives the frames before it', async () => {
  expect(await framesOf(pieces(stream.subarray(0, -2), 5))).toHaveLength(2)
})

test('bytes that are no frames are refused, not waited for', async () => {
  await expect(framesOf(pieces(Buffer.from('Error: no such container\n'), 100))).rejects.toThrow(
    'does not carry frames',
  )
})
