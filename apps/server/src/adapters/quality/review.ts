import { join } from 'node:path'
import {
  ACCEPTED_DRIFT_SUFFIX,
  AcceptedReview,
  conflictOnly,
  differsByGeneratedOnly,
  type DriftGit,
  REGENERATE_SUBJECT,
  REVIEWED_TIP_DIR,
} from '@software-factory/contract'
import * as z from 'zod'
import { FREE_TIERS, type LedgerThread, type ReviewRead, type UncoveredCommit } from '../../domains/quality/evidence.ts'
import type { Review } from '../../domains/quality/ports.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { childEnv, EXIT_STOPPED, EXIT_TIMEOUT, type Run, runProcess } from '../process.ts'

const RouteAnswer = z.object({ tier: z.string() })
const CoveredAnswer = z.object({
  covered: z.boolean(),
  commits: z.array(
    z
      .object({
        sha: z.string(),
        subject: z.string(),
        required: z.string(),
        reason: z.string().optional(),
        coveredBy: z.string().nullish(),
      })
      .loose(),
  ),
  uncovered: z.array(z.string()),
})

/**
 * `covered` costs seconds per commit (it routes every commit against the recent jobs), so a long range takes minutes.
 * This is a hang guard, not a budget: the ship call waits for it, and a refusal to answer in time is a recorded absence.
 * It is one limit for the whole read of every range (the batches share it), and it sits under the server's 255 s idle
 * limit with room for git and the database, since the review read runs beside the CI read and not before it.
 */
const REVIEW_TIMEOUT_MS = 225_000

const MAX_RANGES_AT_ONCE = 4

/** The most covering reviews of one ship whose record is read: a ship of more threads is measured on the first eight agw names. */
const MAX_THREADS = 8

/**
 * The ledger reads of a ship's threads share this limit, a hang guard on top of `REVIEW_TIMEOUT_MS`: the call that waits for
 * them has already waited for `covered`, and the two must stay under the server's 255 s idle limit.
 */
const THREADS_TIMEOUT_MS = 20_000

const Status = z.object({
  job: z
    .object({
      thread: z.string(),
      threadKey: z.string(),
      id: z.string(),
      round: z.number().int(),
      tier: z.string(),
      outcome: z.string().nullable().optional(),
      seat: z.object({ model: z.string(), effort: z.string() }).loose().nullish(),
      createdAt: z.string().optional(),
      submittedAt: z.string().nullish(),
    })
    .loose(),
  findings: z.array(z.object({ tag: z.string(), disposition: z.string().nullish() }).loose()),
})

/** What the lead did with a finding: `fixed` is applied; wrong, intentional and irrelevant are declined; anything else is open. */
const DECLINED = ['wrong', 'intentional', 'irrelevant']

const TIER_ORDER = ['none', 'light', 'standard', 'deep']

const owesReview = ({ required }: { required: string }) => !FREE_TIERS.includes(required)

/**
 * agw's review commands over the ship's ranges (`agw review route` and `agw review covered`, `--format json`, no
 * model). The ledger is agw's, with one router and one coverage judgment: this only asks. Any failure is an error
 * result, which the ship records as the review's absence and never as a refusal (NL23).
 */
export class AgwReview implements Review {
  constructor(private readonly options: { bin: string; timeoutMs?: number; run?: Run; now?: () => number }) {}

