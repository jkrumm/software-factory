import { afterAll, beforeAll, expect, test } from 'bun:test'
import { ErrorBody, ReadIssueCards, ReadIssueDetail, ReadOverview } from '@software-factory/contract'
import { bearer, type ServerProcess, startWorld, type World } from '../harness.ts'
import { type Estate, makeEstate, startIntakeServer, until } from '../intake/support.ts'
import { patient } from '../patience.ts'

/**
 * The read API and the change stream against the real server process: an Issue filed through `POST /signals` shows on the
 * cards and the overview, and the SSE stream delivers its changes, resumes from a cursor with nothing lost and nothing
 * doubled, and is shut to a write by the read token.
 */
let world: World
let estate: Estate
let server: ServerProcess

beforeAll(async () => {
  world = await startWorld()
  estate = await makeEstate(world, [{ repo: 'argo' }])
  server = await startIntakeServer(world, estate, { FACTORY_STREAM_POLL_MS: '50' })
})

afterAll(async () => {
  await server.stop()
  await estate.stop()
  await world.stop()
})

const get = (path: string, caller: 'owner' | 'read' = 'owner', headers: Record<string, string> = {}) =>
  fetch(`${server.url}${path}`, { headers: { ...bearer(caller), ...headers } })

const file = async (title: string, caller: 'owner' | 'read' = 'owner') =>
  fetch(`${server.url}/signals`, {
    method: 'POST',
    headers: { ...bearer(caller), 'content-type': 'application/json' },
    body: JSON.stringify({ from: 'owner:hermes', repo: 'argo', title }),
  })

/** A change's frame: neither the hello nor the stream's beat. */
const isChange = (frame: { event: string | null }) => frame.event !== 'hello' && frame.event !== 'beat'

interface Frame {
  id: string | null
  event: string | null
  data: string
}

/** The frames of an open stream, read as they arrive. */
function frames(response: Response) {
  if (!response.body) throw new Error('the stream has no body')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  // one read stays outstanding across the timer's wake-ups: a read that lost the race to the timer and was then dropped
  // would take the next chunk with it (the frames went missing under a loaded shard)
  let pending: ReturnType<typeof reader.read> | null = null
  const seen: Frame[] = []
  return {
    seen,
    /** reads until a frame satisfies `done` (the frames before it are in `seen`) */
    async until(done: (frame: Frame) => boolean, timeoutMs = 15_000): Promise<Frame> {
      const deadline = Date.now() + patient(timeoutMs)
      for (;;) {
        const end = buffer.indexOf('\n\n')
        if (end >= 0) {
          const block = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          if (block.startsWith(':')) continue
          const frame: Frame = { id: null, event: null, data: '' }
          for (const line of block.split('\n')) {
            if (line.startsWith('id: ')) frame.id = line.slice(4)
            if (line.startsWith('event: ')) frame.event = line.slice(7)
            if (line.startsWith('data: ')) frame.data += line.slice(6)
          }
          seen.push(frame)
          if (done(frame)) return frame
          continue
        }
        if (Date.now() > deadline) throw new Error(`timed out; frames so far: ${JSON.stringify(seen)}`)
        pending ??= reader.read()
        const next = await Promise.race([pending, Bun.sleep(500).then(() => null)])
        if (next === null) continue
        pending = null
        if (next.done) throw new Error('the stream ended')
        buffer += decoder.decode(next.value, { stream: true })
      }
    },
    close: () => reader.cancel(),
  }
}

test('an Issue filed through the real route shows on the cards, the detail and the overview', async () => {
  const response = await file('The login page crashes on submit')
  expect(response.status).toBe(200)
  const ack = (await response.json()) as { issue: string }
  const number = Number(ack.issue.slice('issue_'.length))

  const list = ReadIssueCards.parse(await (await get('/v1/issues')).json())
  const card = list.issues.find((c) => c.ref === ack.issue)
  // the world has no project.yaml for the repo, so it is a work repo to the read token (the rule fails closed); the owner still reads it
  expect(card).toMatchObject({ id: number, title: 'The login page crashes on submit', repo: 'argo', visible: true })
  expect(card?.state).toMatch(/^(settling|queued|working)$/)

  const byRef = ReadIssueDetail.parse(await (await get(`/v1/issues/${ack.issue}`)).json())
  const byNumber = ReadIssueDetail.parse(await (await get(`/v1/issues/${number}`)).json())
  expect(byNumber.ref).toBe(byRef.ref)
  expect(byRef.timeline[0]).toMatchObject({ kind: 'filed' })

  const overview = ReadOverview.parse(await (await get('/v1/overview')).json())
  expect(overview.version).toBe('v1')
  expect(overview.uptime).toBeNull()
  expect(overview.issues.map((c) => c.ref)).toContain(ack.issue)
}, 30_000)

