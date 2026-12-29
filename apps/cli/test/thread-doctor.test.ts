import { describe, expect, test } from 'bun:test'
import { THREAD_PROBES, type ThreadMessageView } from '@software-factory/contract'
import type { Io } from '../src/operation.ts'
import { type ProbeRow, threadDoctorVerb } from '../src/thread-doctor.ts'

const SEAT = { now: null, next: { tier: 'opus', effort: 'medium', name: 'Opus, medium', default: true }, switch: null }
const T0 = Date.parse('2026-12-26T10:00:00.000Z')

interface Fault {
  /** this message of the run is answered twice */
  doubled?: number
  /** this message of the run is never answered */
  lost?: number
  /** the first call finds no server */
  restarting?: boolean
  /** no terminal can be killed */
  unkillable?: boolean
  /** no agent is ended by quiet */
  restless?: boolean
}

/** The server's side of the chats: a message is taken 2 s after it is stored and answered 10 s later, on the doctor's own clock. */
function factory(fault: Fault = {}) {
  let clock = T0
  let last = 0
  let sent = 0
  let refused = fault.restarting ? 2 : 0
  const chats = new Map<number, ThreadMessageView[]>()
  const events: string[] = []
  const iso = (ms: number) => new Date(ms).toISOString()
  const said = (over: Partial<ThreadMessageView>): ThreadMessageView => ({
    options: null,
    points: null,
    answers: null,
    about: [],
    card: null,
    files: [],
    n: ++last,
    id: `m${last}`,
    stoppedAt: null,
    thread: 1,
    plan: null,
    author: 'thread',
    kind: 'answer',
    to: null,
    text: 'words',
    sourceSha: null,
    heldWhy: null,
    state: null,
    storedAt: iso(clock),
    typedAt: null,
    takenAt: null,
    answeredAt: null,
    ...over,
  })
  /** what has happened by now */
  const settle = (messages: ThreadMessageView[]) => {
    for (const one of messages.filter((m) => m.author === 'probe')) {
      const stored = Date.parse(one.storedAt)
      if (clock >= stored + 2000) one.takenAt ??= iso(stored + 2000)
      if (clock < stored + 12_000 || one.answeredAt || Number(one.id) === fault.lost) continue
      one.answeredAt = iso(stored + 12_000)
      const times = Number(one.id) === fault.doubled ? 2 : 1
      for (let i = 0; i < times; i++) messages.push(said({ thread: one.thread, to: one.n, storedAt: one.answeredAt }))
    }
  }
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    if (refused > 0) {
      refused--
      throw new Error('connection refused')
    }
    const { pathname } = new URL(url)
    if (pathname === '/v1/threads/probe') {
      const body = JSON.parse(String(init.body)) as { case: number; step: number; thread?: number }
      const thread = body.thread ?? chats.size + 1
      const message = said({ id: String(++sent), thread, author: 'probe', kind: 'message' })
      chats.set(thread, [...(chats.get(thread) ?? []), message])
      events.push(`case ${body.case}.${body.step} in ${thread}`)
      return Response.json({ thread, n: message.n })
    }
    const thread = Number(/(\d+)/.exec(pathname.replace('/v1/', ''))?.[1])
    const messages = chats.get(thread) ?? []
    if (pathname.endsWith('/story')) {
      const taken = messages.findLast((m) => m.takenAt)?.takenAt
      const at = iso(Date.parse(taken ?? '') + 1000)
      const entry = { n: 1, kind: 'sentence', from: at, to: at, text: 'I look', work: null, count: 0, names: [] }
      return Response.json({
        session: `thread-${thread}`,
        entries: [{ ...entry, namesCut: false, parent: null }],
        more: false,
        present: null,
        lastSentence: null,
        helpers: [],
        heardAt: null,
      })
    }
    if (pathname.endsWith('/probe-end')) {
      events.push(`end ${thread}`)
      const asked = messages.filter((m) => m.author === 'probe')
      return Response.json({ thread, takes: asked.map((m) => ({ messages: [m.n], tokens: 900 })) })
    }
    settle(messages)
    return Response.json({
      thread,
      title: 'probe',
      product: 'argo',
      products: ['argo'],
      newProduct: null,
      madeAt: iso(T0),
      endedAt: null,
      standing: false,
      pinned: false,
      messages: messages.map((m) => ({ ...m, acts: [] })),
      own:
        sent > 0
          ? [
              {
                act: 'issue.new',
                target: 'issue_1',
                title: null,
                state: null,
                wait: null,
                stops: false,
                detail: {},
                at: iso(T0),
              },
            ]
          : [],
      plans: [],
      renewals: [],
      work: [],
      workCounts: { asks: 0, atWork: 0, waits: 0, done: 0 },
      rhythm: null,
      agent: null,
      seat: SEAT,
      more: false,
    })
  }
  return {
    events,
    injected: {
      fetch,
      now: () => clock,
      sleep: async (ms: number) => {
        clock += ms
      },
      load: () => 41.6,
      kill: async (name: string) => {
        if (fault.unkillable) throw new Error(`hc kill ${name}`)
        events.push(`kill ${name}`)
      },
      alive: async () => fault.restless === true,
      run: 'run',
    },
  }
}

