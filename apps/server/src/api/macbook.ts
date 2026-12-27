import { ErrorBody, MacbookModeBody, MacbookModeModel } from '@software-factory/contract'
import { Elysia } from 'elysia'
import type { MacbookModes } from '../app/macbook-mode.ts'
import { ownerActorOf } from './auth.ts'
import { errorResponses } from './errors.ts'

const failure = (status: number, error: string, code: string): Response =>
  Response.json(ErrorBody.parse({ error, code }), { status })
const unwired = (): Response => failure(503, 'no MacBook is set as a step host', 'unavailable')

/**
 * The MacBook's runner mode as the Machines room reads and switches it: `runner-mode` over the probe's ssh. The CLI has no
 * verb for it (the switch is a command on the MacBook), so the routes are hidden from the generator.
 */
export const macbookRoutes = (modes: MacbookModes | undefined) =>
  new Elysia({ prefix: '/v1/machines/macbook' })
    .get('/mode', async () => (modes ? Response.json(MacbookModeModel.parse(await modes.status())) : unwired()), {
      response: { 200: MacbookModeModel, ...errorResponses(503) },
      detail: {
        operationId: 'machines.macbook-mode',
        summary: "what the MacBook's runner mode says now, or since when it has not answered",
        'x-cli': { hidden: true },
      },
    })
    .post(
      '/mode',
      async ({ body, request }) => {
        if (!modes) return unwired()
        const done = await modes.set(body.mode, ownerActorOf(request))
        if (done.ok) return Response.json(MacbookModeModel.parse(done.value))
        return failure(503, done.error.detail, 'unavailable')
      },
      {
        body: MacbookModeBody,
        response: { 200: MacbookModeModel, ...errorResponses(400, 503) },
        detail: {
          operationId: 'machines.macbook-mode-set',
          summary: "switch the MacBook's runner mode (on, auto, off) and answer what its status says after",
          'x-cli': { hidden: true },
        },
      },
    )
