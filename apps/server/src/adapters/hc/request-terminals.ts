/**
 * The herdr-core terminals a lead's land and deploy requests run in, found again by the label `factory.request`: the core
 * runs them, so a server restart ends none. A finished one of the key is taken away before the next starts.
 */
import * as z from 'zod'
import type { RequestTerminals } from '../../domains/leads/ports.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { CannotExecute } from '../process.ts'
import { HcClient, HcError } from './client.ts'
import { terminalName } from './terminals.ts'

const LABEL = 'factory.request'
const TIMEOUT_MS = 30_000

const List = z.object({ terminals: z.array(z.object({ address: z.string(), state: z.string() }).loose()) }).loose()
const Any = z.object({}).loose()

export function hcRequestTerminals(options: { bin: string; session?: string }): RequestTerminals {
  const hc = new HcClient(options)
  const list = (key: string) => hc.call('terminal.list', { all: true, labels: { [LABEL]: key } }, List, TIMEOUT_MS)

  async function answered<T>(step: () => Promise<T>): Promise<Result<T>> {
    try {
      return ok(await step())
    } catch (error) {
      if (error instanceof HcError) return err(portError(error.refusal ? 'refused' : 'timeout', error.message))
      if (error instanceof CannotExecute) return err(portError('gone', error.message))
      throw error
    }
  }

  return {
    run: ({ key, argv, cwd, env }) =>
      answered(async () => {
        for (const old of (await list(key)).terminals) {
          if (old.state !== 'live') await hc.call('terminal.rm', { terminal: old.address }, Any, TIMEOUT_MS)
        }
        const params = { argv, cwd, env, labels: { [LABEL]: key }, no_parent: true, name: terminalName(key) }
        await hc.call('terminal.run', params, Any, TIMEOUT_MS)
      }),
    live: (key) => answered(async () => (await list(key)).terminals.some((terminal) => terminal.state === 'live')),
  }
}
