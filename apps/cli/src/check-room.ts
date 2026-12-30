import { parseArgs } from 'node:util'
import { send } from '@software-factory/client'
import { CheckRoomAnswer, ErrorBody } from '@software-factory/contract'
import { credentialOf } from './credentials.ts'
import { endpointOf } from './endpoint.ts'
import { EXIT, FactoryError, kindForStatus, usage } from './exit.ts'
import type { Io } from './operation.ts'

const USAGE = 'factory lead check-room --host <name> [--format json|plain]'
/** Past the server's own limit on the container's run. */
const TIMEOUT_MS = 60 * 60_000

/** One line per probe; exit 1 when any is red. */
export async function checkRoomVerb(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: { host: { type: 'string' }, format: { type: 'string' } },
    strict: true,
  })
  if (!values.host) throw usage('lead check-room takes --host', USAGE)
  const { base, unix } = endpointOf(io.env)
  const sent = await send({
    base,
    unix,
    method: 'POST',
    path: `/v1/lead-hosts/${encodeURIComponent(values.host)}/check`,
    token: (await credentialOf(io.env)).token,
    timeoutMs: TIMEOUT_MS,
  })
  if (!sent.reached) throw new FactoryError('network', `no answer from the server: ${sent.reason}`)
  if (sent.status !== 200) {
    const said = ErrorBody.safeParse(sent.json)
    throw new FactoryError(kindForStatus(sent.status), said.success ? said.data.error : `HTTP ${sent.status}`)
  }
  const answer = CheckRoomAnswer.safeParse(sent.json)
  if (!answer.success) throw new FactoryError('contract_mismatch', 'the answer does not match the contract')
  if (values.format === 'json') io.out(`${JSON.stringify(answer.data)}\n`)
  else {
    for (const probe of answer.data.probes) {
      io.out(probe.ok ? `ok   ${probe.name}\n` : `RED  ${probe.name}: ${probe.said.replace(/\s*\n\s*/g, ' / ')}\n`)
    }
  }
  return answer.data.ok ? EXIT.ok : EXIT.general
}