  async read({ repo, ranges, issue }: Parameters<Review['read']>[0]): Promise<Result<ReviewRead>> {
    try {
      const now = this.options.now ?? Date.now
      const deadline = now() + (this.options.timeoutMs ?? REVIEW_TIMEOUT_MS)
      const left = () => Math.max(deadline - now(), 1)
      // A few ranges at a time, two agw processes each: a ship of many ranges must not start them all at once.
      const answers: Result<ReviewRead>[] = []
      for (let at = 0; at < ranges.length; at += MAX_RANGES_AT_ONCE) {
        const batch = ranges.slice(at, at + MAX_RANGES_AT_ONCE)
        answers.push(...(await Promise.all(batch.map((range) => this.readRange(repo, range, left)))))
      }
      for (const answer of answers) if (!answer.ok) return answer
      const reads = answers.flatMap((answer) => (answer.ok ? [answer.value] : []))
      const open = reads.flatMap((one) => one.uncovered)
      const kept = await this.keptByLand(repo, { issue, open }, left)
      const uncovered = open.filter((commit) => !kept.shas.has(commit.sha))
      const jobs = [...new Set([...reads.flatMap((one) => one.jobs ?? []), ...kept.jobs])]
      const tier = reads.reduce(
        (top, one) => (TIER_ORDER.indexOf(one.tier) > TIER_ORDER.indexOf(top) ? one.tier : top),
        'none',
      )
      // a commit a land kept the review of is as reviewed as one agw names a review for
      const reviewed =
        reads.some((one) => one.reviewed) || open.some((commit) => kept.shas.has(commit.sha) && owesReview(commit))
      return ok({
        tier,
        // a range agw refuses without naming a commit stays refused
        covered: reads.every(
          (one) => one.covered || (one.uncovered.length > 0 && one.uncovered.every((c) => kept.shas.has(c.sha))),
        ),
        uncovered,
        ...(reviewed ? { reviewed } : {}),
        ...(jobs.length > 0 ? { jobs } : {}),
      })
    } catch (error) {
      return err(portError('unreadable', error instanceof Error ? error.message : String(error)))
    }
  }

  private async readRange(
    repo: string,
    { base, head }: { base: string; head: string },
    left: () => number,
  ): Promise<Result<ReviewRead>> {
    // Independent reads asked together, so the two limits do not add up inside the one call that waits for them.
    const [routed, covered] = await Promise.all([
      this.ask('route', ['--cwd', repo, '--base', base, '--head', head], left()),
      this.ask('covered', ['--cwd', repo, '--range', `${base}..${head}`], left()),
    ])
    if (!routed.ok) return routed
    if (!covered.ok) return covered
    const route = RouteAnswer.safeParse(routed.value)
    if (!route.success) return unexpected('route', route.error.issues[0]?.message)
    const cover = CoveredAnswer.safeParse(covered.value)
    if (!cover.success) return unexpected('covered', cover.error.issues[0]?.message)
    const bySha = new Map(cover.data.commits.map((commit) => [commit.sha, commit]))
    const uncovered = cover.data.uncovered.map((sha): UncoveredCommit => {
      const commit = bySha.get(sha)
      return {
        sha,
        subject: commit?.subject ?? '',
        required: commit?.required ?? route.data.tier,
        ...(commit?.reason ? { reason: commit.reason } : {}),
      }
    })
    const jobs = [...new Set(cover.data.commits.flatMap((commit) => (commit.coveredBy ? [commit.coveredBy] : [])))]
    const reviewed = cover.data.commits.some((commit) => commit.coveredBy && owesReview(commit))
    return ok({
      tier: route.data.tier,
      covered: cover.data.covered,
      uncovered,
      ...(reviewed ? { reviewed } : {}),
      ...(jobs.length > 0 ? { jobs } : {}),
    })
  }

