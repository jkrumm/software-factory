import { afterEach, expect, mock, test } from 'bun:test'
import type { ThreadView } from '@software-factory/contract'
import { createQueryClient } from 'basalt-ui/data'

// a module of the Vite build that the queries' imports reach
void mock.module('virtual:pwa-register', () => ({ registerSW: () => () => undefined }))
const { readHeld } = await import('../src/queries/threads.ts')

const AT = '2026-12-29T10:00:00.000Z'
const fetchWas = globalThis.fetch
afterEach(() => void (globalThis.fetch = fetchWas))

const message = (n: number, state: string | null): ThreadView['messages'][number] => ({
  n,
  id: `m${n}`,
  thread: 7,
  plan: null,
  author: 'owner',
  kind: 'message',
  to: null,
  text: 'words',
  options: null,
  answers: null,
  files: [],
  about: [],
  points: null,
  card: null,
  sourceSha: null,
  heldWhy: null,
  storedAt: AT,
  takenAt: AT,
  typedAt: null,
  stoppedAt: null,
  answeredAt: AT,
  state: 'answered',
  acts:
    state === null
      ? []
      : [{ act: 'issue.new', target: 'issue_1', title: null, state, wait: null, stops: true, detail: {}, at: AT }],
})

const view = (messages: ThreadView['messages'], more: boolean): ThreadView => ({
  thread: 7,
  title: 'a chat',
  product: null,
  products: [],
  newProduct: null,
  madeAt: AT,
  endedAt: null,
  asked: null,
  standing: false,
  messages,
  plans: [],
  own: [],
  renewals: [],
  rhythm: null,
  agent: null,
  work: [],
  questions: [],
  workCounts: { asks: 0, atWork: 0, waits: 0, done: 0 },
  figure: null,
  seat: { now: null, next: { tier: 'sonnet', effort: 'high', name: 'Standard', default: true }, switch: null },
  more,
  pinned: false,
})

test('an older page asked for before the next hold does not bring the old card back', async () => {
  const client = createQueryClient()
  client.setQueryData(['thread', 7], view([message(1, 'working'), message(2, null)], false))
  const late = Promise.withResolvers<void>()
  const sent = Promise.withResolvers<void>()
  let olderReads = 0
  globalThis.fetch = ((path: string) => {
    const older = path.includes('before=')
    const first = older && olderReads++ === 0
    const body = older ? view([message(1, first ? 'paused' : 'working')], false) : view([message(2, null)], true)
    const answer = () => Response.json(body)
    if (!first) return Promise.resolve(answer())
    sent.resolve()
    return late.promise.then(answer)
  }) as typeof fetch

  const stopped = readHeld(client, 7)
  await sent.promise
  await readHeld(client, 7)
  late.resolve()
  await stopped

  expect(client.getQueryData<ThreadView>(['thread', 7])?.messages[0]?.acts[0]?.state).toBe('working')
})
