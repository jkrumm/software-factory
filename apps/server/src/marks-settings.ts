import * as z from 'zod'
import { parseEnv, type Environment } from './kernel/env.ts'

const Env = z.object({
  /** the port the marks listener listens on */
  FACTORY_MARKS_PORT: z.coerce.number().int().min(1).max(65535).default(7796),
})

/** The marks listener's settings from the environment. */
export function loadMarksSettings(env: Environment): { port: number } {
  return { port: parseEnv(Env, env).FACTORY_MARKS_PORT }
}
