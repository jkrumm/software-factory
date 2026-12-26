import { describe, expect, test } from 'bun:test'
import { markDoctorVerb } from '../src/mark-doctor.ts'
import type { Io } from '../src/operation.ts'
import { run } from '../src/run.ts'

const NOW = new Date('2026-12-20T10:00:00.000Z')

interface Fault {
  /** the listener answers 404 to everything */
  unmounted?: boolean
  /** the second POST of this route answers another id */
  twice?: 'sessions' | 'annotations'
  /** the event stream opens and never says anything about the mark */
  silent?: boolean
  /** a hold is live on a terminal that hears nothing */
  deaf?: boolean
}

/** The marks listener and the two API calls, as far as the doctor asks them. */
function factory(fault: Fault = {}) {
  const posts = new Map<string, number>()
  const seen: { url: string; authorization: string | null }[] = []
  let events: ReadableStreamDefaultController<Uint8Array> | undefined
  const send = (text: string) => events?.enqueue(new TextEncoder().encode(text))
  const mark = (over: Record<string, unknown>) => ({
    id: 'mark_7',
    repo: 'software-factory',
    page: { url: 'http://127.0.0.1/factory-mark-probe', pathname: '/factory-mark-probe' },
    comment: `[probe] ${NOW.toISOString()}`,
    element: 'div',
    elementPath: 'body > div',
    fullPath: null,
    reactComponents: [],
    source: null,
    boundingBox: null,
    viewport: { width: 1280, height: 800, dpr: 1 },
    state: 'sent',
    batch: 'batch_1',
    issue: null,
    holder: null,
    chat: null,
    message: null,
    disposition: null,
    note: null,
    reopens: null,
    crops: { before: null, after: null },
    lost: false,
    createdAt: NOW.toISOString(),
    sentAt: NOW.toISOString(),
    answeredAt: null,
    closedAt: null,
    editedAt: null,
    ...over,
  })

  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const { pathname } = new URL(url)
    seen.push({ url, authorization: new Headers(init.headers).get('authorization') })
    const nth = (route: string) => {
      posts.set(route, (posts.get(route) ?? 0) + 1)
      return fault.twice === route ? (posts.get(route) ?? 0) : 1
    }
    if (fault.unmounted && pathname.startsWith('/marks/')) return Response.json({ error: 'not found' }, { status: 404 })
    if (pathname.endsWith('/sessions')) return Response.json({ id: `marksession_${nth('sessions')}` }, { status: 201 })
    if (pathname.endsWith('/annotations'))
      return Response.json({ id: `mark_${6 + nth('annotations')}` }, { status: 201 })
    if (pathname.endsWith('/submit')) return Response.json({ batch: 'batch_1', marks: 1, routed: 'none', issue: null })
    if (pathname.endsWith('/events')) {
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          events = controller
          send(': connected\nid: 1\n\n')
        },
      })
      init.signal?.addEventListener('abort', () => events?.error(new Error('aborted')))
      return new Response(stream)
    }
    if (pathname === '/v1/marks/holds') {
      const iso = NOW.toISOString()
      const hold = { repo: 'software-factory', terminal: 't9', since: iso, expiresAt: iso }
      return Response.json(
        fault.deaf ? { hold, unreachable: 't9 runs /bin/zsh, not the agent' } : { hold: null, unreachable: null },
      )
    }
    if (pathname === '/v1/marks/mark_7') return Response.json(mark({}))
    if (pathname === '/v1/marks/mark_7/reply') {
      if (!fault.silent) {
        const frame = JSON.stringify({ payload: { id: 'mark_7', status: 'resolved' } })
        // split in two: a frame arrives in as many chunks as the socket likes
        send(`event: annotation.updated\nid: 2\ndata: ${frame.slice(0, 10)}`)
        send(`${frame.slice(10)}\n\n`)
      }
      return Response.json(mark({ state: 'closed', disposition: 'applied', note: 'probe' }))
    }
    if (pathname.endsWith('/answers')) {
      return Response.json({
        answers: [
          {
            id: 'mark_7',
            comment: '[probe]',
            disposition: 'applied',
            note: 'probe',
            issue: null,
            closedAt: NOW.toISOString(),
          },
        ],
      })
    }
    throw new Error(`unexpected ${url}`)
  }
  return { fetch, seen }
}

