import { loadavg } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import {
  SessionStory,
  THREAD_PAGE_MAX,
  THREAD_PROBES,
  THREAD_PROBES_ALL,
  type ProbeNext,
  type ThreadProbe,
  ThreadProbeEndedView,
  ThreadProbeView,
  ThreadView,
} from '@software-factory/contract'
import type * as z from 'zod'
import { type Credential, credentialOf } from './credentials.ts'
import { endpointFetch, endpointOf } from './endpoint.ts'
import { EXIT, usage } from './exit.ts'
import { call } from './mark-doctor.ts'
import { type Io } from './operation.ts'
import { render } from './output.ts'

/**
 * Real questions to the agent of a chat (plan talk, tk-chat-trial): each case is a message of fixed words in a probe chat,
 * timed off the stored record. It starts Claude Code sessions, so it runs by hand only.
 */
export interface ThreadDoctorContext {
  product: string
  /** the API's origin */
  api: string
  credential: () => Promise<Credential>
  fetch: (url: string, init: RequestInit) => Promise<Response>
  now: () => number
  sleep: (ms: number) => Promise<unknown>
  load: () => number
  /** ends the program of a terminal, by its name */
  kill: (name: string) => Promise<void>
  /** whether a terminal of that name still runs its program */
  alive: (name: string) => Promise<boolean>
  /** one line of progress */
  tell: (line: string) => void
  /** makes this run's messages its own */
  run: string
}

/** One message of a case, as the record says it went. */
export interface ProbeRow {
  case: number
  name: string
  thread: number
  /** the message's number */
  n: number
  warm: boolean
  load: number
  /** seconds from stored; null: it never happened */
  taken: number | null
  firstWord: number | null
  answered: number | null
  answers: number
  /** the numbers of the texts that name this message and are no answer */
  words: number
  /** about how many tokens the take that first handed it out printed; null: not known */
  tokens: number | null
  inOrder: boolean
  /** why its line was not typed, where the chat says so */
  held: string | null
}

const POLL_MS = 1000
/** Longer than the runner needs to end a hung agent (20 min) and have its successor answer. */
const ANSWER_MS = 30 * 60_000
/** An agent is ended after an hour of quiet. */
const QUIET_MS = 80 * 60_000
/** A second answer would come at the end of a turn that follows at once. */
const SETTLE_MS = 10_000
/** The news of an ended order is due within two minutes; a run that waits longer says so. */
const TOLD_MS = 5 * 60_000

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const agentOf = (thread: number): string => `thread-${thread}`
const seconds = (from: string, to: string | null | undefined): number | null =>
  to ? Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 100) / 10) : null
const earliest = (times: readonly string[]): string | null => times.toSorted()[0] ?? null

/** What the message before did not come to, where the next one was not sent. */
const MISSED: Readonly<Record<ProbeNext, string>> = {
  answered: 'answered',
  taken: 'taken',
  'at once': 'sent',
  killed: 'answered',
  quiet: 'answered, or its agent not ended by quiet',
}

type Asked = { spec: ThreadProbe; warm: boolean; n: number; load: number; firstWord: string | null }

