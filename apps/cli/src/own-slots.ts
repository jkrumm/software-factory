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
 * Whether the call is a step the project declares `remote: true`, in the order of the server's `declaredMakeStep`: the
 * step the name's last word says, where the `make` call runs it, else the one step of its target, if the `vars` fit;
 * else still the named step, never one whose target is another. False where `project.yaml` is absent or cannot be read:
 * it only words a notice.
 */
export function declaredRemote(name: string, make: MakeCall | null, root: string): boolean {
  let steps: NonNullable<z.output<typeof DeclaredSteps>['steps']>
  try {
    steps = DeclaredSteps.parse(parse(readFileSync(join(root, 'project.yaml'), 'utf8'))).steps ?? {}
  } catch {
    return false
  }
  // an unnamed run is called `make <targets>`, which the server reads as naming no step
  const label = name.startsWith('make ') ? '' : (name.split(' ').at(-1) ?? '')
  if (make === null) return steps[label]?.remote === true
  const runs = (step: string): boolean => (steps[step]?.make ?? step) === make.target
  const named = Object.hasOwn(steps, label) && runs(label) ? label : undefined
  const [only, ...others] = named === undefined ? Object.keys(steps).filter(runs) : [named]
  const vars = only === undefined ? [] : (steps[only]?.vars ?? [])
  if (only !== undefined && others.length === 0 && make.vars.every((variable) => vars.includes(variable)))
    return steps[only]?.remote === true
  return named !== undefined && steps[named]?.remote === true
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
