/**
 * The two requests a lead on another machine sends the mini, which runs them: `factory land` in the attempt's twin and the
 * project's `make deploy` from its main checkout. The server builds both command lines; only land's own flags come from here.
 */
import * as z from 'zod'

export const LEAD_REQUEST_KINDS = ['land', 'deploy'] as const
export const LeadRequestKind = z.enum(LEAD_REQUEST_KINDS)
export type LeadRequestKind = z.infer<typeof LeadRequestKind>

export const LeadRequestBody = z
  .strictObject({
    kind: LeadRequestKind,
    flags: z.array(z.string().max(2000)).max(20),
    /** the project a `deploy-lock` named: any but the lead's own is refused */
    project: z.string().max(200).optional(),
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
    /** the commit the twin stood at when the land started; null for a deploy */
    head: z.string().nullable(),
  })
  .meta({ id: 'LeadRequestAnswer' })
export type LeadRequestAnswer = z.infer<typeof LeadRequestAnswer>

export const LeadRequestLog = z
  .object({
    /** the output from the asked offset, base64: its bytes as the command wrote them */
    data: z.string(),
    next: z.number().int().min(0),
    /** false once the command ended, the mini wrote its branches and all output is read */
    running: z.boolean(),
    exit: z.number().int().nullable(),
    /** what the mini could not do after the command ended */
    notice: z.string().nullable(),
    /** where the hub holds the branch after a land, and its commit; null: none, so the checkout stays */
    written: z.object({ ref: z.string(), sha: z.string() }).nullable(),
  })
  .meta({ id: 'LeadRequestLog' })
export type LeadRequestLog = z.infer<typeof LeadRequestLog>

const BASE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const VALUE_FLAGS: Record<string, (value: string) => boolean> = {
  '--pr': (value) => /^[1-9][0-9]*$/.test(value),
  '--base': (value) => BASE.test(value) && !value.includes('..'),
  '--method': (value) => ['squash', 'rebase', 'merge'].includes(value),
  '--partial': (value) => value.trim() !== '' && !value.trim().startsWith('--'),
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