  /**
   * The uncovered commits a land kept the review of: they sit in `base..head` of a record it left, agw covers the
   * record's reviewed range, and the head is that range replayed on the base apart from what the record's kind allows
   * (generated files and recorded renames, or conflicts settled as one side or both). Anything unreadable keeps nothing,
   * so the ship records what agw said.
   */
  private async keptByLand(
    repo: string,
    { issue, open }: { issue: number | undefined; open: readonly UncoveredCommit[] },
    left: () => number,
  ): Promise<{ shas: Set<string>; jobs: string[] }> {
    const shas = new Set<string>()
    const jobs: string[] = []
    if (issue === undefined || open.length === 0) return { shas, jobs }
    const run = this.options.run ?? runProcess
    const git: DriftGit = {
      run: async (command) => {
        const done = await run(command, left(), { env: childEnv() })
        return { code: done.exitCode, out: done.stdout }
      },
    }
    try {
      const records = await acceptedOf(git, repo, issue)
      for (const record of records) {
        const { head, base } = record
        const resolution = 'kind' in record
        const listed = await git.run(['git', '-C', repo, 'rev-list', '--first-parent', `${base}..${head}`])
        if (listed.code !== 0) continue
        const held = new Set(listed.out.split('\n'))
        // a resolution answers for the commits it made stale, never for one with a finding still open
        const here = open.filter(
          (commit) =>
            held.has(commit.sha) &&
            !shas.has(commit.sha) &&
            (!resolution || commit.reason === 'stale' || commit.subject === REGENERATE_SUBJECT),
        )
        if (here.length === 0) continue
        const proven = await this.provenBy(git, repo, record, records, left)
        if (!proven) continue
        for (const commit of here) shas.add(commit.sha)
        jobs.push(...proven)
      }
    } catch {
      // keeps what was proven before the failure
    }
    return { shas, jobs }
  }

  /**
   * The covering jobs when a record's head is a reviewed change, else null. Its reviewed tip is one agw covers, or the
   * head an earlier record of the same base left (a squash of a head land had renamed or rebuilt): each link is
   * checked by its own rule.
   */
  private async provenBy(
    git: DriftGit,
    repo: string,
    record: AcceptedReview,
    records: readonly AcceptedReview[],
    left: () => number,
    seen: ReadonlySet<AcceptedReview> = new Set(),
  ): Promise<string[] | null> {
    const { tip, head, base } = record
    const below = async (a: string, b: string) =>
      (await git.run(['git', '-C', repo, 'merge-base', '--is-ancestor', a, b])).code === 0
    if (!(await below(base, head))) return null
    const found = 'kind' in record ? await conflictOnly(git, repo, record) : null
    const from = 'kind' in record ? found?.mb : record.from
    // an empty `from..tip` is covered by nobody, whatever agw answers for it
    if (!from || from === tip || !(await below(from, tip))) return null
    if (!('kind' in record) && !(await differsByGeneratedOnly(git, repo, base, record))) return null
    const reviewed = CoveredAnswer.safeParse(
      valueOf(await this.ask('covered', ['--cwd', repo, '--range', `${from}..${tip}`], left())),
    )
    if (!reviewed.success || reviewed.data.commits.length === 0) return null
    if (!owes(reviewed.data)) return reviewed.data.commits.flatMap((c) => (c.coveredBy ? [c.coveredBy] : []))
    const through = new Set([...seen, record])
    for (const earlier of records) {
      // only a record that replayed the same stretch onto `from` answers for all of `from..tip`
      if (earlier.head !== tip || earlier.base !== from || through.has(earlier)) continue
      const jobs = await this.provenBy(git, repo, earlier, records, left, through)
      if (jobs) return jobs
    }
    return null
  }

  /** One record per thread of the covering jobs (`agw review status <job>`): a job agw cannot answer for is left out. */
  async threads({ repo, jobs }: { repo: string; jobs: readonly string[] }): Promise<Result<LedgerThread[]>> {
    try {
      const now = this.options.now ?? Date.now
      const deadline = now() + Math.min(this.options.timeoutMs ?? REVIEW_TIMEOUT_MS, THREADS_TIMEOUT_MS)
      const run = this.options.run ?? runProcess
      const answers = await Promise.all(
        jobs.slice(0, MAX_THREADS).map(async (job): Promise<LedgerThread | null> => {
          const done = await run(
            [this.options.bin, 'review', 'status', job, '--cwd', repo, '--format', 'json'],
            Math.max(deadline - now(), 1),
            {
              env: childEnv(),
            },
          )
          if (done.exitCode !== 0) return null
          try {
            const status = Status.parse(JSON.parse(done.stdout))
            return ledgerThread(status)
          } catch {
            return null
          }
        }),
      )
      // Two covering jobs of one thread are one review: the later round stands.
      const byThread = new Map<string, LedgerThread>()
      for (const one of answers) {
        if (!one) continue
        const kept = byThread.get(one.thread)
        if (!kept || one.rounds > kept.rounds) byThread.set(one.thread, one)
      }
      return ok([...byThread.values()])
    } catch (error) {
      return err(portError('unreadable', error instanceof Error ? error.message : String(error)))
    }
  }

