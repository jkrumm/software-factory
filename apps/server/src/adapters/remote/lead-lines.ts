/**
 * The lines of the leads on lead hosts (`docs/plan/lh/plan.md` "Layout"): the attempt's socket on the mini and the
 * forward that makes it `api.sock` in the folder its container mounts. The socket stands while the host is away; the
 * forward needs the host's home and is asked for again until it stands.
 */
import { join } from 'node:path'
import type { LeadLines, RemoteAttempt } from '../../domains/leads/ports.ts'
import type { HostLinks } from '../../kernel/host-link.ts'
import { issueNumber } from '../../kernel/ids.ts'
import { LEAD_HOST_PATHS, LEAD_HOST_ROOT, LEAD_SOCKET_FILE, leadKey } from '../../kernel/lead-layout.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { shq } from './trim.ts'

const HOST_TIMEOUT_MS = 15_000

interface Line {
  host: string
  socket: { path: string; stop(): Promise<void> }
  forwarded: boolean
}

export function leadLines(options: {
  /** where the sockets lie on the mini */
  dir: string
  links: HostLinks
  /** binds the attempt's socket at the path */
  listen: (lead: RemoteAttempt, path: string) => Promise<{ path: string; stop(): Promise<void> }>
}): LeadLines & { stop(): Promise<void> } {
  const lines = new Map<string, Line>()
  const complained = new Set<string>()
  let turn: Promise<unknown> = Promise.resolve()
  /** One change at a time: a start beside a pass would bind one socket twice. */
  function inTurn<T>(act: () => Promise<T>): Promise<T> {
    const next = turn.then(act)
    turn = next.catch(() => {})
    return next
  }
  const keyOf = (lead: Pick<RemoteAttempt, 'issueId' | 'attempt'>) => leadKey(issueNumber(lead.issueId), lead.attempt)

  async function onHost(host: string, script: string): Promise<Result<string>> {
    const link = options.links(host)
    if (!link) return err(portError('gone', `there is no link to lead host ${host}`))
    const ran = await link.run(
      ['sh', '-c', `set -e; umask 077; cd "$HOME"/${LEAD_HOST_ROOT}; ${script}`],
      HOST_TIMEOUT_MS,
    )
    if (!ran.ok) return ran
    if (ran.value.exit === 0) return ok(ran.value.stdout.trim())
    return err(
      portError('gone', `lead host ${host} failed (exit ${ran.value.exit}): ${ran.value.stderr.trim().slice(0, 300)}`),
    )
  }

  async function open(lead: RemoteAttempt): Promise<Result<void>> {
    const key = keyOf(lead)
    let line = lines.get(key)
    if (!line) {
      try {
        const socket = await options.listen(lead, join(options.dir, `${key}.sock`))
        line = { host: lead.host, socket, forwarded: false }
      } catch (error) {
        return err(portError('gone', `the socket of lead ${key} did not open: ${String(error)}`))
      }
      lines.set(key, line)
    }
    if (line.forwarded) return ok(undefined)
    const folder = LEAD_HOST_PATHS.sock(key)
    const at = await onHost(lead.host, `mkdir -p ${shq(folder)}; cd ${shq(folder)}; pwd`)
    if (!at.ok) return at
    const link = options.links(lead.host)
    if (!link) return err(portError('gone', `there is no link to lead host ${lead.host}`))
    const opened = await link.addForward(key, `${at.value}/${LEAD_SOCKET_FILE}`, line.socket.path)
    if (opened.ok) line.forwarded = true
    return opened
  }

  async function shut(key: string, line: Line): Promise<void> {
    lines.delete(key)
    complained.delete(key)
    // a link that is down drops the wish all the same
    await options.links(line.host)?.dropForward(key)
    await line.socket.stop()
  }

  return {
    open: (lead) => inTurn(() => open(lead)),
    keep: (live) =>
      inTurn(async () => {
        const wanted = new Set(live.map(keyOf))
        for (const [key, line] of lines) if (!wanted.has(key)) await shut(key, line)
        const said: string[] = []
        for (const lead of live) {
          const key = keyOf(lead)
          const opened = await open(lead)
          if (opened.ok) complained.delete(key)
          else if (!complained.has(key)) {
            complained.add(key)
            said.push(`the line of lead ${key} on ${lead.host} is not open: ${opened.error.detail}`)
          }
        }
        return said
      }),
    close: (lead) =>
      inTurn(async () => {
        const key = keyOf(lead)
        const line = lines.get(key)
        if (line) await shut(key, line)
        const removed = await onHost(lead.host, `rm -rf ${shq(LEAD_HOST_PATHS.sock(key))}`)
        return removed.ok ? ok(undefined) : removed
      }),
    stop: () =>
      inTurn(async () => {
        await Promise.all([...lines.values()].map((line) => line.socket.stop()))
        lines.clear()
      }),
  }
}
