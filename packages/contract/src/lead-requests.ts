/**
 * The four requests a lead on another machine sends the mini, which runs them: `factory land` and `make verify` in the
 * attempt's twin, the project's `make deploy` from its main checkout and a declared check step in the attempt's step twin.
 * The server builds every command line: from here come land's own flags, verify's target names and, of a step, its name and
 * the values of its declared variables.
 */
import * as z from 'zod'
import { STEP_VAR } from './capacity.ts'
import { REPO_NAME } from './quality.ts'

/**
 * The branch of one attempt's lead: the mini fetches and lands this one alone, and a lead's own CLI refuses a land from
 * any other.
 */
export const attemptBranch = (issue: number, attempt: number): string => `factory/${issue}-${attempt}`

export const LEAD_REQUEST_KINDS = ['land', 'deploy', 'step', 'verify'] as const
export const LeadRequestKind = z.enum(LEAD_REQUEST_KINDS)
export type LeadRequestKind = z.infer<typeof LeadRequestKind>

const ObjectId = z.string().regex(/^[0-9a-f]{40,64}$/)

/** The flags of `factory slot run` a step request may carry. */
export const STEP_REQUEST_FLAGS = ['--again', '--confirm', '--off-mini', '--relayed'] as const

/** A declared step as a lead asks for it: what it is called and what it sees, never the command. */
export const LeadStepRequest = z.strictObject({
  name: z.string().max(100),
  /** values of the step's declared `vars` */
  vars: z.record(z.string().max(100).regex(STEP_VAR), z.string().max(4000)),
  /** the snapshot of the lead's worktree, pushed to the out repo as `refs/factory/steps/<issue>-<attempt>` */
  sha: ObjectId,
  /** its tree: the same step on the same tree attaches to the run */
  tree: ObjectId,
})
export type LeadStepRequest = z.infer<typeof LeadStepRequest>

export const LeadRequestBody = z
  .strictObject({
    kind: LeadRequestKind,
    flags: z.array(z.string().max(2000)).max(20),
    /** the project a `deploy-lock` named: any but the lead's own is refused */
    project: z.string().max(200).optional(),
    step: LeadStepRequest.optional(),
    /** of a verify: the commit of the lead's checkout; a run of any other commit does not answer for it */
    head: ObjectId.optional(),
  })
  .meta({ id: 'LeadRequestBody' })
export type LeadRequestBody = z.infer<typeof LeadRequestBody>

export const LeadRequestAnswer = z
  .object({
    id: z.string(),
    kind: LeadRequestKind,
    /** one of this kind was running already: nothing was started */
    attached: z.boolean(),
    flags: z.array(z.string()),
    /** the commit the twin stood at when the command started; null for a deploy and a step */
    head: z.string().nullable(),
    /** of a step: the paths its files come back under (`returns` of the default branch's `project.yaml`) */
    returns: z.array(z.string()).optional(),
  })
  .meta({ id: 'LeadRequestAnswer' })
export type LeadRequestAnswer = z.infer<typeof LeadRequestAnswer>

export const LeadRequestLog = z
  .object({
    /** the output from the asked offset, base64: its bytes as the command wrote them */
    data: z.string(),
    next: z.number().int().min(0),
    /** false once the command ended, the mini wrote its branches or files and all output is read */
    running: z.boolean(),
    exit: z.number().int().nullable(),
    /** what the mini could not do after the command ended */
    notice: z.string().nullable(),
    /** where the hub holds the branch after a land, or the files of a step, and the commit; null: none came back */
    written: z.object({ ref: z.string(), sha: z.string() }).nullable(),
  })
  .meta({ id: 'LeadRequestLog' })
export type LeadRequestLog = z.infer<typeof LeadRequestLog>

/** `verify` and the project's `verify-*` targets, which are all `make` of a lead may name on the mini */
export const VERIFY_TARGET = /^verify(-[a-z0-9-]+)?$/

const BASE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const VALUE_FLAGS: Record<string, (value: string) => boolean> = {
  '--pr': (value) => /^[1-9][0-9]*$/.test(value),
  '--base': (value) => BASE.test(value) && !value.includes('..'),
  '--method': (value) => ['squash', 'rebase', 'merge'].includes(value),
  '--partial': (value) => value.trim() !== '' && !value.trim().startsWith('--'),
  '--project': (value) => REPO_NAME.test(value),
}
const BARE_FLAGS = ['--allow-red', '--no-ci']

/** Why these are not flags of `factory land` a lead on another machine may send; null: they are. */
export function landFlagRefusal(flags: readonly string[]): string | null {
  for (let i = 0; i < flags.length; i++) {
    const word = flags[i] ?? ''
    if (BARE_FLAGS.includes(word)) continue
    const at = word.indexOf('=')
    const name = at === -1 ? word : word.slice(0, at)
    const valid = VALUE_FLAGS[name]
    if (!valid)
      return `a land request takes only ${[...BARE_FLAGS, ...Object.keys(VALUE_FLAGS)].join(', ')}, not ${word}`
    const value = at === -1 ? flags[++i] : word.slice(at + 1)
    if (value === undefined || !valid(value)) return `${name} has no usable value`
  }
  return null
}

/** The project names the `--project` flags of a land request name, in order; call it on flags `landFlagRefusal` passed. */
export function landProjectsOf(flags: readonly string[]): string[] {
  const named: string[] = []
  for (let i = 0; i < flags.length; i++) {
    const word = flags[i] ?? ''
    if (word === '--project') named.push(flags[++i] ?? '')
    else if (word.startsWith('--project=')) named.push(word.slice('--project='.length))
  }
  return named
}