function probes(context: ThreadDoctorContext) {
  /** Reads and repeatable writes only: a server that restarts is asked again until the deadline. */
  async function ask<T extends z.ZodType>(schema: T, path: string, body?: unknown): Promise<z.infer<T>> {
    const until = context.now() + 3 * 60_000
    for (;;) {
      try {
        const token = await context.credential()
        return await call(context, schema, `${context.api}${path}`, { token, ...(body === undefined ? {} : { body }) })
      } catch (error) {
        // an answer of the server's is final; only a connection it did not take is tried again
        if (/ answered (?!50[234])/.test(message(error)) || context.now() >= until) throw error
        await context.sleep(POLL_MS)
      }
    }
  }

  const read = (thread: number) => ask(ThreadView, `/v1/threads/${thread}?limit=${THREAD_PAGE_MAX}`)

  /** Waits until the chat's read satisfies `done`; false: the time is over. */
  async function until(thread: number, ms: number, done: (chat: ThreadView) => boolean): Promise<boolean> {
    const end = context.now() + ms
    while (!done(await read(thread))) {
      if (context.now() >= end) return false
      await context.sleep(POLL_MS)
    }
    return true
  }

  const has = (n: number, field: 'takenAt' | 'answeredAt') => (chat: ThreadView) =>
    chat.messages.some((one) => one.n === n && one[field] !== null)

  /** What must have happened to message `n` before the next one; false: it did not. */
  async function ready(next: ProbeNext, thread: number, n: number): Promise<boolean> {
    if (next === 'at once') return true
    if (!(await until(thread, ANSWER_MS, has(n, next === 'taken' ? 'takenAt' : 'answeredAt')))) return false
    if (next === 'killed') await context.kill(agentOf(thread))
    if (next !== 'quiet') return true
    const end = context.now() + QUIET_MS
    while (await context.alive(agentOf(thread))) {
      if (context.now() >= end) return false
      await context.sleep(30_000)
    }
    return true
  }

  /** The first words the agent stored or said once it had taken the message. */
  async function firstWordOf(thread: number, n: number): Promise<string | null> {
    const chat = await read(thread)
    const taken = chat.messages.find((one) => one.n === n)?.takenAt
    if (!taken) return null
    const stored = chat.messages.filter((one) => one.author === 'thread').map((one) => one.storedAt)
    const story = await ask(SessionStory, `/v1/sessions/${agentOf(thread)}/story`).catch((error: unknown) => {
      context.tell(`its story could not be read: ${message(error)}`)
      return null
    })
    const spoken = (story?.entries ?? []).filter((one) => one.kind === 'sentence' && !one.parent).map((one) => one.from)
    return earliest([...stored, ...spoken].filter((at) => Date.parse(at) >= Date.parse(taken)))
  }

  /** Waits for what the factory says once everything the chat filed has ended, and the agent's answer to it. */
  async function told(spec: ThreadProbe, thread: number): Promise<void> {
    const news = (chat: ThreadView) =>
      chat.messages.find(
        (one) => one.author === 'factory' && /^order:\d+:over:/.test(one.id) && one.answeredAt !== null,
      )
    if (!(await until(thread, TOLD_MS, (chat) => news(chat) !== undefined)))
      return miss(`case ${spec.case}: the chat was not told and answered within ${TOLD_MS / 60_000} minutes`)
    const chat = await read(thread)
    const asked = news(chat)
    const answer = chat.messages.find((one) => one.to === asked?.n && one.kind === 'answer')
    context.tell(
      `case ${spec.case}: told at ${asked?.storedAt}, answered at ${answer?.storedAt}: ${answer?.text ?? 'no words'}`,
    )
  }

  /** Whether the first message ended as the case says: in a question with answers, or in the act with no question. */
  async function endedAs(spec: ThreadProbe, thread: number, n: number): Promise<void> {
    const chat = await read(thread)
    const asked = chat.messages.some(
      (one) => one.to === n && one.kind === 'question' && (one.options?.length ?? 0) >= 2,
    )
    const did = [...chat.own, ...chat.messages.flatMap((one) => one.acts)].map((act) => act.act)
    if (spec.ends === 'question') {
      if (!asked) miss(`case ${spec.case}: it did not end in a question with answers`)
      if (did.includes('issue.new') || did.includes('plan.landed'))
        miss(`case ${spec.case}: it filed or landed before he answered`)
      return
    }
    const acted = did.includes('issue.new')
    if (asked || !acted)
      miss(`case ${spec.case}: it did not take the step, ${asked ? 'it asked' : 'nothing was filed'}`)
  }

  /** Sends the messages of one case and waits for their answers. A new chat is made where none is given. */
  async function runCase(spec: ThreadProbe, warmIn: number | null): Promise<{ thread: number; asked: Asked[] }> {
    const asked: Asked[] = []
    let thread = warmIn
    const steps: (ProbeNext | null)[] = [null, ...(spec.next ?? [])]
    for (const [step, next] of steps.entries()) {
      const before = asked.at(-1)
      if (next && before && thread !== null && !(await ready(next, thread, before.n))) {
        miss(`case ${spec.case}: message ${step + 1} was not sent, the one before it was not ${MISSED[next]}`)
        break
      }
      const load = context.load()
      const sent = await ask(ThreadProbeView, '/v1/threads/probe', {
        id: `${context.run}-${spec.case}-${step}`,
        product: context.product,
        case: spec.case,
        step,
        ...(thread === null ? {} : { thread }),
      })
      thread = sent.thread
      opened.add(thread)
      context.tell(`case ${spec.case} (${spec.name}): message ${sent.n} in chat ${thread}`)
      asked.push({ spec, warm: warmIn !== null, n: sent.n, load, firstWord: null })
    }
    if (thread === null) throw new Error(`case ${spec.case} has no message`)
    if (spec.killedAfterFiling) {
      const filed = (chat: ThreadView) =>
        [...chat.own, ...chat.messages.flatMap((one) => one.acts)].some((act) => act.act === 'issue.new')
      if (await until(thread, ANSWER_MS, filed)) await context.kill(agentOf(thread))
      else miss(`case ${spec.case}: it filed no Issue, so its agent was not ended`)
    }
    for (const one of asked) {
      await until(thread, ANSWER_MS, has(one.n, 'answeredAt'))
      one.firstWord = await firstWordOf(thread, one.n)
    }
    if (spec.told) await told(spec, thread)
    const first = asked[0]
    if (spec.ends && first) await endedAs(spec, thread, first.n)
    return { thread, asked }
  }

  /** what a case is made of and did not happen: the rows hold only what was sent */
  const missed: string[] = []
  const miss = (line: string): void => {
    missed.push(line)
    context.tell(line)
  }

  /** the chats this run made and has not ended */
  const opened = new Set<number>()

  async function end(thread: number): Promise<z.infer<typeof ThreadProbeEndedView>> {
    const ended = await ask(ThreadProbeEndedView, `/v1/threads/${thread}/probe-end`, {})
    opened.delete(thread)
    return ended
  }

  /** The rows of a chat's messages, read once it has settled, so a late second answer counts. */
  async function rowsOf(thread: number, asked: readonly Asked[], keep: boolean): Promise<ProbeRow[]> {
    await context.sleep(SETTLE_MS)
    const chat = await read(thread)
    const ended = keep ? null : await end(thread)
    const answersTo = (n: number) =>
      chat.messages.filter((one) => one.to === n && (one.kind === 'answer' || one.kind === 'question'))
    let last = 0
    return asked.map((one) => {
      const stored = chat.messages.find((m) => m.n === one.n)
      const answers = answersTo(one.n)
      const at = answers[0]?.n ?? null
      const inOrder = at !== null && at > last
      last = Math.max(last, at ?? 0)
      const since = stored?.storedAt ?? ''
      return {
        case: one.spec.case,
        name: one.spec.name,
        thread,
        n: one.n,
        warm: one.warm,
        load: Math.round(one.load),
        taken: seconds(since, stored?.takenAt),
        firstWord: seconds(since, one.firstWord),
        answered: seconds(since, stored?.answeredAt),
        answers: answers.length,
        words: chat.messages.filter((m) => m.to === one.n && m.kind === 'news').length,
        tokens: ended?.takes.find((take) => take.messages.includes(one.n))?.tokens ?? null,
        inOrder,
        held: stored?.heldWhy ?? null,
      }
    })
  }

  /** Runs the cases: the warm ones in the chat of case 2, every other in a chat of its own. */
  return async (specs: readonly ThreadProbe[], keep: boolean): Promise<{ rows: ProbeRow[]; missed: string[] }> => {
    const rows: ProbeRow[] = []
    let warm: { thread: number; asked: Asked[] } | null = null
    try {
      for (const spec of specs) {
        const done = await runCase(spec, spec.warm ? (warm?.thread ?? null) : null)
        if (spec.warm && warm) warm.asked.push(...done.asked)
        else if (spec.case === WARM_FROM) warm = done
        else rows.push(...(await rowsOf(done.thread, done.asked, keep)))
      }
      if (warm) rows.push(...(await rowsOf(warm.thread, warm.asked, keep)))
      return { rows, missed }
    } finally {
      // a run that broke off leaves no agent behind; what broke it is what is told
      for (const thread of keep ? [] : [...opened]) {
        await end(thread).catch((error: unknown) => context.tell(`chat ${thread} was not ended: ${message(error)}`))
      }
    }
  }
}

