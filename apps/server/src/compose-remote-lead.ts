import { type HookHandlers, listenOnSocket, type SocketListener } from './adapters/socket/listener.ts'
import { asRemoteLead, type RemoteLead } from './api/remote-lead.ts'
import { leadKey } from './domains/leads/names.ts'
import type { Result } from './kernel/result.ts'

/** The calls that judge or hand on what the lead pushed: the mini must hold it first. */
const READS_BRANCH = /^\/(?:v1\/)?issues\/[^/]+\/(?:ship|hand-over)$/

/**
 * Opens the socket a lead on another machine calls the mini over, one per attempt; `stop` closes it and removes the file.
 * A call is the lead's by the socket it arrives on (`api/remote-lead.ts`, `REMOTE_LEAD` in `api/policy.ts`).
 */
export const openRemoteLeadSocket = (options: {
  path: string
  lead: RemoteLead
  app: { handle(request: Request): Response | Promise<Response> }
  hooks: HookHandlers
  /** brings the attempt's branch from its host, before a ship or a hand-over */
  fetchBranch: () => Promise<Result<unknown>>
}): Promise<SocketListener> =>
  listenOnSocket(options.path, options.hooks, {
    session: leadKey(options.lead.issue, options.lead.attempt),
    api: async (request) => {
      if (request.method === 'POST' && READS_BRANCH.test(new URL(request.url).pathname)) {
        const fetched = await options.fetchBranch()
        if (!fetched.ok) {
          const error = `your branch could not be fetched from your host: ${fetched.error.detail}. Run it again.`
          return Response.json({ error, code: 'unavailable' }, { status: 503 })
        }
      }
      return options.app.handle(asRemoteLead(request, options.lead))
    },
  })
