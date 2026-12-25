import { ErrorBody, ThreadMessageView, ThreadQuery, ThreadSendBody, ThreadView } from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { ThreadError, Threads } from '../app/threads.ts'
import { stateOf, type ThreadMessage } from '../domains/threads/thread.ts'
import type { PortError } from '../kernel/result.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the conversations are not wired in this process', 'unavailable')

function refused(error: ThreadError | PortError): Response {
  switch (error.kind) {
    case 'no_thread':
      return failure(404, `no conversation for ${error.product}: FACTORY_THREADS names the products`, 'not_found')
    case 'text':
      return failure(422, error.detail, 'invalid_request')
    case 'taken':
      return failure(409, `the id ${error.id} is another product's message`, 'refused')
    case 'unknown_message':
      return failure(404, `no message ${error.n}`, 'not_found')
    default:
      return failure(503, error.detail, 'unavailable')
  }
}

const view = (message: ThreadMessage) => ({
  ...message,
  state: stateOf(message),
  storedAt: message.storedAt.toISOString(),
  typedAt: message.typedAt?.toISOString() ?? null,
  takenAt: message.takenAt?.toISOString() ?? null,
  answeredAt: message.answeredAt?.toISOString() ?? null,
})

const Product = z.object({ product: z.string() })

/** A product's conversation over HTTP; unbound (the OpenAPI document alone), the routes answer 503. */
export const threadRoutes = (threads: Threads | undefined) =>
  new Elysia({ prefix: '/v1' })
    .get(
      '/threads/:product',
      async ({ params, query }) => {
        if (!threads) return unwired()
        const done = await threads.read(params.product, query)
        if (!done.ok) return refused(done.error)
        const { messages, more } = done.value
        return Response.json(ThreadView.parse({ product: params.product, messages: messages.map(view), more }))
      },
      {
        params: Product,
        query: ThreadQuery,
        response: { 200: ThreadView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.show',
          summary: "a product's conversation, oldest first, each message with its state",
        },
      },
    )
    .post(
      '/threads/:product/messages',
      async ({ params, body }) => {
        if (!threads) return unwired()
        // every call to the API is a program or a person on this host: none of them is the owner's word
        const done = await threads.send(params.product, {
          id: body.id,
          text: body.text,
          ...(body.plan === undefined ? {} : { plan: body.plan }),
          author: 'host',
        })
        return done.ok ? Response.json(ThreadMessageView.parse(view(done.value))) : refused(done.error)
      },
      {
        params: Product,
        body: ThreadSendBody,
        response: { 200: ThreadMessageView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.send',
          summary: "store a message in a product's conversation; the same --id again answers the stored one",
        },
      },
    )
