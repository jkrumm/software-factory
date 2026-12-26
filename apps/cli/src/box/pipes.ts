/**
 * The output pipes of a box's command. Once its processes are gone a pipe ends by itself, unless one that could not be
 * ended still holds it. Such a pipe is given up after turns with nothing in them, never after a time: on a loaded host a
 * stall of seconds passes with output still unread in the pipe.
 */

export interface PipeLimits {
  /** one turn of the wait; a stall, however long, is one turn */
  turnMs: number
  /** this many turns in a row with no output: nobody writes any more */
  quietTurns: number
  /** a pipe that is still written to after this many turns is given up too */
  totalTurns: number
}

const LIMITS: PipeLimits = { turnMs: 100, quietTurns: 20, totalTurns: 300 }

/** Reads every pipe into `keep` from now on. */
export function readPipes<Name extends string>(
  pipes: readonly (readonly [Name, ReadableStream<Uint8Array>])[],
  keep: (name: Name, chunk: Uint8Array) => void,
  limits: PipeLimits = LIMITS,
) {
  let chunks = 0
  const readers = pipes.map(([name, pipe]) => ({ name, reader: pipe.getReader() }))
  const read = Promise.all(
    readers.map(async ({ name, reader }) => {
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        chunks++
        keep(name, next.value)
      }
    }),
  ).then(() => true)
  return {
    /** For after the command's processes are gone: the rest of the output. `cut`: some was still coming. */
    rest: async (): Promise<{ cut: boolean }> => {
      let quiet = 0
      for (let turn = 0; turn < limits.totalTurns && quiet < limits.quietTurns; turn++) {
        const before = chunks
        if (await Promise.race([read, Bun.sleep(limits.turnMs).then(() => false)])) return { cut: false }
        quiet = chunks === before ? quiet + 1 : 0
      }
      await Promise.all(readers.map(({ reader }) => reader.cancel()))
      return { cut: quiet < limits.quietTurns }
    },
  }
}
