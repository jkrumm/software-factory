/**
 * The requests of leads on other machines as files: `<dir>/<issue>-<attempt>-<kind>/` holds `request.json`, the command's
 * output (`log`) and its exit code (`exit`), so a restarted server finds them again.
 */
import { appendFile, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import type { LeadRequestFiles, LeadRequestRecord } from '../../domains/leads/ports.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'

const Step = z.object({
  name: z.string(),
  vars: z.record(z.string(), z.string()),
  tree: z.string(),
  returns: z.array(z.string()),
})

const Stored = z.object({
  id: z.string(),
  kind: z.enum(['land', 'deploy', 'step', 'verify']),
  flags: z.array(z.string()),
  head: z.string().nullable(),
  // a record a server before the step requests wrote holds none
  step: Step.nullable().default(null),
  checkout: z.object({
    host: z.string(),
    repo: z.string(),
    issue: z.number(),
    attempt: z.number(),
    branch: z.string(),
  }),
  startedAt: z.string(),
  settled: z.boolean(),
  notice: z.string().nullable(),
  written: z.object({ ref: z.string(), sha: z.string() }).nullable(),
  tries: z.number(),
  retryAt: z.string().nullable(),
})

const missing = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT'

async function guarded<T>(what: string, step: () => Promise<T>): Promise<Result<T>> {
  try {
    return ok(await step())
  } catch (error) {
    return err(portError('gone', `${what}: ${error instanceof Error ? error.message : String(error)}`))
  }
}

export function leadRequestFiles(dir: string): LeadRequestFiles {
  const at = (key: string, file: string) => join(dir, key, file)
  /** null: no such file. */
  const textOf = async (path: string): Promise<string | null> => {
    try {
      return await Bun.file(path).text()
    } catch (error) {
      if (missing(error)) return null
      throw error
    }
  }
  const replace = async (path: string, text: string) => {
    await writeFile(`${path}.tmp`, text)
    await rename(`${path}.tmp`, path)
  }

  return {
    keys: () =>
      guarded('the lead requests cannot be listed', async () => {
        try {
          return await readdir(dir)
        } catch (error) {
          if (missing(error)) return []
          throw error
        }
      }),
    read: (key) =>
      guarded<LeadRequestRecord | null>(`the request ${key} cannot be read`, async () => {
        const text = await textOf(at(key, 'request.json'))
        return text === null ? null : Stored.parse(JSON.parse(text))
      }),
    write: (key, record) =>
      guarded(`the request ${key} cannot be written`, async () => {
        await mkdir(join(dir, key), { recursive: true, mode: 0o700 })
        await replace(at(key, 'request.json'), JSON.stringify(record))
      }),
    clear: (key) =>
      guarded(`the request ${key} cannot be cleared`, async () => {
        await mkdir(join(dir, key), { recursive: true, mode: 0o700 })
        await rm(at(key, 'log'), { force: true })
        await rm(at(key, 'exit'), { force: true })
      }),
    paths: (key) => ({ log: at(key, 'log'), exit: at(key, 'exit') }),
    exit: (key) =>
      guarded(`the exit code of ${key} cannot be read`, async () => {
        const text = await textOf(at(key, 'exit'))
        if (text === null) return null
        const code = Number.parseInt(text, 10)
        if (!Number.isInteger(code)) throw new Error('it holds no number')
        return code
      }),
    giveUp: (key, line, code) =>
      guarded(`the request ${key} cannot be ended`, async () => {
        await appendFile(at(key, 'log'), line)
        await replace(at(key, 'exit'), `${code}\n`)
      }),
    output: (key, offset, max) =>
      guarded(`the output of ${key} cannot be read`, async () => {
        let file
        try {
          file = await open(at(key, 'log'), 'r')
        } catch (error) {
          if (missing(error)) return { data: new Uint8Array(), size: 0 }
          throw error
        }
        try {
          const { size } = await file.stat()
          const data = new Uint8Array(Math.max(0, Math.min(max, size - offset)))
          const { bytesRead } = await file.read(data, 0, data.length, offset)
          return { data: data.subarray(0, bytesRead), size }
        } finally {
          await file.close()
        }
      }),
  }
}
