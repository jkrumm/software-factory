import type { RelayAnswer, RelayBody, RelayJob } from '@software-factory/contract'
import * as z from 'zod'
import type { LeadCheckout, LeadCheckouts, LeadStore } from '../domains/leads/ports.ts'
import {
  type ConsoleCamera,
  type ConsoleShot,
  planRelay,
  type RelayAgw,
  type Relayed,
  type RelayPrograms,
  type Streamed,
} from '../domains/leads/relay.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { repoNameOf } from '../kernel/repo-name.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface RelayDeps {
  uow: UnitOfWork<{ leads: LeadStore }>
  checkouts: Pick<LeadCheckouts, 'twin' | 'twinThere'>
  agw: RelayAgw
  programs: RelayPrograms
  /** pictures of the Console, for the leads of `repo`, the one that serves it */
  console: { repo: string; camera: ConsoleCamera }
}

/** A buffered answer, or the lines of `RelayEvent` a running program fills. */
export type RelayReply = RelayAnswer | ReadableStream<Uint8Array>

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

/** One line, with the way to the program the lead was after. */
const refusal = (lead: { issue: IssueId; attempt: number }, why: string, exit: number): RelayAnswer => ({
  exit,
  stdout: '',
  stderr: `factory relay: ${why.replace(/\s+/g, ' ')}; it needs the mini: factory lead to-mini ${lead.issue} --attempt ${lead.attempt} --reason "<what needs it>"\n`,
})

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The lead of attempt `attempt` of an Issue runs a program on the mini. Every port call is outside the transaction. */
export async function relayProgram(
  deps: RelayDeps,
  lead: { issue: IssueId; attempt: number },
  body: RelayBody,
): Promise<Result<RelayReply>> {
  /** every refusal is counted on the attempt, by program */
  const refuse = async (why: string, exit: number): Promise<Result<RelayAnswer>> => {
    const counted = await deps.uow.run(async ({ leads }) =>
      ok(await leads.relayMissed(lead.issue, lead.attempt, body.program)),
    )
    return counted.ok ? ok(refusal(lead, why, exit)) : counted
  }

  const plan = planRelay(body.program, body.argv)
  if (plan.kind === 'refused') return refuse(plan.why, USAGE_EXIT)

  if (plan.kind === 'help') return ok({ exit: 0, stdout: plan.text, stderr: '' })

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

  if (plan.kind === 'shot') {
    if (repoNameOf(row.repoPath) !== deps.console.repo)
      return refuse(`console-shot is for the leads of ${deps.console.repo}, which serves the Console`, USAGE_EXIT)
    return pictured(deps.console.camera, plan.shot)
  }
  if (plan.kind === 'stream') return streamed(deps, checkout, plan, { stdin: body.stdin, refuse })

  if (plan.job !== undefined) {
    const own = await ownsJob(deps, checkout, plan.job)
    if (!own.ok) return own
    if (!own.value) return refuse(`${plan.job} is no review job this Issue's lead prepared`, AUTH_EXIT)
  }
  return runRelayed(deps, checkout, plan, { account: row.account, stdin: body.stdin })
}

/** The picture goes back as a file the lead's CLI writes; a failed take is the program's own error, never an empty one. */
async function pictured(camera: ConsoleCamera, shot: ConsoleShot): Promise<Result<RelayAnswer>> {
  const taken = await camera.take(shot)
  if (!taken.ok) return ok({ exit: 1, stdout: '', stderr: `console-shot: ${taken.error.detail}\n` })
  const page =
    shot.path
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'home'
  const tapped = shot.taps.length ? `-tap${shot.taps.length}` : ''
  const name = `${page}-${shot.width}x${shot.height}-${shot.theme}${tapped}.png`
  return ok({ exit: 0, stdout: `${taken.value.text}\n`, stderr: '', files: [{ name, base64: taken.value.png }] })
}

/** A pull request number, branch and head repository, as `gh pr view --json` writes them. */
const Pull = z.object({ number: z.number().int(), headRefName: z.string(), isCrossRepository: z.boolean() })
const LOOK_MS = 60_000

async function streamed(
  deps: RelayDeps,
  checkout: LeadCheckout,
  plan: Streamed,
  input: { stdin: string | undefined; refuse(why: string, exit: number): Promise<Result<RelayAnswer>> },
): Promise<Result<RelayReply>> {
  const there = await deps.checkouts.twinThere(checkout)
  if (!there.ok) return there
  const cwd = there.value
  let slug = ''
  if (plan.needsSlug) {
    const found = await deps.programs.slug(checkout.repo)
    if (!found.ok) return found
    slug = found.value
  }
  let own: string | undefined
  if (plan.own) {
    const looked = await deps.programs.run({
      program: plan.program,
      argv: [
        'pr',
        'view',
        plan.own.selector ?? checkout.branch,
        '--json=number,headRefName,isCrossRepository',
        `--repo=${slug}`,
      ],
      cwd,
      limitMs: LOOK_MS,
    })
    if (!looked.ok || looked.value.exit !== 0) return looked
    const pull = Pull.safeParse(parsed(looked.value.stdout))
    if (!pull.success) return err(portError('unreadable', 'gh pr view answered no pull request'))
    // a fork's branch may carry the same name
    if (pull.data.isCrossRepository || pull.data.headRefName !== checkout.branch)
      return input.refuse(`gh pr edit: pull request ${pull.data.number} is not this attempt's`, USAGE_EXIT)
    own = String(pull.data.number)
  }
  const argv = plan.argv({ slug, branch: checkout.branch, ...(own ? { own } : {}) })
  if (!Array.isArray(argv)) return input.refuse(argv.why, USAGE_EXIT)
  return deps.programs.stream({
    program: plan.program,
    argv,
    cwd,
    limitMs: plan.limitMs,
    ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
  })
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
