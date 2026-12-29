// The reads due together go out as one request (`GET /v1/batch`, `api/batch.ts`).

import { BATCH_MAX } from '@software-factory/contract'

export interface Read {
  path: string
  headers: Record<string, string>
  signal?: AbortSignal | undefined
  answered: (response: Response) => void
  failed: (error: unknown) => void
}

type Send = (path: string, init: RequestInit) => Promise<Response>

let collected: Read[] | null = null
let send: Send | null = null

/** Takes a read into the batch being collected; false: none is, so it is sent alone. */
export function collect(read: Omit<Read, 'answered' | 'failed'>, via: Send): Promise<Response> | null {
  const batch = collected
  if (!batch) return null
  send = via
  return new Promise((answered, failed) => batch.push({ ...read, answered, failed }))
}

/** Aborts once no read of the batch is wanted: one that is cancelled says nothing of the others. */
function abortedByAll(reads: readonly Read[]): AbortSignal | null {
  const controller = new AbortController()
  let wanted = reads.length
  for (const { signal } of reads) {
    if (!signal) return null
    const left = () => {
      wanted -= 1
      if (wanted === 0) controller.abort()
    }
    if (signal.aborted) left()
    else signal.addEventListener('abort', left, { once: true })
  }
  return controller.signal
}

/** One request for the reads of one batch; a lone read goes as itself. */
async function sendTogether(reads: Read[], via: Send): Promise<void> {
  const init = (of: readonly Read[]): RequestInit => ({
    cache: 'no-store',
    headers: Object.assign({ accept: 'application/json' }, ...of.map((read) => read.headers)) as Record<string, string>,
    signal: abortedByAll(of),
  })
  const [first] = reads
  if (!first) return
  if (reads.length === 1) {
    await via(first.path, init(reads)).then(first.answered, first.failed)
    return
  }
  const search = new URLSearchParams(reads.map((read) => ['read', read.path]))
  try {
    const response = await via(`/v1/batch?${search}`, init(reads))
    // a refusal of the whole batch (a restart, an older server) answers each read with it
    if (!response.ok) {
      for (const read of reads) read.answered(response.clone())
      return
    }
    const { answers } = (await response.json()) as { answers: { status: number; body: unknown }[] }
    reads.forEach((read, at) => {
      const answer = answers[at]
      if (!answer) return read.failed(new Error(`no answer to ${read.path} in its batch`))
      read.answered(new Response(JSON.stringify(answer.body), { status: answer.status }))
    })
  } catch (error) {
    for (const read of reads) read.failed(error)
  }
}

/** Every read `run` starts before it returns goes out in one request. */
export function batched(run: () => void): void {
  const outer = collected
  if (outer) return run()
  const reads: Read[] = []
  collected = reads
  try {
    run()
  } finally {
    collected = null
  }
  const via = send
  if (!via) return
  for (let at = 0; at < reads.length; at += BATCH_MAX) void sendTogether(reads.slice(at, at + BATCH_MAX), via)
}
