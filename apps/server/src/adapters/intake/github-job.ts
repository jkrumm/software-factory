import { cleanText } from '@software-factory/contract'
import * as z from 'zod'
import { isRedConclusion } from '../../kernel/checks.ts'
import { scrub } from '../../kernel/scrub.ts'
import { githubGet, githubHeaders, rateLimited } from '../github/checks.ts'

/**
 * What of a red GitHub Actions job a lead starts with: its failed steps and the end of the first one's log. Two API reads
 * per job; whatever cannot be read says why in the log's place. The names and the log are the repo's text: data, scrubbed.
 */
export interface JobEvidence {
  job?: string
  /** the names of the failed steps */
  steps?: string[]
  /** the last lines of the first failed step, or `not read: <why>` */
  log: string
  reproduce: string
}

export interface JobRef {
  run: string
  job: string
}

const LOG_LINES = 60
/** Counted as JSON writes it: the brief clips a signal's facts as JSON, and the end of the log is what matters. */
const LOG_CHARS = 4000
/** Scrubbed as one text, so a key block above the last lines is still seen as one. */
const SCRUB_LINES = 500
const MAX_LINE_CHARS = 2000
/** The most of a log held in memory; the older part is dropped as it arrives. */
const MAX_LOG_CHARS = 4 * 1024 * 1024
const MAX_STEPS = 10
const MAX_NAME_CHARS = 200

const Step = z.looseObject({
  name: z.string(),
  conclusion: z.string().nullish(),
  started_at: z.string().nullish(),
  completed_at: z.string().nullish(),
})
type Step = z.output<typeof Step>
const Job = z.looseObject({ name: z.string(), steps: z.array(Step).default([]) })

/** The run and job ids of a check run of GitHub Actions, from its page's address; null for any other check. */
export function jobRef(url: string | null): JobRef | null {
  const [, run, job] =
    /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/job\/(\d+)(?:[?#]|$)/.exec(url ?? '') ?? []
  return run && job ? { run, job } : null
}

/**
 * The run id of a GitHub Actions run of `repo` (`owner/name`), from the address of its page or of one of its jobs, as a
 * commit status a workflow posts links it; null for any other address.
 */
export function runRef(url: string | null, repo: string): string | null {
  const [, slug, run] =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:\/job\/\d+)?(?:[?#]|$)/.exec(url ?? '') ?? []
  return run && slug?.toLowerCase() === repo.toLowerCase() ? run : null
}

const STAMP = /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z ?/
// oxlint-disable-next-line no-control-regex -- terminal colours and other control characters are what is removed
const TERMINAL = /\u001b\[[0-9;?]*[A-Za-z]|[\u0000-\u0008\u000b-\u001f\u007f]/g

const secondOf = (stamp: string | null | undefined): number => Math.floor(Date.parse(stamp ?? '') / 1000)

/**
 * The lines the step wrote. A job's log names no step, so they are the ones stamped inside the step's seconds, up to its
 * last `##[error]` (the next step can start within the same second). Without a step's times, the whole log.
 */
function linesOf(log: string, step: Step | undefined): string[] {
  const all = log.replace(/\r/g, '').replace(/\n+$/, '').split('\n')
  const from = secondOf(step?.started_at)
  const to = secondOf(step?.completed_at)
  let inside = false
  const own = all.filter((line) => {
    const stamp = STAMP.exec(line)?.[1]
    if (stamp) {
      const at = secondOf(`${stamp}Z`)
      inside = at >= from && at <= to
    }
    return inside
  })
  const lines = own.length > 0 ? own : all
  const error = lines.findLastIndex((line) => line.includes('##[error]'))
  return error < 0 ? lines : lines.slice(0, error + 1)
}

/** The end of the step's log as a lead reads it: no stamps, no colours, scrubbed, at most 60 lines and 4,000 characters. */
function excerpt(log: string, step: Step | undefined): string {
  const bare = linesOf(log, step)
    .slice(-SCRUB_LINES)
    .map((line) => line.replace(STAMP, '').replace(TERMINAL, '').slice(0, MAX_LINE_CHARS))
  const tail = scrub(bare.join('\n')).split('\n').slice(-LOG_LINES).join('\n').slice(-LOG_CHARS)
  // every character is at least one in JSON, so cutting the excess once is enough
  const over = JSON.stringify(tail).length - 2 - LOG_CHARS
  return over > 0 ? tail.slice(over) : tail
}

const nameOf = (name: string): string => scrub(cleanText(name.slice(0, MAX_NAME_CHARS))) || 'unnamed'

/** The end of a body that may be huge. */
async function tailOf(response: Response): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of response.body ?? []) {
    text += decoder.decode(chunk, { stream: true })
    if (text.length > MAX_LOG_CHARS * 2) text = text.slice(-MAX_LOG_CHARS)
  }
  return (text + decoder.decode()).slice(-MAX_LOG_CHARS)
}

/** how a job's or a log's `not read:` line ends when GitHub refused it for its rate limit */
export const JOB_RATE_LIMITED = 'github rate limit'

export interface LogAccess {
  fetch: typeof fetch
  token: string | null
  timeoutMs: number
}

/**
 * GitHub answers a job's log with a redirect to a signed address of its blob store, which is followed by hand so the
 * token never goes there. A failure names the status or its kind, never the address or a body. The text is the end of the
 * log, at most 4 MiB, as the job wrote it: a caller scrubs what it keeps of it.
 */
export async function readLog(
  access: LogAccess,
  url: string,
): Promise<{ ok: true; text: string } | { ok: false; why: string; status?: number }> {
  const signal = AbortSignal.timeout(access.timeoutMs)
  try {
    let response = await access.fetch(url, { headers: githubHeaders(access.token), redirect: 'manual', signal })
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      response = await access.fetch(new URL(location, url).href, { signal })
    }
    if (rateLimited(response)) return { ok: false, why: JOB_RATE_LIMITED }
    if (response.status !== 200) return { ok: false, why: `github ${response.status}`, status: response.status }
    return { ok: true, text: await tailOf(response) }
  } catch (error) {
    return { ok: false, why: error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'error' }
  }
}

/** One red job of `repo` (`owner/name`); never throws. */
export async function readJobEvidence(
  input: LogAccess & { api: string; repo: string; ref: JobRef },
): Promise<JobEvidence> {
  const { api, repo, ref } = input
  const reproduce = `gh run view ${ref.run} --job ${ref.job} --log-failed --repo ${repo}`
  const url = `${api}/repos/${repo}/actions/jobs/${ref.job}`
  const job = await githubGet(input.fetch, input.token, url, Job, input.timeoutMs)
  if (!job.ok) return { log: `not read: job ${job.limited ? JOB_RATE_LIMITED : `github ${job.failure}`}`, reproduce }
  const failed = job.value.steps.filter((step) => isRedConclusion(step.conclusion))
  const log = await readLog(input, `${url}/logs`)
  return {
    job: nameOf(job.value.name),
    steps: failed.slice(0, MAX_STEPS).map((step) => nameOf(step.name)),
    log: log.ok ? excerpt(log.text, failed[0]) : `not read: ${log.why}`,
    reproduce,
  }
}
