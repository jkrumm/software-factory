import * as z from 'zod'

/** The check-runs and combined-status answers of GitHub's REST API, shared by intake and the quality CI read. */
export const CheckRuns = z.looseObject({
  check_runs: z.array(
    z.looseObject({
      name: z.string(),
      head_sha: z.string(),
      status: z.string(),
      conclusion: z.string().nullish(),
      completed_at: z.string().nullish(),
      html_url: z.string().nullish(),
    }),
  ),
})

export const CommitStatus = z.looseObject({
  sha: z.string(),
  statuses: z.array(z.looseObject({ context: z.string(), state: z.string(), target_url: z.string().nullish() })),
})

/** The headers of a GitHub REST call; without a token the call is unauthenticated. */
export const githubHeaders = (token: string | null): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'software-factory',
})

/** Why a read gave no usable answer: the status, or the kind of failure, never a body. */
export type GithubReadFailure = number | 'timeout' | 'error' | 'unparsable'

/** A request that did not give a usable answer: the status or the kind of failure, never a body. */
export class GithubHttpError extends Error {
  constructor(
    readonly status: GithubReadFailure,
    readonly limited = false,
  ) {
    super(`github ${status}`)
  }
}

/** A 403 or 429 that GitHub says is its rate limit: it passes by itself. */
export const rateLimited = (response: Response): boolean =>
  (response.status === 403 || response.status === 429) &&
  (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after'))

/** A 403 that is about what the token may read, not GitHub's rate limit. */
export const forbidden = (error: unknown): boolean =>
  error instanceof GithubHttpError && error.status === 403 && !error.limited

/** One 200 JSON answer in the shape asked for. */
export async function githubGet<T>(
  doFetch: typeof fetch,
  token: string | null,
  url: string,
  schema: z.ZodType<T>,
  timeoutMs: number,
): Promise<{ ok: true; value: T } | { ok: false; failure: GithubReadFailure; limited?: true }> {
  let response: Response
  try {
    response = await doFetch(url, { headers: githubHeaders(token), signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    return { ok: false, failure: error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'error' }
  }
  if (response.status !== 200) {
    const limited = rateLimited(response)
    return { ok: false, failure: response.status, ...(limited ? { limited: true as const } : {}) }
  }
  const parsed = schema.safeParse(await response.json().catch(() => undefined))
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, failure: 'unparsable' }
}
