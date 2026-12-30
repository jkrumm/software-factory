import type { RelayAnswer, RelayBody, RelayJob } from '@software-factory/contract'
import * as z from 'zod'
import type { LeadCheckout, LeadCheckouts, LeadStore } from '../domains/leads/ports.ts'
import { planRelay, type RelayAgw, type Relayed } from '../domains/leads/relay.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface RelayDeps {
  uow: UnitOfWork<{ leads: LeadStore }>
  checkouts: Pick<LeadCheckouts, 'twin' | 'twinThere'>
  agw: RelayAgw
}

/** Exit codes of agw's contract (`docs/operations.md`): the caller reads them as agw's own. */
const USAGE_EXIT = 2
const AUTH_EXIT = 3

const Status = z.object({ job: z.object({ jobDir: z.string() }) })
/** The fields of a prepare answer that has a job: skipped, held and needs-human have none. */
const Prepared = z.object({
  jobId: z.string(),
  jobDir: z.string(),
  worktree: z.string(),
  head: z.string(),
})

const refusal = (why: string, exit: number): Result<RelayAnswer> =>
  ok({ exit, stdout: '', stderr: `factory relay: ${why}\n` })

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The lead of attempt `attempt` of an Issue runs agw on the mini. Every port call is outside the transaction. */
export async function relayAgw(
  deps: RelayDeps,
  lead: { issue: IssueId; attempt: number },
  body: RelayBody,
): Promise<Result<RelayAnswer>> {
  const plan = planRelay(body.argv)
  if (plan.kind === 'refused') return refusal(plan.why, USAGE_EXIT)

  const read = await deps.uow.run(async ({ leads }) => ok(await leads.attempt(lead.issue, lead.attempt)))
  if (!read.ok) return read
  const row = read.value
  if (!row?.host || !row.repoPath)
    return err(portError('refused', 'this attempt has no checkout on a lead host, so there is nothing to relay for'))
  const checkout: LeadCheckout = {
    host: row.host,
    repo: row.repoPath,
    issue: issueNumber(lead.issue),
    attempt: lead.attempt,
    branch: row.branch,
  }

  if (plan.job !== undefined) {
    const own = await ownsJob(deps, checkout, plan.job)
    if (!own.ok) return own
    if (!own.value) return refusal(`${plan.job} is no review job this Issue's lead prepared`, AUTH_EXIT)
  }
  return runRelayed(deps, checkout, plan, { account: row.account, stdin: body.stdin })
}

async function ownsJob(deps: RelayDeps, checkout: LeadCheckout, job: string): Promise<Result<boolean, PortError>> {
  const status = await deps.agw.run({ argv: ['review', 'status', job, '--format=json'], cwd: checkout.repo })
  if (!status.ok) return status
  const found = Status.safeParse(parsed(status.value.stdout))
  if (!found.success) return ok(false)
  const by = await deps.agw.preparedBy(found.data.job.jobDir)
  return by.ok ? ok(by.value === checkout.issue) : by
}

async function runRelayed(
  deps: RelayDeps,
  checkout: LeadCheckout,
  plan: Relayed,
  input: { account: string | null; stdin: string | undefined },
): Promise<Result<RelayAnswer>> {
  let cwd = checkout.repo
  if (plan.at === 'twin') {
    const there = await deps.checkouts.twinThere(checkout)
    if (!there.ok) return there
    cwd = there.value
  }
  if (plan.at === 'fetched') {
    // fetches the lead's pushed branch first
    const twin = await deps.checkouts.twin(checkout)
    if (!twin.ok) return twin
    cwd = twin.value.path
  }
  const ran = await deps.agw.run({
    argv: plan.argv({ cwd, account: input.account }),
    cwd,
    ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
  })
  if (!ran.ok || !plan.prepare || ran.value.exit !== 0) return ran

  const prepared = Prepared.safeParse(parsed(ran.value.stdout))
  if (!prepared.success) return ran
  const { jobId, jobDir, worktree, head } = prepared.data
  const files = await deps.agw.take(jobDir, checkout.issue)
  if (!files.ok) return files
  const job: RelayJob = {
    id: jobId,
    head,
    jobDir,
    worktree,
    checkouts: [cwd, checkout.repo],
    files: files.value,
  }
  return ok({ ...ran.value, job })
}
