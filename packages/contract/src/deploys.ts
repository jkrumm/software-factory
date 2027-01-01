import * as z from 'zod'

/** `factory deploy now <project>`; `asked: false`: an ask was open already, and the same release answers both. */
export const DeployNowAnswer = z.object({ project: z.string(), asked: z.boolean() }).meta({ id: 'DeployNowAnswer' })
export type DeployNowAnswer = z.infer<typeof DeployNowAnswer>
