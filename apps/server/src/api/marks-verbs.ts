import {
  ErrorBody,
  HoldBody,
  MarkFileBody,
  MarkFileReply,
  MarkHolderView,
  MarkHoldView,
  MarkList,
  MarkListQuery,
  MarkRef,
  MarkReleaseReply,
  MarkReplyBody,
  MarkView,
  ReleaseBody,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { MarkVerbError, MarksVerbs } from '../app/marks-verbs.ts'
import { markId, markView } from '../domains/marks/mark.ts'
import type { PortError, Result } from '../kernel/result.ts'
import { callerOf, threadOf } from './auth.ts'
import { errorResponses } from './errors.ts'
import { issueRef } from './issue-ref.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'the marks are not wired in this process', 'unavailable')

function refused(error: MarkVerbError | PortError): Response {
  switch (error.kind) {
    case 'unknown_mark':
      return failure(404, `no mark ${markId(error.n)}`, 'not_found')
    case 'unknown_repo':
      return failure(422, `no project ${error.repo}: factory project list names them`, 'invalid_request')
    case 'not_routed':
      return failure(409, `${markId(error.n)} is not routed yet: no Issue and no holder has it`, 'refused')
    case 'closed':
      return failure(409, `${markId(error.n)} is closed: the page was told its answer`, 'refused')
    case 'attempt':
      return failure(422, error.detail, 'invalid_request')
    case 'not_yours':
      return failure(403, `${markId(error.n)} was not sent to your chat`, 'forbidden')
    case 'unknown_batch':
      return failure(404, `no sent mark of a batch ${error.batch} to file`, 'not_found')
    case 'not_in_batch':
      return failure(404, `${markId(error.n)} is no mark of batch ${error.batch} to file`, 'not_found')
    case 'nothing_open':
      return failure(409, `every mark named of batch ${error.batch} is answered: there is nothing to file`, 'refused')
    case 'deaf':
      return failure(422, `no hold: ${error.detail}`, 'invalid_request')
    default:
      return failure(503, error.detail, 'unavailable')
  }
}

async function answer<T>(result: Promise<Result<T, MarkVerbError | PortError>>, body: (value: T) => unknown) {
  const done = await result
  return done.ok ? Response.json(body(done.value)) : refused(done.error)
}

/** `mark_12` or `12`; null for anything else. */
function numberOf(id: string): number | null {
  const parsed = MarkRef.safeParse(id)
  return parsed.success && Number.isSafeInteger(parsed.data) ? parsed.data : null
}

const noMark = (id: string): Response => failure(404, `no mark ${id}`, 'not_found')
const Id = z.object({ id: z.string() })
const holdView = (hold: { repo: string; terminal: string; since: Date; expiresAt: Date }) => ({
  repo: hold.repo,
  terminal: hold.terminal,
  since: hold.since.toISOString(),
  expiresAt: hold.expiresAt.toISOString(),
})

/** The `factory mark` verbs over HTTP; unbound (the OpenAPI document alone), the routes answer 503. */
export const markVerbRoutes = (marks: MarksVerbs | undefined) =>
  new Elysia({ prefix: '/v1' })
    .get(
      '/marks',
      ({ query, request }) => {
        if (!marks) return unwired()
        const issueId = query.issue === undefined ? undefined : issueRef(query.issue)
        if (issueId === null) return failure(404, `no Issue ${query.issue}`, 'not_found')
        if (issueId === undefined && callerOf(request) === 'agent') {
          return failure(422, 'a lead lists the marks of its Issue: give --issue', 'invalid_request')
        }
        return answer(
          marks.list({
            ...(query.repo === undefined ? {} : { repo: query.repo }),
            ...(issueId === undefined ? {} : { issueId }),
            ...(query.batch === undefined ? {} : { batch: query.batch }),
            ...(query.message === undefined ? {} : { threadMessage: query.message }),
            ...(query.state === undefined ? {} : { state: query.state }),
          }),
          (found) => MarkList.parse({ marks: found.map(markView) }),
        )
      },
      {
        query: MarkListQuery,
        response: { 200: MarkList, ...errorResponses(404, 422, 503) },
        detail: {
          operationId: 'mark.list',
          summary:
            'the marks the owner made on a running page, newest first; --state open (the default) is what is owed',
        },
      },
    )
    .get(
      '/marks/:id',
      ({ params }) => {
        if (!marks) return unwired()
        const n = numberOf(params.id)
        return n === null ? noMark(params.id) : answer(marks.show(n), (mark) => MarkView.parse(markView(mark)))
      },
      {
        params: Id,
        response: { 200: MarkView, ...errorResponses(404, 503) },
        detail: { operationId: 'mark.show', summary: 'one mark: his words, the element, its page, state and answer' },
      },
    )
    .post(
      '/marks/file',
      ({ body, request }) => {
        if (!marks) return unwired()
        const ns = body.marks?.split(',').map((text) => MarkRef.parse(text))
        return answer(marks.file({ batch: body.batch, ns, thread: threadOf(request) ?? undefined }), (filed) =>
          MarkFileReply.parse({ issue: filed.issue, marks: filed.marks.map(markId), filed: filed.filed }),
        )
      },
      {
        body: MarkFileBody,
        response: { 200: MarkFileReply, ...errorResponses(404, 409, 503) },
        detail: {
          operationId: 'mark.file',
          summary: "file one Issue of a batch's open marks, or of those --marks names; a repeat files nothing twice",
        },
      },
    )
    .post(
      '/marks/:id/reply',
      ({ params, body, request }) => {
        if (!marks) return unwired()
        const n = numberOf(params.id)
        if (n === null) return noMark(params.id)
        const { disposition, note, attempt = null } = body
        const thread = threadOf(request) ?? undefined
        return answer(marks.reply({ n, disposition, note, attempt, thread }), (mark) => MarkView.parse(markView(mark)))
      },
      {
        params: Id,
        body: MarkReplyBody,
        response: { 200: MarkView, ...errorResponses(404, 409, 422, 503) },
        detail: {
          operationId: 'mark.reply',
          summary:
            'answer a mark: applied, deferred or declined; the note says what is true now, and the page shows it',
        },
      },
    )
    .get(
      '/marks/holds',
      ({ query }) =>
        marks
          ? answer(marks.holder(query.repo), ({ hold, unreachable }) =>
              MarkHolderView.parse({ hold: hold && holdView(hold), unreachable }),
            )
          : unwired(),
      {
        query: ReleaseBody,
        response: { 200: MarkHolderView, ...errorResponses(422, 503) },
        detail: {
          operationId: 'mark.holder',
          summary: "a repo's live hold on marks and whether a note would reach its terminal",
          'x-cli': { hidden: true },
        },
      },
    )
    .post(
      '/marks/holds',
      ({ body }) => (marks ? answer(marks.hold(body), (hold) => MarkHoldView.parse(holdView(hold))) : unwired()),
      {
        body: HoldBody,
        response: { 200: MarkHoldView, ...errorResponses(422, 503) },
        detail: {
          operationId: 'mark.hold',
          summary:
            'a planning session takes the next batches of marks of a repo, where no chat takes them, for 12 hours, typed into its terminal',
        },
      },
    )
    .post(
      '/marks/holds/release',
      ({ body }) =>
        marks
          ? answer(marks.release(body.repo), (released) => MarkReleaseReply.parse({ repo: body.repo, released }))
          : unwired(),
      {
        body: ReleaseBody,
        response: { 200: MarkReleaseReply, ...errorResponses(503) },
        detail: { operationId: 'mark.release', summary: "end a repo's hold on marks: the next batch becomes an Issue" },
      },
    )