async function doctor(fault: Fault = {}, argv: string[] = []) {
  const out: string[] = []
  const io: Io = {
    env: { FACTORY_TOKEN: 'owner-token' },
    out: (text) => out.push(text),
    err: () => {},
    stdin: async () => '',
    readFile: async () => '',
  }
  const { fetch, seen } = factory(fault)
  const code = await markDoctorVerb(argv, io, {
    fetch,
    now: () => NOW,
    // the fake clock: the deadline passes at once where no frame comes, else never
    sleep: () => (fault.silent ? Promise.resolve() : new Promise(() => {})),
  })
  return { code, lines: out.join('').trim().split('\n'), seen }
}

const stateOf = (line: string): string => line.split(' ').slice(0, 2).join(' ')

describe('factory mark doctor', () => {
  test('eight steps ok: eight lines and exit 0; only the API calls carry the token', async () => {
    const { code, lines, seen } = await doctor()
    expect(lines.map(stateOf)).toEqual([
      'session: ok',
      'annotation: ok',
      'submit: ok',
      'no-issue: ok',
      'reply: ok',
      'event: ok',
      'answers: ok',
      'holder: ok',
    ])
    expect(code).toBe(0)
    for (const call of seen) {
      const api = new URL(call.url).pathname.startsWith('/v1/')
      expect([call.url, call.authorization]).toEqual([call.url, api ? 'Bearer owner-token' : null])
    }
    expect(seen[0]?.url).toBe('http://127.0.0.1:7796/marks/r/software-factory/sessions')
  })

  test('a listener that answers 404 fails step 1 and skips the rest', async () => {
    const { code, lines } = await doctor({ unmounted: true })
    expect(lines[0]).toStartWith('session: FAIL POST /marks/r/software-factory/sessions answered 404')
    expect(lines.slice(1).map(stateOf)).toEqual([
      'annotation: skipped',
      'submit: skipped',
      'no-issue: skipped',
      'reply: skipped',
      'event: skipped',
      'answers: skipped',
      'holder: skipped',
    ])
    expect(code).toBe(1)
  })

  test('a repeat that answers another id fails its step', async () => {
    const session = await doctor({ twice: 'sessions' })
    expect([session.code, stateOf(session.lines[0] ?? '')]).toEqual([1, 'session: FAIL'])
    const annotation = await doctor({ twice: 'annotations' })
    expect([annotation.code, stateOf(annotation.lines[1] ?? '')]).toEqual([1, 'annotation: FAIL'])
  })

  test('no frame within 10 s of the reply fails the event step', async () => {
    const { code, lines } = await doctor({ silent: true })
    expect(lines[5]).toContain('event: FAIL no annotation.updated frame with status resolved for mark_7 within 10 s')
    expect(stateOf(lines[6] ?? '')).toBe('answers: skipped')
    expect(code).toBe(1)
  })

  test('a live hold on a terminal that hears nothing fails the holder step', async () => {
    const { code, lines } = await doctor({ deaf: true })
    expect(lines[7]).toBe('holder: FAIL a hold is live but a Send files an Issue: t9 runs /bin/zsh, not the agent')
    expect(code).toBe(1)
  })

  test('a flag it does not know is a usage error', async () => {
    const io: Io = { env: {}, out: () => {}, err: () => {}, stdin: async () => '', readFile: async () => '' }
    expect(await run(['mark', 'doctor', '--page', '/x'], io)).toBe(2)
  })
})
