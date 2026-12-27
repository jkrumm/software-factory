import {
  DeskPushReply,
  ErrandPushReply,
  type ErrandPushOutcome,
  ErrorBody,
  LOOP_NAMES,
  LoopList,
  LoopRunReply,
  type LoopName,
  type LoopView,
} from '@software-factory/contract'
import { Elysia } from 'elysia'
import * as z from 'zod'
import type { CheckpointResult } from '../app/checkpoints.ts'
import type { ErrandId } from '../domains/errands/errand.ts'
import { idOf } from '../kernel/ids.ts'
import { failed } from './checkpoints.ts'
import { errorResponses } from './errors.ts'

/** The loop runner as the routes see it. */
export interface LoopsApi {
  view(): LoopView[]
  runNow(name: LoopName): Promise<{ started: boolean; summary: string | null; error: string | null } | null>
  /** the desk pass now, as if the owner had just come back: every pending MacBook command is pushed. Answers at once; the dialogs follow. */
  pushDesk(): { started: boolean }
  /** his Run: one Errand's command as a dialog on the MacBook now (`app/errand-push.ts`) */
  pushErrand(id: ErrandId): Promise<CheckpointResult<ErrandPushOutcome>>
}

const Name = z.object({ name: z.string() })

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })

const isLoop = (name: string): name is LoopName => (LOOP_NAMES as readonly string[]).includes(name)

/**
 * The loops, shown, and one pass of one on demand: how the scenarios drive time, and how the owner asks the steward to look
 * now. Unbound (the OpenAPI document alone), the routes answer 503.
 */
export const loopRoutes = (loops: LoopsApi | undefined) =>
  new Elysia({ prefix: '/v1' })
    .get(
      '/loops',
      () =>
        loops
          ? Response.json(LoopList.parse({ loops: loops.view() }))
          : failure(503, 'the loops are not wired in this process', 'unavailable'),
      {
        response: { 200: LoopList, ...errorResponses(503) },
        detail: {
          operationId: 'loop.list',
          summary: 'every loop: its interval, what it ran, when it last ended ok, and the kicks the loop guard dropped',
        },
      },
    )
    .post(
      '/loops/:name/run',
      async ({ params }) => {
        if (!loops) return failure(503, 'the loops are not wired in this process', 'unavailable')
        if (!isLoop(params.name)) return failure(404, `no loop ${params.name}`, 'not_found')
        const ran = await loops.runNow(params.name)
        if (!ran) return failure(404, `no loop ${params.name}`, 'not_found')
        const loop = loops.view().find((view) => view.name === params.name)
        return Response.json(LoopRunReply.parse({ loop, ...ran }))
      },
      {
        params: Name,
        response: { 200: LoopRunReply, ...errorResponses(404, 503) },
        detail: {
          operationId: 'loop.run',
          summary: `one pass of one loop now (${LOOP_NAMES.join(', ')}); a pass already running is waited for, not started again`,
        },
      },
    )
    .post(
      '/errands/:id/push',
      async ({ params }) => {
        if (!loops) return failure(503, 'the loops are not wired in this process', 'unavailable')
        const id = idOf('errand', params.id)
        if (!id) return failure(404, `no Errand ${params.id}`, 'not_found')
        const pushed = await loops.pushErrand(id)
        return pushed.ok ? Response.json(ErrandPushReply.parse({ outcome: pushed.value })) : failed(pushed.error)
      },
      {
        params: z.object({ id: z.string() }),
        response: { 200: ErrandPushReply, ...errorResponses(400, 404, 409, 422, 503) },
        detail: {
          operationId: 'errand.push',
          summary:
            "the owner's Run: this Errand's stored command as a dialog on his MacBook now; answers shown, not_reached or locked at once, the dialog's answer closes the Errand",
        },
      },
    )
    .post(
      '/desk/push',
      () =>
        loops
          ? Response.json(DeskPushReply.parse(loops.pushDesk()))
          : failure(503, 'the loops are not wired in this process', 'unavailable'),
      {
        response: { 200: DeskPushReply, ...errorResponses(503) },
        detail: {
          operationId: 'desk.push',
          summary:
            'the owner\'s button "Push what waits to my MacBook": the desk pass now, as on his return, so every pending MacBook command is pushed, oldest first, one dialog at a time. Answers at once, the dialogs follow',
        },
      },
    )
