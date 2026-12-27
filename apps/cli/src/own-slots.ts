import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import type { MakeCall } from '@software-factory/contract'
import { z } from 'zod'

/** The two keys of `checks:` read here; the schema of the file holds the rest (`factory project check`). */
const Declared = z.object({
  checks: z
    .object({ fast: z.string(), full: z.string().default('make check'), ownSlots: z.boolean().default(false) })
    .nullish(),
})

/** The keys of a step read here; `steps.defaults` is no step and has no `remote`. */
const DeclaredSteps = z.object({
  steps: z
    .record(
      z.string(),
      z.object({ make: z.string().optional(), remote: z.boolean().optional(), vars: z.array(z.string()).default([]) }),
    )
    .nullish(),
})

/**
 * Whether the call is a step the project declares `remote: true`, read as the server's `declaredMakeStep` reads it: the
 * step the name's last word says, unless the `make` call runs another, else the one step whose target and `vars` the
 * `make` call fits. False where `project.yaml` is absent or cannot be read: it only words a notice.
 */
export function declaredRemote(name: string, make: MakeCall | null, root: string): boolean {
  let steps: NonNullable<z.output<typeof DeclaredSteps>['steps']>
  try {
    steps = DeclaredSteps.parse(parse(readFileSync(join(root, 'project.yaml'), 'utf8'))).steps ?? {}
  } catch {
    return false
  }
  const label = name.split(' ').at(-1) ?? ''
  const fits = ([step, declared]: [string, (typeof steps)[string]]): boolean =>
    make === null
      ? step === label
      : (declared.make ?? step) === make.target && make.vars.every((variable) => declared.vars.includes(variable))
  const matching = Object.entries(steps).filter(fits)
  const labelled = matching.find(([step]) => step === label)
  const [, declared] = labelled ?? (matching.length === 1 ? (matching[0] ?? []) : [])
  return declared?.remote === true
}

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
