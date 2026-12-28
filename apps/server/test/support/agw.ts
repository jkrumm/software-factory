import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgwPort, AgwResult } from '../../src/kernel/agw.ts'
import type { Key } from '../../src/kernel/keys.ts'
import { err, portError } from '../../src/kernel/result.ts'
import type { WorkflowName, WorkflowRequest } from '../../src/kernel/workflows.ts'

/** What a test answers one workflow with. */
export type Handler<N extends WorkflowName> = (
  request: WorkflowRequest<N>,
  key: Key,
) => AgwResult<N> | Promise<AgwResult<N>>

/**
 * The one fake agw port: each workflow the test scripts is answered by its handler, any other is a failed call (`gone`),
 * so a test never reaches a workflow it did not mean to.
 */
export function fakeAgw(handlers: { [N in WorkflowName]?: Handler<N> }): AgwPort {
  return {
    run: async (name, request, key) => {
      const handler = handlers[name]
      if (!handler) return err(portError('gone', `no fake answer for ${name}`))
      return handler(request, key)
    },
  }
}

/**
 * A stand-in for the `agw` program that keeps its keys as the real one does: a new key starts a run (counted), the same key
 * with the same input answers that run, and with another input it is refused as agw refuses it (exit 5, a notice line before the
 * error line). `agw run wait` answers the run, after `pendingWaits` waits that say it is still running.
 */
export async function keyedAgw(input: { answer: unknown; pendingWaits?: number }) {
  const dir = await mkdtemp(join(tmpdir(), 'keyed-agw-'))
  const bin = join(dir, 'agw')
  await writeFile(join(dir, 'answer'), JSON.stringify({ runId: 'run-1', status: 'done', output: input.answer }))
  await writeFile(join(dir, 'runs'), '')
  await writeFile(join(dir, 'waits'), '')
  await writeFile(
    bin,
    `#!/bin/sh
cd '${dir}' || exit 1
if [ "$1" = run ]; then
  echo "$3" >> waits
  if [ "$(wc -l < waits)" -le ${input.pendingWaits ?? 0} ]; then echo "{\\"runId\\":\\"$3\\",\\"status\\":\\"running\\"}"; exit 10; fi
  cat answer; exit 0
fi
held="input-$(printf %s "$5" | tr -c 'A-Za-z0-9' _)"
cat > sent
if [ ! -f "$held" ]; then mv sent "$held"; echo "$5" >> runs; cat answer; exit 0; fi
if cmp -s sent "$held"; then cat answer; exit 0; fi
echo '{"notice":{"kind":"contract","message":"refreshed"}}' >&2
echo '{"error":{"kind":"conflict","code":"CONFLICT","message":"idempotency key was already used for a different input","hint":"","details":{"runId":"run-1"}}}' >&2
exit 5
`,
  )
  await chmod(bin, 0o755)
  const lines = async (name: string) => (await readFile(join(dir, name), 'utf8')).split('\n').filter(Boolean)
  return { bin, runs: () => lines('runs'), waits: () => lines('waits') }
}
