import type { BoxEnd } from '@software-factory/contract'
import { type BoxClient, type BoxOutput, BoxPipeCut, BoxRefused } from './client.ts'

/**
 * A run held over a connection that may be cut: the client beats, a silent or ended pipe is replaced by a new one that
 * attaches at the output already read, and a box that answers nothing for long enough is given up.
 */

export interface CutTimes {
  beatMs: number
  /** silent this long: connect again and attach */
  silentMs: number
  /** nothing answered this long: the run is lost */
  lostMs: number
  /** how long a cancelled run may take to say its end */
  cancelMs: number
}

export const CUT_TIMES: CutTimes = { beatMs: 2_000, silentMs: 10_000, lostMs: 30_000, cancelMs: 20_000 }

export interface HeldRun {
  /** rejects with `BoxPipeCut` for a lost run, and with `BoxRefused` for one the box never took */
  end: Promise<BoxEnd>
  cancel(): void
  /** closes the pipe in use; whatever an earlier one still brings is dropped */
  close(): void
}

export function heldRun(input: {
  /** the pipe already open */
  client: BoxClient
  /** a new pipe to the same box, on a connection of its own */
  connect: () => BoxClient
  run: Parameters<BoxClient['run']>[0]
  onOutput: (output: BoxOutput) => void
  times?: Partial<CutTimes>
}): HeldRun {
  const times = { ...CUT_TIMES, ...input.times }
  const { id } = input.run
  let client = input.client
  let heard = Date.now()
  let connected = heard
  let beaten = heard
  let offset = 0
  let again = false
  let broken = false
  let cancelled = false
  let over = false
  let tick: ReturnType<typeof setInterval> | undefined
  let cancelling: ReturnType<typeof setTimeout> | undefined
  const { promise: end, resolve, reject } = Promise.withResolvers<BoxEnd>()

  const settle = (): boolean => {
    if (over) return false
    over = true
    clearInterval(tick)
    clearTimeout(cancelling)
    return true
  }
  const fail = (error: unknown): void => {
    if (settle()) reject(error)
  }

  const follow = (mine: BoxClient, call: 'run' | 'attach'): void => {
    const onPiece = (piece: BoxOutput): void => {
      if (mine !== client || over) return
      heard = Date.now()
      const read = offset - piece.offset
      if (read >= piece.bytes.length) return
      input.onOutput(read > 0 ? { ...piece, offset, bytes: piece.bytes.subarray(read) } : piece)
      offset = piece.offset + piece.bytes.length
    }
    const asked = call === 'run' ? mine.run(input.run, onPiece) : mine.attach({ id, offset }, onPiece)
    asked.then(
      (done) => {
        if (mine === client && settle()) resolve(done)
      },
      (error: unknown) => {
        if (mine !== client || over) return
        if (error instanceof BoxPipeCut) {
          broken = true
          return
        }
        if (!(error instanceof BoxRefused) || !again) return fail(error)
        // the pipe was cut before the box heard of the run: it is asked for again, which starts it once
        if (call === 'attach' && error.code === 'unknown_run' && offset === 0 && !cancelled) return follow(mine, 'run')
        fail(new BoxPipeCut(`the box no longer holds the run: ${error.message}`))
      },
    )
  }

  const step = (): void => {
    const now = Date.now()
    if (now - heard >= times.lostMs) {
      fail(new BoxPipeCut(`the box answered nothing for ${times.lostMs / 1000} s`))
      client.close()
      return
    }
    if (broken || now - Math.max(heard, connected) >= times.silentMs) {
      client.close()
      client = input.connect()
      connected = now
      beaten = 0
      again = true
      broken = false
      follow(client, 'attach')
      if (cancelled) client.cancel(id).catch(() => undefined)
    }
    if (now - beaten >= times.beatMs) {
      beaten = now
      const mine = client
      mine.beat(id).then(
        () => {
          if (mine === client) heard = Date.now()
        },
        () => undefined,
      )
    }
  }

  tick = setInterval(step, times.beatMs / 2)
  follow(client, 'run')

  return {
    end,
    cancel: () => {
      if (over || cancelled) return
      cancelled = true
      client.cancel(id).catch(() => undefined)
      cancelling = setTimeout(() => {
        fail(new BoxPipeCut('the cancelled run did not say its end'))
        client.close()
      }, times.cancelMs)
    },
    close: () => {
      fail(new BoxPipeCut('the client closed the pipe'))
      client.close()
    },
  }
}
