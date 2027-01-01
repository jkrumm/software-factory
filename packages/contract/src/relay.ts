import * as z from 'zod'

/**
 * `factory relay <program> -- <argv>`: a lead on another machine runs a program of the mini through its socket
 * (`docs/plan/lh`). The server holds the allow list and picks the working directory and the account.
 */
/** The programs with an allow list on the mini. Any other name is taken too, so its refusal is counted. */
export const RELAY_PROGRAMS = ['agw', 'gh', 'rollhook', 'make', 'console-shot'] as const

export const RelayBody = z.object({
  program: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
  argv: z.array(z.string().max(200_000)).max(100),
  stdin: z.string().max(4_000_000).optional(),
})
export type RelayBody = z.infer<typeof RelayBody>

/** The job dir of a prepared review, without its tree: the caller unpacks it and checks the tree out itself. */
export const RelayJob = z.object({
  /** the job's id, which names its folder on the caller's side */
  id: z.string().regex(/^rv_[a-z0-9]+$/),
  /** the commit the caller adds the tree at */
  head: z.string().regex(/^[0-9a-f]{7,64}$/),
  /** the mini's paths the answer and the files name: the caller rewrites each to its own */
  jobDir: z.string(),
  worktree: z.string(),
  checkouts: z.array(z.string()),
  files: z.array(z.object({ path: z.string(), base64: z.string() })),
})
export type RelayJob = z.infer<typeof RelayJob>

/**
 * A line of a streamed answer (`application/x-ndjson`: gh and rollhook): a piece of stdout or stderr, base64, or last the
 * exit code. Without that last line the program's end is unknown.
 */
export const RelayEvent = z.union([
  z.strictObject({ out: z.string() }),
  z.strictObject({ err: z.string() }),
  z.strictObject({ exit: z.number().int() }),
])
export type RelayEvent = z.infer<typeof RelayEvent>

/** What `factory lead check-room` found on a host: the kit and image it ran in, and one line per probe. */
export const CheckRoomAnswer = z
  .object({
    host: z.string(),
    ok: z.boolean(),
    kit: z.string(),
    image: z.string(),
    probes: z.array(z.object({ name: z.string(), ok: z.boolean(), said: z.string() })),
  })
  .meta({ id: 'CheckRoomAnswer' })
export type CheckRoomAnswer = z.infer<typeof CheckRoomAnswer>

export const RelayAnswer = z.object({
  /** the program's exit code, and what it wrote */
  exit: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  job: RelayJob.optional(),
  /** files the program made, which the caller writes into its own temp dir: a picture of the Console */
  files: z.array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-]*\.png$/), base64: z.string() })).optional(),
})
export type RelayAnswer = z.infer<typeof RelayAnswer>
