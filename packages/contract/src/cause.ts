import * as z from 'zod'

/** What is kept of `--cause` and `--operation`; a longer text is cut by the server, never refused. */
export const CAUSE_MAX_CHARS = 300
export const OPERATION_MAX_CHARS = 120

/** The two fields a ship and a close take, as given: cut in the server, so no transform is in the schema. */
export const causeFields = {
  cause: z.string().max(4000).optional().describe('what caused it, one sentence; cut to 300 characters'),
  operation: z
    .string()
    .max(4000)
    .optional()
    .describe('what failed: a span, job or route name; cut to 120 characters'),
}

/** What a ship or a close of an Issue an alert filed answers when it states no cause. */
export const CAUSELESS_NOTICE =
  'cause: an alert filed this Issue and no cause is stored: give --cause "<what caused it>" and --operation "<the span, job or route that failed>" with a ship or close (a stored event takes none later)'
