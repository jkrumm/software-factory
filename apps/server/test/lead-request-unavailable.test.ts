import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Elysia } from 'elysia'
import type { LeadRequestError, LeadRequests } from '../src/app/lead-requests.ts'
import { leadRequestRoutes } from '../src/api/lead-requests.ts'
import { asRemoteLead } from '../src/api/remote-lead.ts'
import type { IssueId } from '../src/kernel/ids.ts'
import { err } from '../src/kernel/result.ts'
import { installTelemetry, type LogRecord } from '../src/kernel/telemetry.ts'

const LEAD = { issue: 'issue_7' as IssueId, attempt: 1, repo: 'proj' }
const BODY = { kind: 'deploy', flags: [] }

const requestsFailing = (error: LeadRequestError): LeadRequests => ({
  start: async () => err<LeadRequestError>(error),
  log: async () => err<LeadRequestError>(error),
  runs: async () => false,
  settleAll: async () => [],
})

const post = async (app: { handle(request: Request): unknown }): Promise<Response> =>
  (await app.handle(
    asRemoteLead(
      new Request('http://mini/v1/issues/issue_7/requests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(BODY),
      }),
      LEAD,
    ),
  )) as Response

const logged: LogRecord[] = []
let restore = () => {}
beforeEach(() => {
  logged.length = 0
  restore = installTelemetry({
    open: () => ({ end: () => {}, traceparent: () => '00-0-0-00' }),
    log: (record) => logged.push(record),
  })
})
afterEach(() => restore())

describe('a 503 from a lead request says why', () => {
  test('the detail is written to the local log and one record, with the status', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const routes = new Elysia().use(
        leadRequestRoutes(requestsFailing({ kind: 'unavailable', detail: 'the database did not answer in time' })),
      )
      const response = await post(routes)
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ error: 'the database did not answer in time', code: 'unavailable' })
      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        'POST /v1/issues/:id/requests answered 503: the database did not answer in time',
      ])
      expect(logged.map((record) => record.event)).toEqual(['api.lead_request_unavailable'])
      expect(logged[0]?.attrs).toMatchObject({ 'http.status': 503, 'error.kind': 'unavailable' })
    } finally {
      warn.mockRestore()
    }
  })

  test('a refusal is not a 503 and writes no record', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const routes = new Elysia().use(leadRequestRoutes(requestsFailing({ kind: 'refused', detail: 'not this lead' })))
      const response = await post(routes)
      expect(response.status).toBe(409)
      expect(warn).not.toHaveBeenCalled()
      expect(logged).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })
})