/** The cursor "now": the id of the hello frame of a stream with no `since`. */
async function headCursor(): Promise<string> {
  const head = frames(await get('/v1/stream?beat=1'))
  const hello = await head.until((frame) => frame.event === 'hello')
  await head.close()
  return hello.id ?? ''
}

/** The change frames after `since`, read through the stream up to the frame with id `until`; `issue` keeps one Issue. */
async function changesSince(since: string, until: string, issue?: number): Promise<Frame[]> {
  const stream = frames(await get(`/v1/stream?beat=1&since=${since}${issue === undefined ? '' : `&issue=${issue}`}`))
  await stream.until((frame) => frame.id === until)
  await stream.close()
  return stream.seen.filter(isChange)
}

test('the stream resumes from a cursor with nothing lost and nothing doubled', async () => {
  // hello: the cursor "now"; then file work and follow it
  const first = frames(await get('/v1/stream?beat=1'))
  const hello = await first.until((frame) => frame.event === 'hello')
  const start = hello.id
  expect(start).toMatch(/^\d+\.\d+$/)
  expect(JSON.parse(hello.data)).toEqual({ version: 'v1', cursor: start })

  expect((await file('Disk usage on the build host keeps growing')).status).toBe(200)
  const firstIssue = await first.until((frame) => frame.event === 'issue')
  expect(JSON.parse(firstIssue.data)).toMatchObject({
    kind: 'issue',
    subject: 'filed',
    ref: expect.stringMatching(/^issue_\d+$/),
  })
  await first.close()
  const lastSeen = first.seen.at(-1)?.id
  expect(lastSeen).toBeTruthy()

  // more work while no client is connected, then resume with Last-Event-ID
  expect((await file('The nightly backup job fails on Sundays')).status).toBe(200)
  // the triage loop settles each filed Issue a poll later and writes a change for it: the head is read once the frames the
  // assertion counts are there, not when the Issues first list (the later frames came after the head under load)
  const lastCursor = await until('more than three changes after the start', async () => {
    const cursor = await headCursor()
    return (await changesSince(start ?? '', cursor)).length > 3 ? cursor : null
  })
  const all = await changesSince(start ?? '', lastCursor)
  expect(all.length).toBeGreaterThan(3)

  const second = frames(await get('/v1/stream?beat=1', 'owner', { 'last-event-id': lastSeen ?? '' }))
  await second.until((frame) => frame.id === lastCursor)
  await second.close()

  const ids = [
    ...first.seen.filter(isChange).map((frame) => frame.id),
    ...second.seen.filter(isChange).map((frame) => frame.id),
  ]
  expect(ids).toEqual(all.map((frame) => frame.id))
  expect(new Set(ids).size).toBe(ids.length)
  expect(second.seen[0]).toMatchObject({ event: 'hello', id: lastSeen })
}, 60_000)

test('the issue filter keeps one Issue and a bad or future cursor is 410', async () => {
  const all = await changesSince('0.0', await headCursor())
  const issueOf = (frame: Frame) => (JSON.parse(frame.data) as { issue: number | null }).issue
  const issue = all.map(issueOf).find((n) => n !== null) ?? 0
  const last = all.findLast((frame) => issueOf(frame) === issue)
  const only = await changesSince('0.0', last?.id ?? '', issue)
  expect(only.length).toBeGreaterThan(0)
  expect(only.every((frame) => issueOf(frame) === issue)).toBe(true)

  for (const path of ['/v1/stream?since=garbage', '/v1/stream?since=1.99999999']) {
    const response = await get(path)
    expect(response.status).toBe(410)
    expect(ErrorBody.parse(await response.json()).code).toBe('cursor_gone')
  }
})

test('the read token reads /v1 and the stream, and a write is 403', async () => {
  expect((await get('/v1/issues', 'read')).status).toBe(200)
  expect((await get('/v1/overview', 'read')).status).toBe(200)
  const stream = await get('/v1/stream', 'read')
  expect(stream.status).toBe(200)
  await stream.body?.cancel()
  const write = await file('anything', 'read')
  expect(write.status).toBe(403)
  expect(ErrorBody.parse(await write.json()).code).toBe('forbidden')
  expect((await fetch(`${server.url}/v1/issues`)).status).toBe(401)
})