async function doctor(argv: string[], fault: Fault = {}, made = factory(fault)) {
  const out: string[] = []
  const io: Io = {
    env: { FACTORY_TOKEN: 'agent-token' },
    out: (text) => out.push(text),
    err: () => {},
    stdin: async () => '',
    readFile: async () => '',
  }
  const { events, injected } = made
  const code = await threadDoctorVerb([...argv, '--format', 'json'], io, injected)
  const { rows, medianWarm } = JSON.parse(out.join('')) as { rows: ProbeRow[]; medianWarm: number | null }
  return { code, rows, medianWarm, events }
}

describe('factory thread doctor', () => {
  test('--all runs the twelve cases, the warm ones in one chat, and ends both chats', async () => {
    const { code, rows, medianWarm, events } = await doctor(['argo', '--all'])
    expect(code).toBe(0)
    expect(new Set(rows.map((row) => row.case)).size).toBe(12)
    expect(events[0]).toBe('case 1.0 in 1')
    expect(events[1]).toBe('end 1')
    expect(
      events
        .filter((line) => line.startsWith('case'))
        .slice(1)
        .every((line) => line.endsWith('in 2')),
    ).toBe(true)
    expect(events.slice(-3)).toEqual(['kill thread-2', 'case 12.1 in 2', 'end 2'])
    expect(rows[0]).toMatchObject({
      load: 42,
      taken: 2,
      firstWord: 3,
      answered: 12,
      answers: 1,
      tokens: 900,
      inOrder: true,
      warm: false,
    })
    expect(rows.filter((row) => row.warm && row.case <= 10)).toHaveLength(8)
    expect(medianWarm).toBe(12)
  })

  test('a doubled answer and a lost one are a red run', async () => {
    const doubled = await doctor(['argo', '--case', '19'], { doubled: 2 })
    expect([doubled.code, doubled.rows.map((row) => row.answers)]).toEqual([1, [1, 2]])
    const lost = await doctor(['argo', '--case', '1'], { lost: 1 })
    expect([lost.code, lost.rows]).toMatchObject([1, [{ answers: 0, answered: null, inOrder: false }]])
  })

  test('a message that could not be sent is a red run, though every one sent was answered', async () => {
    const { code, rows } = await doctor(['argo', '--case', '17'], { restless: true })
    expect([code, rows.map((row) => row.answers)]).toEqual([1, [1]])
    expect((await doctor(['argo', '--case', '17'])).code).toBe(0)
  })

  test('a warm case alone asks the cold one first', async () => {
    const { rows } = await doctor(['argo', '--case', '5'])
    expect(rows.map((row) => [row.case, row.warm])).toEqual([
      [2, false],
      [5, true],
    ])
  })

  test('the agent that filed is ended before it answers', async () => {
    expect((await doctor(['argo', '--case', '21'])).events).toEqual(['case 21.0 in 1', 'kill thread-1', 'end 1'])
  })

  test('a run that breaks off ends the chat it opened', async () => {
    const made = factory({ unkillable: true })
    await expect(doctor(['argo', '--case', '21'], {}, made)).rejects.toThrow('hc kill')
    expect(made.events).toEqual(['case 21.0 in 1', 'end 1'])
  })

  test('--keep leaves the chat, and a server that restarts is asked again', async () => {
    const { code, events } = await doctor(['argo', '--case', '1', '--keep'], { restarting: true })
    expect([code, events]).toEqual([0, ['case 1.0 in 1']])
  })

  test('the cases are numbered from 1 without a gap', () => {
    expect(THREAD_PROBES.map((probe) => probe.case)).toEqual(THREAD_PROBES.map((_, at) => at + 1))
  })

  test.each([[['--all']], [['argo']], [['argo', '--case', '1', '--all']], [['argo', '--case', '99']]])(
    '%j is a usage error',
    async (argv) => {
      await expect(doctor(argv)).rejects.toThrow('thread doctor')
    },
  )
})
