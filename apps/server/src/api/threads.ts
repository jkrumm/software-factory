import {
  ErrorBody,
  ThreadLandedBody,
  ThreadLandedView,
  ThreadMessageView,
  ThreadNewBody,
  ThreadNumber,
  ThreadQuery,
  ThreadSaidView,
  ThreadSayBody,
  ThreadSendBody,
  ThreadsView,
  ThreadTakeView,
  ThreadView,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { ThreadError, ThreadPage, Threads } from '../app/threads.ts'
import { stateOf, type Thread, type ThreadMessage } from '../domains/threads/thread.ts'
import type { PortError } from '../kernel/result.ts'
import { callerOf, threadOf } from './auth.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the chats are not wired in this process', 'unavailable')

function refused(error: ThreadError | PortError): Response {
  switch (error.kind) {
    case 'no_thread':
      return failure(404, `no chat ${error.thread}`, 'not_found')
    case 'no_product':
      return failure(
        404,
        error.product === null
          ? 'the chats are off: FACTORY_THREADS names no product'
          : `no chats for ${error.product}: FACTORY_THREADS names the products whose chats are on`,
        'not_found',
      )
    case 'text':
      return failure(422, error.detail, 'invalid_request')
    case 'taken':
      return failure(409, `the id ${error.id} is another chat's message`, 'refused')
    case 'unknown_message':
      return failure(404, `no message ${error.n}`, 'not_found')
    default:
      return failure(503, error.detail, 'unavailable')
  }
}

/** The agent of one chat takes and says in no other; every other caller the row lets in passes. */
const foreign = (request: Request, thread: number): Response | null => {
  if (callerOf(request) !== 'thread' || threadOf(request) === thread) return null
  return failure(403, `the token of chat ${threadOf(request)} may not write in chat ${thread}`, 'forbidden')
}

const view = (message: ThreadMessage) => ({
  ...message,
  state: stateOf(message),
  storedAt: message.storedAt.toISOString(),
  typedAt: message.typedAt?.toISOString() ?? null,
  takenAt: message.takenAt?.toISOString() ?? null,
  answeredAt: message.answeredAt?.toISOString() ?? null,
})

const chat = (thread: Thread) => ({
  ...thread,
  madeAt: thread.madeAt.toISOString(),
  endedAt: thread.endedAt?.toISOString() ?? null,
})
const actView = (act: ThreadPage['own'][number]) => ({ ...act, at: act.at.toISOString() })
const page = ({ thread, messages, own, more }: ThreadPage): Response =>
  Response.json(
    ThreadView.parse({
      ...chat(thread),
      messages: messages.map((m) => ({ ...view(m), acts: m.acts.map(actView) })),
      own: own.map(actView),
      more,
    }),
  )

const ByNumber = z.object({ thread: ThreadNumber })

/** The chats over HTTP; unbound (the OpenAPI document alone), the routes answer 503. */
export const threadRoutes = (threads: Threads | undefined) =>
  new Elysia({ prefix: '/v1' })
    .get(
      '/threads',
      async () => {
        if (!threads) return unwired()
        const done = await threads.list()
        return done.ok ? Response.json(ThreadsView.parse({ threads: done.value.map(chat) })) : refused(done.error)
      },
      {
        response: { 200: ThreadsView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.list',
          summary: 'every chat with its title and products, the open ones first',
        },
      },
    )
    .post(
      '/threads',
      async ({ body }) => {
        if (!threads) return unwired()
        const done = await threads.create({
          id: body.id,
          text: body.text,
          product: body.product ?? null,
          products: body.products ?? [],
          author: 'host',
        })
        return done.ok ? page(done.value) : refused(done.error)
      },
      {
        body: ThreadNewBody,
        response: { 200: ThreadView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.new',
          summary: 'begin a chat with its first message; the same --id again answers the same chat',
        },
      },
    )
    .get(
      '/threads/:thread',
      async ({ params, query }) => {
        if (!threads) return unwired()
        const done = await threads.read(params.thread, query)
        return done.ok ? page(done.value) : refused(done.error)
      },
      {
        params: ByNumber,
        query: ThreadQuery,
        response: { 200: ThreadView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.show',
          summary: 'a chat, its messages oldest first, each with its state',
        },
      },
    )
    .post(
      '/threads/:thread/messages',
      async ({ params, body }) => {
        if (!threads) return unwired()
        // every call to the API is a program or a person on this host: none of them is the owner's word
        const done = await threads.send(params.thread, {
          id: body.id,
          text: body.text,
          ...(body.plan === undefined ? {} : { plan: body.plan }),
          author: 'host',
        })
        return done.ok ? Response.json(ThreadMessageView.parse(view(done.value))) : refused(done.error)
      },
      {
        params: ByNumber,
        body: ThreadSendBody,
        response: { 200: ThreadMessageView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.send',
          summary: 'store a message in a chat; the same --id again answers the stored one',
        },
      },
    )
    .post(
      '/threads/:thread/take',
      async ({ params, request }) => {
        const refusal = foreign(request, params.thread)
        if (refusal) return refusal
        if (!threads) return unwired()
        const done = await threads.take(params.thread)
        if (!done.ok) return refused(done.error)
        const { messages, left, wrong } = done.value
        return Response.json(
          ThreadTakeView.parse({
            thread: params.thread,
            messages: messages.map((m) => ({ ...view(m), again: m.again })),
            left,
            wrong,
          }),
        )
      },
      {
        params: ByNumber,
        response: { 200: ThreadTakeView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.take',
          summary: "take the unanswered messages of a chat, oldest first: the agent's receipt",
        },
      },
    )
    .post(
      '/threads/:thread/landed',
      async ({ params, body, request }) => {
        const refusal =
          callerOf(request) === 'thread'
            ? foreign(request, params.thread)
            : failure(403, "a landing is the chat's agent's own to tell", 'forbidden')
        if (refusal) return refusal
        if (!threads) return unwired()
        const done = await threads.landed(params.thread, body)
        return done.ok ? Response.json(ThreadLandedView.parse(done.value)) : refused(done.error)
      },
      {
        params: ByNumber,
        body: ThreadLandedBody,
        response: { 200: ThreadLandedView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.landed',
          summary: 'tell the chat a plan its agent landed; the same commit again is the same act',
        },
      },
    )
    .post(
      '/threads/:thread/say',
      async ({ params, body, request }) => {
        const refusal = foreign(request, params.thread)
        if (refusal) return refusal
        if (!threads) return unwired()
        const done = await threads.say(params.thread, body)
        if (!done.ok) return refused(done.error)
        const { message, stored } = done.value
        return Response.json(ThreadSaidView.parse({ message: view(message), stored }))
      },
      {
        params: ByNumber,
        body: ThreadSayBody,
        response: { 200: ThreadSaidView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'thread.say',
          summary: 'say a question or news in a chat; a question with --to closes that message',
        },
      },
    )
