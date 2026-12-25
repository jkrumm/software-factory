import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'

/** The two keys of `checks:` read here; the schema of the file holds the rest (`factory project check`). */
const Declared = z.object({
  checks: z
    .object({ fast: z.string(), full: z.string().default('make check'), ownSlots: z.boolean().default(false) })
    .optional(),
})

export type OwnSlots = { kind: 'no' } | { kind: 'yes' } | { kind: 'unread'; why: string }

/**
 * Whether the command is the project's own `fast` or `full` check, variables aside, and the project says that check takes
 * its own test slots (`checks.ownSlots`). Read from `project.yaml` in the caller's directory, so it is the branch's word
 * about the branch's Makefile. A directory without the file says no.
 */
export function ownSlotsCheck(command: readonly string[], cwd: string | undefined): OwnSlots {
  const path = cwd === undefined ? undefined : join(cwd, 'project.yaml')
  if (path === undefined || !existsSync(path)) return { kind: 'no' }
  let checks: z.output<typeof Declared>['checks']
  try {
    checks = Declared.parse(parse(readFileSync(path, 'utf8'))).checks
  } catch (error) {
    return { kind: 'unread', why: (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '' }
  }
  if (!checks?.ownSlots) return { kind: 'no' }
  const typed = command.filter((word) => !/^[A-Za-z_]\w*=/.test(word)).join(' ')
  return typed === checks.fast || typed === checks.full ? { kind: 'yes' } : { kind: 'no' }
}
