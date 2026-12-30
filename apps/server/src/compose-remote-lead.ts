import { type HookHandlers, listenOnSocket, type SocketListener } from './adapters/socket/listener.ts'
import { asRemoteLead, type RemoteLead } from './api/remote-lead.ts'
import { leadKey } from './domains/leads/names.ts'

/**
 * Opens the socket a lead on another machine calls the mini over, one per attempt; `stop` closes it and removes the file.
 * A call is the lead's by the socket it arrives on (`api/remote-lead.ts`, `REMOTE_LEAD` in `api/policy.ts`).
 */
export const openRemoteLeadSocket = (options: {
  path: string
  lead: RemoteLead
  app: { handle(request: Request): Response | Promise<Response> }
  hooks: HookHandlers
}): Promise<SocketListener> =>
  listenOnSocket(options.path, options.hooks, {
    session: leadKey(options.lead.issue, options.lead.attempt),
    api: async (request) => options.app.handle(asRemoteLead(request, options.lead)),
  })
