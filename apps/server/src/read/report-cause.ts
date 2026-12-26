import { type Attrs, errorAttrs, reportLine } from '../kernel/telemetry.ts'

/** The causes this process has said: a read that fails on every poll says it once. */
const said = new Set<string>()

/**
 * Says why a figure was not read, once a process for each place and error code; the caller answers as it did before.
 * `place` names the read in one word.
 */
export function reportCauseOnce(place: string, error: unknown, attrs: Attrs = {}): void {
  const cause = errorAttrs(error)
  const code = cause['error.code'] ?? cause['error.type']
  const key = `${place} ${code}`
  if (said.has(key)) return
  said.add(key)
  const limit = attrs['limit.ms'] === undefined ? '' : `, limit ${attrs['limit.ms']} ms`
  const message = error instanceof Error ? error.message : String(error)
  reportLine('warn', `the ${place} read is not measured (${code}${limit}): ${message}`, 'read.not_measured', {
    ref: place,
    ...cause,
    ...attrs,
  })
}

/** Tests only: a cause said before is said again. */
export function forgetCauses(): void {
  said.clear()
}
