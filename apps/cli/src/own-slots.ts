import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import type { MakeCall } from '@software-factory/contract'
import { ProjectSteps } from '@software-factory/contract/project'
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
      z.object({
        make: z.string().optional(),
        remote: z.boolean().optional(),
        vars: z.array(z.string()).default([]),
      }),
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

/** The steps of the project at `root`, whole, as the factory reads them (`steps.defaults.image` included); throws where the file cannot be read. */
function projectSteps(root: string): z.output<typeof ProjectSteps>['steps'] {
  const file = z
    .object({ steps: ProjectSteps.nullish() })
    .parse(parse(readFileSync(join(root, 'project.yaml'), 'utf8')))
  return file.steps?.steps ?? {}
}

/**
 * Whether the tree at `root` says it can run a step natively (`native: true`). The server reads the rule from the main
 * checkout, so a branch cut before the repo declared it would run a Makefile without the sandbox's flags on the MacBook.
 * False where `project.yaml` is absent or cannot be read.
 */
export function declaresNative(root: string): boolean {
  try {
    return Object.values(projectSteps(root)).some((step) => step.native === true)
  } catch {
    return false
  }
}

export type MiniStep =
  | { kind: 'no' }
  | { kind: 'yes'; step: string; vars: string[]; carry: string[]; returns: string[] }
  /** `project.yaml` cannot be read, or the call could be one of several steps: `why` */
  | { kind: 'unread'; why: string }

/**
 * The declared step a call of a lead on another machine is, where its container cannot run it: one with a `dockerfile`
 * (no docker there) or `remote: false`. The step the name's last word says, else for a `make` call the one step of its
 * target. A command that is no `make` call is a step only by name. Variables are not judged here: the server refuses one
 * the step does not name, which beats running the step where it fails.
 */
export function miniStepOf(name: string | undefined, target: string | null, root: string): MiniStep {
  if (!existsSync(join(root, 'project.yaml'))) return { kind: 'no' }
  let steps: z.output<typeof ProjectSteps>['steps']
  try {
    steps = projectSteps(root)
  } catch (error) {
    return { kind: 'unread', why: (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '' }
  }
  const label = name?.split(' ').at(-1) ?? ''
  const runs = (step: string): boolean => target === null || (steps[step]?.make ?? step) === target
  const named = Object.hasOwn(steps, label) && runs(label) ? [label] : undefined
  const matching = named ?? (target === null ? [] : Object.keys(steps).filter(runs))
  const needsMini = matching.filter((key) => steps[key]?.dockerfile !== undefined || steps[key]?.remote === false)
  const [only, ...others] = needsMini
  if (only === undefined) return { kind: 'no' }
  if (others.length)
    return { kind: 'unread', why: `make ${target} is run by the steps ${needsMini.join(', ')}: name one with --name` }
  const { vars = [], carry = [], returns = [] } = steps[only] ?? {}
  return { kind: 'yes', step: only, vars, carry, returns }
}

/**
 * The word a recipe types on its inner `make` (Makefile `test-scenarios`, `e2e`) to say it holds a slot. No step names it
 * in `vars`, and whoever runs the step elsewhere sets it itself, so it neither stops a relay nor is sent.
 */
export const SLOT_HELD_VAR = 'FACTORY_SLOT_ACTIVE'

/**
 * The declared `remote: true` step a command of a lead on another machine is, where the mini can run exactly it: `make` of
 * the step's own target with its declared `vars` only, and no `dockerfile` (such a step goes to the mini anyway). Null:
 * anything else, which stays in the container.
 */
export function relayStepOf(
  name: string,
  make: { args: readonly string[]; env: Readonly<Record<string, string>> },
  root: string,
): Extract<MiniStep, { kind: 'yes' }> | null {
  let steps: z.output<typeof ProjectSteps>['steps']
  try {
    steps = projectSteps(root)
  } catch {
    return null
  }
  const assigned = make.args.flatMap((word) => /^([A-Za-z_]\w*)=/.exec(word)?.[1] ?? [])
  const targets = make.args.filter((word) => !/^[A-Za-z_]\w*=/.test(word))
  const [target] = targets
  if (target === undefined || targets.length !== 1) return null
  const runs = (step: string): boolean => (steps[step]?.make ?? step) === target
  const label = name.split(' ').at(-1) ?? ''
  const matching = Object.hasOwn(steps, label) && runs(label) ? [label] : Object.keys(steps).filter(runs)
  const [only, ...others] = matching
  if (only === undefined || others.length > 0) return null
  const step = steps[only]
  if (step?.remote !== true || step.dockerfile !== undefined) return null
  const { vars = [], carry, returns = [] } = step
  const typed = [...assigned, ...Object.keys(make.env)].filter((variable) => variable !== SLOT_HELD_VAR)
  if (!typed.every((variable) => vars.includes(variable))) return null
  return { kind: 'yes', step: only, vars, carry, returns }
}

/**
 * The `make` calls of the steps that run off the mini in an image of the repo's own (`dockerfile`), for a command that could
 * not start in the factory's image (no Docker, no browser). The command's own target is listed too: a call with a variable
 * its step does not declare is not that step. Empty where `project.yaml` is absent or cannot be read: it only words a hint.
 */
export function ownImageCalls(root: string): string[] {
  let steps: z.output<typeof ProjectSteps>['steps']
  try {
    steps = projectSteps(root)
  } catch {
    return []
  }
  const targets = new Set(
    Object.entries(steps)
      .filter(([, step]) => step.dockerfile !== undefined && step.remote !== false)
      .map(([name, step]) => step.make ?? name),
  )
  return [...targets].map((target) => `make ${target}`)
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
