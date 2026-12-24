import { BoxAnswer, type BoxCall, type BoxEnd, type BoxRefusal, type BoxStatus } from '@software-factory/contract'
import { type BytePipe, encodeFrame, readFrames } from './frames.ts'

/** The pipe ended with the call unanswered. The run it asked for goes on: a new client attaches at the last offset it read. */
export class BoxPipeCut extends Error {
  override name = 'BoxPipeCut'
}

/** The agent answered no; `code` says what the box is in the way of. */
export class BoxRefused extends Error {
  override name = 'BoxRefused'
  constructor(
    readonly code: BoxRefusal,
    message: string,
  ) {
    super(message)
  }
}

/** A piece of a run's output; the next one starts at `offset + bytes.length`. */
export interface BoxOutput {
  offset: number
  stream: 'stdout' | 'stderr'
  bytes: Uint8Array
}
type OnOutput = (output: BoxOutput) => void

type Args<Name extends BoxCall['call']> = Omit<Extract<BoxCall, { call: Name }>, 'call' | 'seq'>

export interface BoxClient {
  status(): Promise<BoxStatus>
  /** The worktree becomes `tree`; the contents are read from the caller's own files. */
  apply(change: Omit<Args<'apply'>, 'files'> & { files: BoxContent[] }): Promise<void>
  run(run: Args<'run'>, onOutput: OnOutput): Promise<BoxEnd>
  attach(run: Args<'attach'>, onOutput: OnOutput): Promise<BoxEnd>
  cancel(id: string): Promise<BoxEnd>
  beat(id: string): Promise<void>
  close(): void
}

/** One file as it shall be in the box; a link's content is its target. */
export interface BoxContent {
  path: string
  mode: Args<'apply'>['files'][number]['mode']
  content: Uint8Array
}

interface Waiting {
  onOutput: OnOutput | null
  resolve(answer: BoxAnswer): void
  reject(error: Error): void
}

/** The client of one pipe to a box's agent; calls may overlap on it. */
export function boxClient(pipe: BytePipe): BoxClient {
  const waiting = new Map<number, Waiting>()
  let seq = 0
  let over: Error | null = null

  const end = (error: Error): void => {
    if (over !== null) return
    over = error
    pipe.close()
    for (const call of waiting.values()) call.reject(error)
    waiting.clear()
  }

  const listen = async (): Promise<void> => {
    for await (const { head, bytes } of readFrames(pipe.chunks)) {
      const answer = BoxAnswer.parse(head)
      const call = waiting.get(answer.seq)
      if (call === undefined) continue
      if (answer.answer === 'output') {
        call.onOutput?.({ offset: answer.offset, stream: answer.stream, bytes })
        continue
      }
      waiting.delete(answer.seq)
      if (answer.answer === 'refused') call.reject(new BoxRefused(answer.code, answer.message))
      else call.resolve(answer)
    }
  }
  listen().then(
    () => end(new BoxPipeCut('the pipe to the box ended')),
    (error: unknown) => end(new BoxPipeCut(`the pipe to the box broke: ${String(error)}`, { cause: error })),
  )

  /** Sends the call and resolves with the answer that ends it, which is of the kind the call has. */
  const ask = async <Kind extends BoxAnswer['answer']>(
    kind: Kind,
    call: (seq: number) => BoxCall,
    { bytes, onOutput = null }: { bytes?: Uint8Array; onOutput?: OnOutput | null } = {},
  ): Promise<Extract<BoxAnswer, { answer: Kind }>> => {
    if (over !== null) throw over
    const mine = ++seq
    const frame = encodeFrame(call(mine), bytes)
    const answered = new Promise<BoxAnswer>((resolve, reject) => waiting.set(mine, { onOutput, resolve, reject }))
    // the pipe may be cut while the write still waits: the await below throws it, not the process
    answered.catch(() => {})
    try {
      await pipe.write(frame)
    } catch (error) {
      end(new BoxPipeCut('the pipe to the box takes nothing', { cause: error }))
    }
    const answer = await answered
    if (answer.answer !== kind) throw new Error(`the box answered ${answer.answer} where ${kind} was due`)
    return answer as Extract<BoxAnswer, { answer: Kind }>
  }

  return {
    status: async () => (await ask('status', (n) => ({ call: 'status', seq: n }))).status,
    apply: async ({ files, ...change }) => {
      const sizes = files.map(({ path, mode, content }) => ({ path, mode, size: content.length }))
      const bytes = Buffer.concat(files.map(({ content }) => content))
      await ask('applied', (n) => ({ call: 'apply', seq: n, ...change, files: sizes }), { bytes })
    },
    run: async (run, onOutput) => (await ask('ended', (n) => ({ call: 'run', seq: n, ...run }), { onOutput })).end,
    attach: async (run, onOutput) =>
      (await ask('ended', (n) => ({ call: 'attach', seq: n, ...run }), { onOutput })).end,
    cancel: async (id) => (await ask('ended', (n) => ({ call: 'cancel', seq: n, id }))).end,
    beat: async (id) => {
      await ask('beat', (n) => ({ call: 'beat', seq: n, id }))
    },
    close: () => end(new BoxPipeCut('the client closed the pipe')),
  }
}