  private async ask(command: 'route' | 'covered', args: string[], timeoutMs: number): Promise<Result<unknown>> {
    const run = this.options.run ?? runProcess
    const done = await run([this.options.bin, 'review', command, ...args, '--format', 'json'], timeoutMs, {
      env: childEnv(),
    })
    if (done.exitCode === EXIT_TIMEOUT) return err(portError('timeout', `agw review ${command} did not answer in time`))
    if (done.exitCode === EXIT_STOPPED) return err(portError('gone', 'the server is stopping'))
    if (done.exitCode !== 0) return err(portError('refused', `agw review ${command} exited ${done.exitCode}`))
    try {
      return ok(JSON.parse(done.stdout))
    } catch {
      return err(portError('unreadable', `agw review ${command} printed no JSON`))
    }
  }
}

const valueOf = (result: Result<unknown>): unknown => (result.ok ? result.value : undefined)

/** Whether a range still owes a review: an uncovered commit above light, or one agw gives no level for. */
const owes = ({ covered, commits, uncovered }: z.infer<typeof CoveredAnswer>): boolean => {
  if (covered) return false
  if (uncovered.length === 0) return true
  return uncovered.some((sha) => !FREE_TIERS.includes(commits.find((commit) => commit.sha === sha)?.required ?? ''))
}

/** The records `factory land` left for the Issue in the repo's common git dir; a line that does not parse is skipped. */
async function acceptedOf(git: DriftGit, repo: string, issue: number): Promise<AcceptedReview[]> {
  const common = await git.run(['git', '-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (common.code !== 0) return []
  const file = Bun.file(join(common.out.trim(), REVIEWED_TIP_DIR, `${issue}${ACCEPTED_DRIFT_SUFFIX}`))
  if (!(await file.exists())) return []
  return (await file.text()).split('\n').flatMap((line) => {
    try {
      const record = AcceptedReview.safeParse(JSON.parse(line))
      return record.success ? [record.data] : []
    } catch {
      return []
    }
  })
}

function ledgerThread({ job, findings }: z.infer<typeof Status>): LedgerThread {
  const submitted = job.submittedAt ? Date.parse(job.submittedAt) : Number.NaN
  const created = job.createdAt ? Date.parse(job.createdAt) : Number.NaN
  const disposed = (one: { disposition?: string | null | undefined }) => one.disposition ?? 'open'
  return {
    thread: job.thread,
    key: job.threadKey,
    job: job.id,
    ...(Number.isNaN(created) ? {} : { startedAt: new Date(created).toISOString() }),
    tier: job.tier,
    rounds: job.round,
    outcome: job.outcome ?? null,
    routed: job.seat ? { model: job.seat.model, effort: job.seat.effort } : null,
    wallMs: Number.isNaN(submitted - created) ? null : Math.max(submitted - created, 0),
    findings: {
      total: findings.length,
      important: findings.filter((one) => one.tag === 'important').length,
      applied: findings.filter((one) => disposed(one) === 'fixed').length,
      declined: findings.filter((one) => DECLINED.includes(disposed(one))).length,
      open: findings.filter((one) => disposed(one) !== 'fixed' && !DECLINED.includes(disposed(one))).length,
    },
  }
}

const unexpected = (command: string, why: string | undefined) =>
  err(portError('unreadable', `agw review ${command} answered something unexpected: ${why ?? 'unparseable'}`))
