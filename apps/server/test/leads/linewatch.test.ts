import { describe, expect, test } from 'bun:test'
import { linewatchOnline } from '../../src/adapters/leads/linewatch.ts'

/** What `GET /api/status` of linewatch answered on the mini on 2026-12-17, cut to the fields that matter and one sample. */
const STATUS = {
  up: true,
  newestSampleTs: 1797465964043,
  speedtestRunning: false,
  ongoingOutages: [] as unknown[],
  lastSamples: [{ target: 'gateway', scope: 'gateway', ts: 1797465964043, up: true }],
}

const answer =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status })
const online = (fetch: () => Promise<Response>) =>
  linewatchOnline({ url: 'http://127.0.0.1:7731/api/status', fetch: fetch as never })()

describe('the line, as linewatch says it', () => {
  test('up with no outage is online; down, or an outage on, is not', async () => {
    expect(await online(answer(STATUS))).toBe(true)
    expect(await online(answer({ ...STATUS, up: false }))).toBe(false)
    expect(await online(answer({ ...STATUS, ongoingOutages: [{ since: 1 }] }))).toBe(false)
  })

  test('no answer, a refusal or another shape is not known, never down', async () => {
    expect(await online(async () => Promise.reject(new Error('connect refused')))).toBeNull()
    expect(await online(answer({}, 500))).toBeNull()
    expect(await online(answer({ line: 'ok' }))).toBeNull()
    expect(await online(async () => new Response('not json'))).toBeNull()
  })
})