/** The case whose chat the warm ones are asked in. */
const WARM_FROM = 2

/** The cases to run for a request: a warm one alone needs the chat it is asked in. */
function casesFor(number: number | null): ThreadProbe[] {
  if (number === null) return THREAD_PROBES.slice(0, THREAD_PROBES_ALL)
  return THREAD_PROBES.filter((probe) => probe.case === number || (probe.case === WARM_FROM && warmCase(number)))
}
const warmCase = (number: number): boolean => THREAD_PROBES.some((probe) => probe.case === number && probe.warm)

function medianOf(values: readonly number[]): number | null {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const upper = sorted[middle]
  if (upper === undefined) return null
  return sorted.length % 2 === 1 ? upper : Math.round((((sorted[middle - 1] ?? upper) + upper) / 2) * 10) / 10
}

const cell = (value: number | null): string => (value === null ? '-' : String(value))

const plain = (rows: readonly ProbeRow[], missed: readonly string[], median: number | null): string =>
  [
    '| case | chat | message | load | taken s | first word s | answered s | answers | words | take tokens | in order |',
    '|-|-|-|-|-|-|-|-|-|-|-|',
    ...rows.map(
      (r) =>
        `| ${r.case} ${r.name} | ${r.thread} | ${r.n} | ${r.load} | ${cell(r.taken)} | ${cell(r.firstWord)} | ${cell(r.answered)} | ${r.answers} | ${r.words} | ${cell(r.tokens)} | ${r.inOrder ? 'yes' : 'NO'}${r.held ? ` (${r.held})` : ''} |`,
    ),
    ...missed.map((line) => `MISSED ${line}`),
    `median of the warm cases, stored to answered: ${median === null ? 'none' : `${median} s`}`,
  ].join('\n')

