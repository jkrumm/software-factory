/**
 * The frames between a box's agent and its client, over any byte pipe: two lengths (4 bytes each, big-endian), then the
 * head as JSON and the bytes that go with it. The shapes of the heads are the contract's `BoxCall` and `BoxAnswer`.
 */

/** The most of a head and of a frame's bytes: a length above it is a pipe that does not speak frames, or a change git should carry. */
const MAX_PART = 64 * 1024 * 1024
const LENGTHS = 8

export interface Frame {
  head: unknown
  bytes: Uint8Array
}

/** Bytes both ways between a client and an agent: a socket, or the stdio of an ssh or docker exec. */
export interface BytePipe {
  chunks: AsyncIterable<Uint8Array>
  /** resolves once the pipe takes more */
  write(bytes: Uint8Array): void | Promise<void>
  close(): void
}

const NO_BYTES = new Uint8Array(0)

export function encodeFrame(head: unknown, bytes: Uint8Array = NO_BYTES): Uint8Array {
  const json = Buffer.from(JSON.stringify(head))
  if (json.length > MAX_PART || bytes.length > MAX_PART)
    throw new Error(`a frame of ${json.length} and ${bytes.length} bytes is over the ${MAX_PART} each part may have`)
  const lengths = Buffer.alloc(LENGTHS)
  lengths.writeUInt32BE(json.length, 0)
  lengths.writeUInt32BE(bytes.length, 4)
  return Buffer.concat([lengths, json, bytes])
}

/** The frames in a stream of chunks, however it was cut. A stream that ends inside a frame just ends: the pipe was cut. */
export async function* readFrames(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Frame> {
  let held: Uint8Array[] = []
  let size = 0
  let need = LENGTHS
  for await (const chunk of chunks) {
    held.push(chunk)
    size += chunk.length
    // joined only once a whole frame is there: a large one arrives in thousands of chunks
    while (size >= need) {
      const all = Buffer.concat(held)
      held = [all]
      const headLength = all.readUInt32BE(0)
      const bytesLength = all.readUInt32BE(4)
      if (headLength > MAX_PART || bytesLength > MAX_PART) throw new Error('the pipe does not carry frames')
      const end = LENGTHS + headLength + bytesLength
      if (size < end) {
        need = end
        break
      }
      const head: unknown = JSON.parse(all.toString('utf8', LENGTHS, LENGTHS + headLength))
      const rest = all.subarray(end)
      held = [rest]
      size = rest.length
      need = LENGTHS
      yield { head, bytes: all.subarray(LENGTHS + headLength, end) }
    }
  }
}
