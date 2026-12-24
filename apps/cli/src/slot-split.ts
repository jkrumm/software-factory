import { constants } from 'node:os'
import { z } from 'zod'

/**
 * A step run in parts (`steps.<name>.split`): the call that was granted one place takes more while they are free, and
 * runs each part as a `factory slot run` of its own, which places, confirms a red and finds a new host for a lost part as
 * any call does. This process only hands out `i/N`, holds the output back to print it part by part and ends the others on
 * the first red.
 */

/** What a part is told: its place (already granted, as the server answered), its number and the call it belongs to. */
const Part = z.object({
  id: z.string(),
  call: z.string(),
  index: z.number().int().min(1),
  total: z.number().int().min(2),
  /** how long the call waited for its places: the first part's row carries it, the others none */
  waitedMs: z.number().int().min(0),
  answer: z.unknown(),
})
export type Part = z.infer<typeof Part>

export const PART_ENV = 'FACTORY_SLOT_PART'

/** The signal that ends a part because another was red: its row then says no exit code, so it counts as no failed run. */
export const SIBLING_RED: NodeJS.Signals = 'SIGUSR2'

/** What a part that acted on `SIBLING_RED` exits with: its own word that another's red ended it. */
export const ENDED_FOR_SIBLING = 199

export const partOf = (value: string | undefined): Part | undefined =>
  value === undefined ? undefined : Part.parse(JSON.parse(value))

/** This CLI again: a compiled executable is its own entry, a source checkout names it to bun. */
const self = (): string[] => (Bun.main.startsWith('/$bunfs') ? [process.execPath] : [process.execPath, Bun.main])

export async function runParts(input: {
  name: string
  places: readonly { id: string; answer: unknown }[]
  /** the words between `slot run` and `--` */
  flags: readonly string[]
  command: readonly string[]
  /** how long the call waited before its first place */
  waitedMs: number
  env: Readonly<Record<string, string | undefined>>
  err: (line: string) => void
  /** given the words that pass a signal of this process on to every part */
  stoppable: (stop: (signal: NodeJS.Signals) => void) => void
}): Promise<number> {
  const { name, places, err } = input
  const [first] = places
  const total = places.length
  err(`factory: "${name}" runs in ${total} parts\n`)
  const parts = places.map((place, at) => {
    const part: Part = {
      id: place.id,
      call: first?.id ?? place.id,
      index: at + 1,
      total,
      waitedMs: at === 0 ? input.waitedMs : 0,
      answer: place.answer,
    }
    const proc = Bun.spawn([...self(), 'slot', 'run', ...input.flags, '--name', name, '--', ...input.command], {
      env: { ...input.env, [PART_ENV]: JSON.stringify(part) },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    })
    return { index: part.index, proc, ended: false, cancelled: false }
  })
  input.stoppable((signal) => {
    for (const part of parts) if (!part.ended) part.proc.kill(signal)
  })
  const codes = await Promise.all(
    parts.map(async (part) => {
      // one list for both streams, so a part reads back in the order it was written
      const chunks: { stream: NodeJS.WriteStream; bytes: Uint8Array }[] = []
      const read = async (from: ReadableStream<Uint8Array>, stream: NodeJS.WriteStream) => {
        for await (const bytes of from) chunks.push({ stream, bytes })
      }
      await Promise.all([read(part.proc.stdout, process.stdout), read(part.proc.stderr, process.stderr)])
      await part.proc.exited
      const { exitCode, signalCode } = part.proc
      const signal = typeof signalCode === 'string' ? constants.signals[signalCode] : signalCode
      // ended for another's red, by its own word or because it did not listen yet: no red of its own
      const ended = part.cancelled && (exitCode === ENDED_FOR_SIBLING || signalCode === SIBLING_RED)
      const code = ended ? 0 : (exitCode ?? 128 + (signal ?? 1))
      part.ended = true
      const ending = ended ? 'ended: another part was red' : `exit ${code}`
      err(`factory: ---- part ${part.index}/${total} of "${name}" (${ending}) ----\n`)
      for (const chunk of chunks) chunk.stream.write(chunk.bytes)
      if (code !== 0) {
        for (const other of parts) {
          // one that already exited keeps its own code, whose output may still be read
          if (other.cancelled || other.proc.exitCode !== null || other.proc.signalCode !== null) continue
          other.cancelled = true
          other.proc.kill(SIBLING_RED)
        }
      }
      return code
    }),
  )
  return Math.max(...codes)
}
