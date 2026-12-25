import * as z from 'zod'
import { parseEnv, type Environment } from '../../kernel/env.ts'

const Env = z.object({
  /** a literal of `.env.server.tpl`: the host agent's loopback OTLP URL, no key; unset, the export is off */
  FACTORY_OTEL_ENDPOINT: z.string().url().optional(),
  /** how often the metrics export runs, at least 5 s */
  FACTORY_OTEL_EVERY_MS: z.coerce.number().int().min(5_000).default(60_000),
})

/** The trailing window the counted figures (slot waits, placements) cover: the host's swapout window, five minutes. */
const WINDOW_MS = 300_000

export interface OtelEnv {
  endpoint: string | null
  everyMs: number
  windowMs: number
}

/** The metrics export's settings from the environment; throws one message naming every bad key. */
export function loadOtelEnv(env: Environment): OtelEnv {
  const e = parseEnv(Env, {
    FACTORY_OTEL_ENDPOINT: env.FACTORY_OTEL_ENDPOINT || undefined,
    FACTORY_OTEL_EVERY_MS: env.FACTORY_OTEL_EVERY_MS || undefined,
  })
  return {
    endpoint: e.FACTORY_OTEL_ENDPOINT?.replace(/\/+$/, '') ?? null,
    everyMs: e.FACTORY_OTEL_EVERY_MS,
    windowMs: WINDOW_MS,
  }
}
