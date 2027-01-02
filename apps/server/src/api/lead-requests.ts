/**
 * The land and deploy requests of a lead on another machine. Only its socket reaches them (`REMOTE_LEAD` in `policy.ts`),
 * so no token names a lead here and no CLI verb is generated for them: `factory land` and `deploy-lock` call them.
 */
import {
  ErrorBody,
  LeadRequestAnswer,
  LeadRequestBody,
  LeadRequestKind,
  LeadRequestLog,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { LeadRequestError, LeadRequests } from '../app/lead-requests.ts'
import { reportLine } from '../kernel/telemetry.ts'
import { errorResponses } from './errors.ts'
import { remoteLeadOf } from './remote-lead.ts'

const failure = (error: string, code: string): ErrorBody => ErrorBody.parse({ error, code })

const NO_SOCKET = failure('only a lead on another machine asks this, over its own socket', 'refused')
const UNWIRED = failure('the lead requests are not wired into this server', 'unavailable')

const STATUS = { refused: 409, unknown: 404, unavailable: 503 } as const
const CODE = { refused: 'refused', unknown: 'not_found', unavailable: 'unavailable' } as const

const failed = (error: LeadRequestError) => ({
  status: STATUS[error.kind],
  body: failure(error.detail, CODE[error.kind]),
})

/**
 * A 503 says why in the local log, and in one record that names its event and status only: the span keeps no words.
 * The lead gets the same sentence in its answer.
 */
const logUnavailable = (method: string, route: string, body: ErrorBody) =>
  reportLine('warn', `${method} ${route} answered 503: ${body.error}`, 'api.lead_request_unavailable', {
    'http.method': method,
    'http.route': route,
    'http.status': 503,
    'error.kind': 'unavailable',
  })

const START = '/v1/issues/:id/requests'
const LOG = '/v1/issues/:id/requests/:kind'

export const leadRequestRoutes = (requests: LeadRequests | undefined) =>
  new Elysia()
    .post(
      '/v1/issues/:id/requests',
      async ({ request, body, status }) => {
        const lead = remoteLeadOf(request)
        if (!lead) return status(409, NO_SOCKET)
        if (!requests) {
          logUnavailable('POST', START, UNWIRED)
          return status(503, UNWIRED)
        }
        const started = await requests.start(lead, body)
        if (started.ok) return status(200, started.value)
        const out = failed(started.error)
        if (out.status === 503) logUnavailable('POST', START, out.body)
        return status(out.status, out.body)
      },
      {
        params: z.object({ id: z.string() }),
        body: LeadRequestBody,
        response: { 200: LeadRequestAnswer, ...errorResponses(400, 404, 409, 503) },
        detail: { hide: true },
      },
    )
    .get(
      '/v1/issues/:id/requests/:kind',
      async ({ request, params, query, status }) => {
        const lead = remoteLeadOf(request)
        if (!lead) return status(409, NO_SOCKET)
        if (!requests) {
          logUnavailable('GET', LOG, UNWIRED)
          return status(503, UNWIRED)
        }
        const read = await requests.log(lead, params.kind, query.id, query.offset)
        if (read.ok) return status(200, read.value)
        const out = failed(read.error)
        if (out.status === 503) logUnavailable('GET', LOG, out.body)
        return status(out.status, out.body)
      },
      {
        params: z.object({ id: z.string(), kind: LeadRequestKind }),
        query: z.object({ id: z.string(), offset: z.coerce.number().int().min(0).default(0) }),
        response: { 200: LeadRequestLog, ...errorResponses(404, 409, 503) },
        detail: { hide: true },
      },
    )
