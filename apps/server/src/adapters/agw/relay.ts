import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import type { JobFile, RelayAgw } from '../../domains/leads/relay.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { childEnv, runProcess } from '../process.ts'

/** A hang guard, not a budget: the verbs relayed are agw's own host commands and waits that end by themselves. */
const RELAY_TIMEOUT_MS = 30 * 60_000
/** `timeout`'s own exit code */
const TIMED_OUT_EXIT = 124

/** Written into a job dir at prepare: whose lead may submit, dispose and cancel the job. */
const MARKER = 'factory-relay.json'
const Marker = z.object({ issue: z.number().int() })

const unreadable = (what: string, error: unknown) =>
  err(portError('unreadable', `${what}: ${error instanceof Error ? error.message : String(error)}`))

export function relayAgwAdapter(options: { bin: string }): RelayAgw {
  return {
    async run({ argv, cwd, stdin }) {
      try {
        const out = await runProcess([options.bin, ...argv], RELAY_TIMEOUT_MS, {
          env: childEnv(),
          cwd,
          stderr: 'capture',
          ...(stdin === undefined ? {} : { input: stdin }),
        })
        return out.timedOut
          ? ok({ exit: TIMED_OUT_EXIT, stdout: out.stdout, stderr: 'factory relay: agw did not end in time\n' })
          : ok({ exit: out.exitCode, stdout: out.stdout, stderr: out.stderr })
      } catch (error) {
        return err(portError('gone', `agw did not start: ${error instanceof Error ? error.message : String(error)}`))
      }
    },

    async take(jobDir, issue): Promise<Result<JobFile[]>> {
      try {
        await writeFile(join(jobDir, MARKER), JSON.stringify({ issue }))
        const files: JobFile[] = []
        // the job dir is flat but for tree/, the only folder of it
        for (const entry of await readdir(jobDir, { withFileTypes: true })) {
          if (!entry.isFile() || entry.name === MARKER) continue
          files.push({ path: entry.name, base64: (await readFile(join(jobDir, entry.name))).toString('base64') })
        }
        return ok(files)
      } catch (error) {
        return unreadable('the job dir', error)
      }
    },

    async preparedBy(jobDir) {
      try {
        return ok(Marker.parse(JSON.parse(await readFile(join(jobDir, MARKER), 'utf8'))).issue)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ok(null)
        return unreadable('the job marker', error)
      }
    },
  }
}
