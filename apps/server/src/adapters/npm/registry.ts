import { z } from 'zod'
import type { PackageRegistry } from '../../domains/planning/gates.ts'
import { err, ok, portError } from '../../kernel/result.ts'

const REGISTRY = 'https://registry.npmjs.org'
const TIMEOUT_MS = 10_000

/** The full metadata document: the abbreviated one carries no publish times. `time` keeps unpublished versions, `versions` does not. */
const Metadata = z.object({ versions: z.record(z.string(), z.unknown()), time: z.record(z.string(), z.unknown()) })

/** The npm registry's public metadata of one package, with no credentials. */
export function npmRegistry(deps: { fetch?: typeof fetch; timeoutMs?: number } = {}): PackageRegistry {
  const doFetch = deps.fetch ?? fetch
  const timeoutMs = deps.timeoutMs ?? TIMEOUT_MS
  return {
    async versions(name) {
      try {
        const response = await doFetch(`${REGISTRY}/${name.replace('/', '%2F')}`, {
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!response.ok) {
          await response.body?.cancel()
          const kind = response.status === 404 ? 'gone' : 'refused'
          return err(portError(kind, `the npm registry answered ${response.status} for ${name}`))
        }
        const parsed = Metadata.safeParse(await response.json())
        if (!parsed.success)
          return err(portError('unreadable', `the npm metadata of ${name} has no versions and times`))
        const { versions, time } = parsed.data
        return ok(
          Object.keys(versions).flatMap((version) => {
            const at = time[version]
            const publishedAt = new Date(typeof at === 'string' ? at : Number.NaN)
            // a version with no publish time has no age: it is left out rather than guessed
            return Number.isNaN(publishedAt.getTime()) ? [] : [{ version, publishedAt }]
          }),
        )
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError')
          return err(portError('timeout', `the npm registry did not answer for ${name} in ${timeoutMs / 1000} s`))
        const why = error instanceof Error ? error.message : String(error)
        return err(portError('unreadable', `the npm registry could not be read for ${name}: ${why}`))
      }
    },
  }
}