const USAGE = 'usage: thread doctor <product> [--case <n> | --all] [--keep] [--format json|plain]'

export function parseThreadDoctor(argv: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      case: { type: 'string' },
      all: { type: 'boolean' },
      keep: { type: 'boolean' },
      format: { type: 'string' },
    },
    allowPositionals: true,
    strict: true,
  })
  const [product, ...more] = positionals
  if (!product || more.length > 0) throw new Error('name one product')
  const number = values.case === undefined ? null : Number(values.case)
  if ((number === null) === !values.all) throw new Error('give one of --case and --all')
  if (number !== null && !THREAD_PROBES.some((probe) => probe.case === number))
    throw new Error(`--case is 1 to ${THREAD_PROBES.length}`)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw new Error(`--format must be json or plain, got: ${format}`)
  return { product, number, keep: values.keep === true, format } as const
}

async function hc(args: readonly string[]): Promise<{ code: number; out: string }> {
  const child = Bun.spawn(['hc', ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 30_000 })
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code: await child.exited, out: `${out}${err}`.trim() }
}

/** The names of the terminals whose program runs; one that cannot be read is an error, never an empty list. */
async function liveNames(): Promise<string[]> {
  const { code, out } = await hc(['ls', '--json'])
  if (code !== 0) throw new Error(`hc ls: ${out}`)
  const { terminals } = JSON.parse(out) as { terminals: { name?: string }[] }
  return terminals.flatMap((one) => one.name ?? [])
}

/** `factory thread doctor`: exit 0 when every message of the cases was sent and answered exactly once and in order, 1 when not, 2 on a usage error. */
export async function threadDoctorVerb(
  argv: readonly string[],
  io: Io,
  injected: Partial<ThreadDoctorContext> = {},
): Promise<number> {
  let parsed: ReturnType<typeof parseThreadDoctor>
  try {
    parsed = parseThreadDoctor(argv)
  } catch (error) {
    throw usage(`thread doctor: ${message(error)}`, USAGE)
  }
  let credential: Promise<Credential> | undefined
  const run = probes({
    product: parsed.product,
    api: endpointOf(io.env).base.replace(/\/+$/, ''),
    credential: () => (credential ??= credentialOf(io.env)),
    fetch: endpointFetch(endpointOf(io.env)),
    now: () => Date.now(),
    sleep: (ms) => delay(ms),
    load: () => loadavg()[0] ?? 0,
    kill: async (name) => {
      const { code, out } = await hc(['kill', name])
      if (code !== 0) throw new Error(`hc kill ${name}: ${out}`)
    },
    alive: async (name) => (await liveNames()).includes(name),
    tell: (line) => io.err(`${line}\n`),
    run: crypto.randomUUID(),
    ...injected,
  })
  const { rows, missed } = await run(casesFor(parsed.number), parsed.keep)
  // a case of two messages is measured by its second: the one during the turn, the one after the terminal ended
  const measured = rows.filter((row, at) => row.warm && rows[at + 1]?.case !== row.case)
  const median = medianOf(measured.flatMap((row) => row.answered ?? []))
  io.out(render(parsed.format, { rows, missed, medianWarm: median }, plain(rows, missed, median)))
  return missed.length === 0 && rows.every((row) => row.answers === 1 && row.inOrder) ? EXIT.ok : EXIT.general
}
