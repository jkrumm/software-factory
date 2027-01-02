import {
  EFFORTS,
  type Effort,
  type Measurement,
  type ReleaseUrgency,
  SEEN_BY,
  type SeenBy,
  CAUSELESS_NOTICE,
  CUT_RESULT_NOTICE,
  NO_RESULT_NOTICE,
  resultSentence,
  TIERS,
  type Tier,
  UNMEASURED_NOTICE,
} from '@software-factory/contract'
import { filedSource, releaseBumpOf } from '../domains/basalt/bumps.ts'
import type { Repos } from '../domains/leads/ports.ts'
import { repoNameOf } from '../domains/planning/sync.ts'
import type { BatchProject } from '../domains/quality/batch.ts'
import { type CiOutcome, judgeShip, type ReviewOutcome, type ShipVerdict } from '../domains/quality/gate.ts'
import type { AcceptanceEvidence, CommitsEvidence, ReviewEvidence } from '../domains/quality/evidence.ts'
import { type Picture, readPicture } from '../domains/quality/pictures.ts'
import {
  citedRunIds,
  handStartedWorkflows,
  namesWorkflow,
  proveWorkflows,
  supersededWorkflows,
} from '../domains/quality/workflows.ts'
import type {
  BranchCut,
  Ci,
  Commits,
  LeadCheckout,
  Pictures,
  Projects,
  Proof,
  Review,
} from '../domains/quality/ports.ts'
import {
  addsNoCommit,
  afterAlertRegression,
  alertStillDown,
  ciStillRed,
  notDeployed,
  regressedOnCi,
} from '../domains/quality/watch.ts'
import type { QualityStore, StoredEvidence, UndisposedAnnotation, UndisposedMark } from '../domains/quality/store.ts'
import type { IntakeStore } from '../domains/intake/ports.ts'
import { type AnyIssueEvent, causeOf } from '../domains/work/events.ts'
import type { Issue } from '../domains/work/issue.ts'
import { replay } from '../domains/work/machine.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import { type IdSource, type IssueId, issueNumber } from '../kernel/ids.ts'
import { type Key, key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { filedByAlert } from './intake-kit.ts'
import { type IssueWriteError, type Recorded, recordIn } from './issues.ts'
import { type MeasureReads, measuresRow } from './measured.ts'
import { moveUpIfDue } from './move-up.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The stores the quality use cases write: the Issue's own, and the quality domain's. */
export type QualityUnit = UnitOfWork<{ work: WorkStore; quality: QualityStore; planning: MeasureReads }>

/** What tells an Issue an alert filed, for the notice of a ship or close without a cause. */
export type AlertFiled = Pick<IntakeStore, 'subjectsOfIssue' | 'alertFacts'>

/** The unit of `ship`: it also reads whether an alert filed the Issue. */
type ShipUnit = UnitOfWork<{ work: WorkStore; quality: QualityStore; planning: MeasureReads; intake: AlertFiled }>

export interface ShipDeps {
  uow: ShipUnit
  clock: Clock
  ids: IdSource
  commits: Commits
  review: Review
  ci: Ci
  /** whether the project ships by pull request: a push-shipping project has no pull request whose CI to read */
  projects: Projects
  checkout: LeadCheckout
  /** the directory of a repo the ship names, inside the allowed roots */
  repos: Repos
  /**
   * Whether `repo` is a work repo and the Issue's is not. Such a ship is refused: what the read token may see is decided
   * by the Issue's repo, and the other repo's review, checks and acceptance would be stored under it.
   */
  intoWork: (input: { issueRepo: string; repo: string; directory: string }) => Promise<boolean>
  /** the name that locates the member `repo` of the Issue's home project (`home/repos/some-service`), else null */
  member?: (issueRepo: string, repo: string) => Promise<string | null>
  pictures: Pictures
  /** reads the deployed version for a project that deploys with `make`: a ship the deployed version does not hold is refused */
  proof: Proof
  /** the Console's address: a `look` given as a path is one of its pages */
  consoleUrl: string
  /** the server stopping: nothing the proof runs outlives it */
  signal: AbortSignal
  /** the names of the Issue's alerts that are down now; unset: none is read and no ship is held for an alert */
  alertsDown?: (issueId: IssueId) => Promise<readonly string[]>
  /** why the release that carries this ship leaves at once (`deploy.cadence`); unset: every one waits for the timer */
  urgency?: (input: { issue: Issue; repo: string }) => Promise<ReleaseUrgency | null>
  /** the project whose full run this ship's plan waits for together, while none has judged `sha`; unset: no ship waits for one */
  testsWait?: (input: { issue: Issue; repo: string; sha: string; batch: BatchProject }) => Promise<string | null>
}

export interface ShipInput {
  issueId: IssueId
  attempt: number
  /** the lead's id for this call: the same call twice is one ship */
  call: string
  /** the merged commits the lead names; empty: the ones of the Issue's branches git finds on the default branch */
  commits: readonly string[]
  /** the branch the change landed on when it is not the remote's default; unset: the default branch */
  base?: string
  /** the repo the commits landed in when it is not the one the lead's worktree is of, by name; unset: that one */
  repo?: string
  /** what the lead states against each acceptance line; empty when it states nothing */
  acceptance: AcceptanceEvidence
  /** the choices the lead states, stored as given on the shipped event; unset or empty: none */
  decided?: readonly string[]
  /** the ideas the lead states, stored as given on the shipped event; unset or empty: none */
  idea?: readonly string[]
  /** the figures of a measurement row, stored as given on the shipped event; unset or empty: none */
  measured?: readonly Measurement[]
  /** what caused the fault and which operation failed, as given: cut before they are stored */
  cause?: string
  operation?: string
  /** one sentence of what there is now, as the lead wrote it */
  result?: string
  /** the address to look at the change */
  look?: string
  /** where it runs, in words */
  live?: string
  /** whether the lead tried it in use or only tested it */
  tried?: 'live' | 'tested'
  /** who can see the change, as the lead wrote it: a word outside `SEEN_BY` is left out */
  seenBy?: string
  /** the picture file in base64; a bad one is left out, never refuses the ship */
  picture?: string
  /** why the ship carries no picture, for a project that declares `views`; stored as given */
  noPicture?: string
}

export interface ShipAnswer {
  /** `refused`: the gate's or the machine's error is in `detail`, and nothing moved */
  result: 'applied' | 'replayed' | 'refused'
  detail: string | null
  issue: Issue
  /** what the ship proved: its commits, and its review or the record that there was none */
  evidence: StoredEvidence[]
  /** a repeat of the call that states other lines than the first ship stored: the stored lines stand */
  acceptanceKept?: boolean
  /** a repeat of the call that states Decided or Idea lines other than the first ship stored: the stored lines stand */
  decidedKept?: boolean
  /** a measurement row shipped without figures, or an alert's Issue without a cause */
  notice?: string
  /** a repeat of the call that states another result, look, live, tried or picture than the first ship stored: the stored ones stand */
  shownKept?: boolean
  /** why the picture the call carried is not on the ship */
  pictureLeftOut?: string
  /** why the `seenBy` the call carried is not on the ship */
  seenByLeftOut?: string
}

/** The one repo whose pages the server knows the address of: its own Console's. */
export const CONSOLE_REPO = 'software-factory'

/**
 * The ship with its `look` as a whole address: a path is completed with the Console's for this server's own repo, and
 * refused for any other, whose page under that address would be a wrong link.
 */
function lookAddressed(consoleUrl: string, input: ShipInput, issueRepo: string): Result<ShipInput, string> {
  if (!input.look?.startsWith('/')) return ok(input)
  if (repoNameOf(input.repo ?? issueRepo) !== CONSOLE_REPO)
    return err(`ship refused: give the whole address: only ${CONSOLE_REPO}'s pages may be named by their path`)
  return ok({ ...input, look: new URL(input.look, consoleUrl).href })
}

const seenWord = (word: string | undefined): SeenBy | undefined => SEEN_BY.find((one) => one === word)

/** The answer's notice for a `seenBy` that is none of the words. */
const unknownSeen = (word: string | undefined): { seenByLeftOut?: string } =>
  word === undefined || seenWord(word)
    ? {}
    : { seenByLeftOut: `${JSON.stringify(word.slice(0, 60))} is none of ${SEEN_BY.join(', ')}` }

type Seen = { seenBy: SeenBy; seenByFrom?: 'code' } | undefined

/**
 * Who sees the change: the lead's word, else `nobody` where the code is certain of it (only library bumps or dependency
 * updates, or commits no deploy carries and no address to look at), else nothing.
 */
function seenOfShip(input: Pick<ShipInput, 'seenBy' | 'look'>, known: { upkeep: boolean; deploys: boolean }): Seen {
  const said = seenWord(input.seenBy)
  if (said) return { seenBy: said }
  return known.upkeep || (!known.deploys && !input.look) ? { seenBy: 'nobody', seenByFrom: 'code' } : undefined
}

/** What an owner gate's ship is refused with until its lead has submitted a Spec. */
const SPEC_OWED =
  "ship refused: this Issue carries the checkpoint `gate` and no Spec was submitted: hand over a one-page Spec with `factory artifact submit --kind spec`; only the owner's own verdict ends the wait: there is no default after the hours, so do not build before it"

/**
 * What a ship, or a close with outcome done, is refused with while the owner's annotations on its Specs and Concepts are
 * unanswered: each one named, with the verb that answers it. A close as dropped stays open.
 */
export function annotationsOwed(owed: readonly UndisposedAnnotation[], verb: 'ship' | 'close' = 'ship'): string {
  const cut = (quote: string) => (quote.length > 60 ? `${quote.slice(0, 59)}…` : quote)
  const list = owed.map((a) => `${a.id} on ${a.artifact} revision ${a.revision} (${JSON.stringify(cut(a.quote))})`)
  return `${verb} refused: ${owed.length} annotation(s) of the owner on this Issue's Spec or Concept have no disposition: ${list.join('; ')}. Answer each with \`factory artifact annotation-reply <artifact-id> <annotation-id> --attempt <n> --disposition applied|deferred|declined --note <text>\` (a deferral names the Issue or signal it filed, a decline its reason)`
}

/**
 * What a ship, or a close with outcome done, is refused with while marks the owner sent to the Issue are unanswered. It
 * waits only for the lead's answer, never for the owner. A close as dropped stays open.
 */
export function marksOwed(owed: readonly UndisposedMark[], verb: 'ship' | 'close' = 'ship'): string {
  const cut = (comment: string) => (comment.length > 60 ? `${comment.slice(0, 59)}…` : comment)
  const list = owed.map((mark) => `${mark.id} (${JSON.stringify(cut(mark.comment))})`)
  return `${verb} refused: ${owed.length} mark(s) of the owner on this Issue have no answer: ${list.join(', ')}; answer each with \`factory mark reply <id> --disposition applied|deferred|declined --note <what is true now>\``
}

/** `picture`: the name the picture is stored under, where one is. */
const sentenceField = (given: string | undefined): { result?: string } => {
  const sentence = resultSentence(given)
  return sentence ? { result: sentence.text } : {}
}

/** A landed change that waits for its project's next release (`deploy.cadence`). */
interface AwaitedRelease {
  commit: string
  urgent?: ReleaseUrgency
  /** the project that releases it, by name */
  repo: string
  /** it waits for the one full test run of its plan, not for a release */
  tests?: true
}

const shipped = (
  input: Omit<ShipInput, 'picture' | 'seenBy'>,
  seen?: Seen,
  picture?: string,
  release?: AwaitedRelease,
): AnyIssueEvent => ({
  kind: 'shipped',
  payload: {
    attempt: input.attempt,
    ...sentenceField(input.result),
    ...(input.decided?.length ? { decided: [...input.decided] } : {}),
    ...(input.idea?.length ? { idea: [...input.idea] } : {}),
    ...(input.measured?.length ? { measured: [...input.measured] } : {}),
    ...causeOf(input),
    ...(input.look ? { look: input.look } : {}),
    ...(input.live ? { live: input.live } : {}),
    ...(input.tried ? { tried: input.tried } : {}),
    ...seen,
    ...(picture ? { picture } : {}),
    ...(input.noPicture ? { noPicture: input.noPicture } : {}),
    ...(release ? { release } : {}),
  },
  actor: 'lead',
})

/** Whether a repeat states a result, look, live, tried, seenBy, picture or no-picture the stored `shipped` event does not hold. */
function statesOtherShown(
  payload: unknown,
  input: Pick<ShipInput, 'result' | 'look' | 'live' | 'tried' | 'seenBy' | 'picture' | 'noPicture'>,
): boolean {
  const stored = (payload ?? {}) as {
    result?: unknown
    look?: unknown
    live?: unknown
    tried?: unknown
    seenBy?: unknown
    picture?: unknown
    noPicture?: unknown
  }
  const picture = input.picture === undefined ? null : readPicture(input.picture)
  const stated = { ...input, result: resultSentence(input.result)?.text, seenBy: seenWord(input.seenBy) }
  return (
    (['result', 'look', 'live', 'tried', 'seenBy', 'noPicture'] as const).some(
      (field) => stated[field] !== undefined && stated[field] !== stored[field],
    ) ||
    (picture?.ok === true && picture.value.name !== stored.picture)
  )
}

/** Writes the ship's picture, before the ship's transaction opens: its stored name, or why it is left out. */
async function storePicture(
  deps: ShipDeps,
  base64: string,
): Promise<{ name: string; leftOut?: undefined } | { name?: undefined; leftOut: string }> {
  const picture: Result<Picture, string> = readPicture(base64)
  if (!picture.ok) return { leftOut: picture.error }
  const put = await deps.pictures.put(picture.value)
  return put.ok ? { name: picture.value.name } : { leftOut: put.error.detail }
}

/** The lines an accepted ship stored, empty where it stored none. */
function storedLines(evidence: readonly StoredEvidence[]): readonly { status: string; text: string }[] {
  const line = evidence.find((one): one is Extract<StoredEvidence, { kind: 'acceptance' }> => one.kind === 'acceptance')
  return line?.payload.statements ?? []
}

const sameTexts = (stored: unknown, stated: readonly string[] | undefined): boolean => {
  const have = Array.isArray(stored) ? stored : []
  const want = stated ?? []
  return have.length === want.length && have.every((text, i) => text === want[i])
}

/** Whether a repeat states Decided, Idea, measured, cause or operation the stored `shipped` event does not hold: an event is never rewritten. */
function statesOtherLines(
  payload: unknown,
  input: Pick<ShipInput, 'decided' | 'idea' | 'measured' | 'cause' | 'operation'>,
): boolean {
  const stored = (payload ?? {}) as {
    decided?: unknown
    idea?: unknown
    measured?: readonly Measurement[]
    cause?: unknown
    operation?: unknown
  }
  const cause = causeOf(input)
  if ((['cause', 'operation'] as const).some((field) => cause[field] !== undefined && cause[field] !== stored[field]))
    return true
  const stated = (input.decided?.length ?? 0) + (input.idea?.length ?? 0) + (input.measured?.length ?? 0) > 0
  return (
    stated &&
    !(
      sameTexts(stored.decided, input.decided) &&
      sameTexts(stored.idea, input.idea) &&
      sameTexts(stored.measured?.map(figures), input.measured?.map(figures))
    )
  )
}

const figures = (m: Measurement): string => JSON.stringify([m.figure, m.before, m.target, m.now, m.verdict])

/**
 * Whether an alert filed the Issue. `filedByAlert` alone is also true for a request's or a loop's finding, which keeps
 * its fingerprint as a first subject: only an alert leaves a `down` behind that subject.
 */
async function alertStandsBehind(stores: { work: WorkStore; intake: AlertFiled }, issueId: IssueId): Promise<boolean> {
  const subjects = await stores.intake.subjectsOfIssue(issueId)
  const first = [...subjects].sort((a, b) => a.id - b.id)[0]
  if (!first || !filedByAlert((await stores.work.history(issueId)) ?? [], subjects)) return false
  return (await stores.intake.alertFacts(issueId)).some((alert) => alert.subject === first.subject)
}

/**
 * The notice of an accepted ship or a close, from the stored event: a measuring row without figures (a ship and a close
 * as done), an Issue an alert filed without a cause, and a ship (`sentence`) that names no result or a cut one. A record that is missing is said, never refused.
 */
export async function recordNotices(
  stores: { work: WorkStore; planning: MeasureReads; intake: AlertFiled },
  input: { issueId: IssueId; payload: unknown; measures: boolean; sentence?: { given: string | undefined } },
): Promise<{ notice?: string }> {
  const stored = (input.payload ?? {}) as { measured?: unknown; cause?: unknown; result?: unknown }
  const notices: string[] = []
  if (input.sentence) {
    if (!stored.result) notices.push(NO_RESULT_NOTICE)
    else if (resultSentence(input.sentence.given)?.cut) notices.push(CUT_RESULT_NOTICE)
  }
  if (input.measures && !stored.measured && (await measuresRow(stores.planning, input.issueId)))
    notices.push(UNMEASURED_NOTICE)
  if (!stored.cause) {
    if (await alertStandsBehind(stores, input.issueId)) notices.push(CAUSELESS_NOTICE)
  }
  return notices.length > 0 ? { notice: notices.join('\n') } : {}
}

/** Said while the Issue waits for its release, so the lead neither deploys nor stays. */
const RELEASE_WAIT_NOTICE =
  'landed, waits for its release: the factory deploys this project on its own timer and starts the Watch then. Deploy nothing and end the turn.'

const TESTS_WAIT_NOTICE =
  'landed, waits for the one full test run of its plan, which starts after the last row has landed; the rows after this one start now. The factory starts the Watch once that run has judged your change. End the turn.'

const withReleaseWait = (issue: Issue, said: { notice?: string }): { notice?: string } => {
  const { wait } = issue
  if (wait?.reason !== 'release') return said
  return { notice: [wait.tests ? TESTS_WAIT_NOTICE : RELEASE_WAIT_NOTICE, said.notice].filter(Boolean).join('\n') }
}

const sameLines = (
  stored: readonly { status: string; text: string }[],
  stated: readonly { status: string; text: string }[],
) =>
  stored.length === stated.length &&
  stored.every((line, i) => line.status === stated[i]?.status && line.text === stated[i]?.text)

/** What recording the event came to, for the answer: a replay of a refusal is a refusal. */
function resultOf(recorded: Recorded): ShipAnswer['result'] {
  if (recorded.result === 'applied') return 'applied'
  if (recorded.result === 'replayed') return recorded.event.result === 'applied' ? 'replayed' : 'refused'
  return 'refused'
}

/**
 * Where an attempt's work is, for git and for make: the directory the lead's package located (an Issue names its repo,
 * which is a name inside the allowed roots), the lead's branch and its cut. With no lead on record the Issue's own repo
 * is the directory, and nothing is known of a branch.
 */
export async function checkoutOf(
  checkout: LeadCheckout,
  issue: { id: IssueId; repo: string },
  attempt: number,
): Promise<
  Result<{ repo: string; branch: string | null; cut: string | null; issueCut: string | null; branches: BranchCut[] }>
> {
  const found = await checkout.of(issue.id, attempt)
  if (!found.ok) return found
  return ok({
    repo: found.value?.repo ?? issue.repo,
    branch: found.value?.branch ?? null,
    cut: found.value?.cut ?? null,
    issueCut: found.value?.issueCut ?? null,
    branches: found.value?.branches ?? [],
  })
}

/**
 * The commits a ship stands for: the ones the lead named, or, where it named none, what of the Issue's branches git
 * finds on the default branch. A refusal names the step that is missing.
 */
async function shipCommits(
  deps: ShipDeps,
  issue: Issue,
  input: ShipInput,
  where: { repo: string; branch: string | null; branches: readonly BranchCut[] },
): Promise<Result<readonly string[], string>> {
  if (input.commits.length > 0) return ok(input.commits)
  const branch = where.branch ?? "the lead's branch"
  const none = `ship names no merged commit and ${branch} holds none since its cut: commit the work and land it (the order "Land" of your brief), or close the Issue with \`factory issue close\` if it needs no commit; work already on the default branch under a sha git cannot tie to the branch ships with \`--commit <sha>\``
  if (where.branches.length === 0) return err(none)
  const found = await deps.commits.landed({
    repo: where.repo,
    branches: where.branches,
    ...(input.base ? { base: input.base } : {}),
  })
  if (!found.ok) {
    const { kind, detail } = found.error
    return err(kind === 'refused' ? detail : `the landed commits could not be read: ${detail}`)
  }
  if (found.value.commits.length > 0) return ok(found.value.commits)
  if (!found.value.held) return err(none)
  return err(
    `nothing of ${branch} is on ${found.value.base} yet: land it first with \`factory land\` in the worktree (the order "Land" of your brief), then ship again`,
  )
}

const tierWord = (word: string): Tier | null => TIERS.find((tier) => tier === word) ?? null
const effortWord = (word: string): Effort | null => EFFORTS.find((effort) => effort === word) ?? null

/**
 * The seat a review ran on, as agw's own `routed` answer names it: the tier and effort words of its route table. Where
 * agw named a model id or no seat, the review has none: the factory records what agw said and chooses nothing.
 */
function seatOfRouted(
  routed: { model: string; effort: string } | null,
): { role: 'reviewer'; tier: Tier; effort: Effort } | null {
  const tier = routed ? tierWord(routed.model) : null
  const effort = routed ? effortWord(routed.effort) : null
  return tier && effort ? { role: 'reviewer', tier, effort } : null
}

/**
 * The review evidence with its reviews' records: each covering thread of agw's ledger, with the seat agw named for it. A
 * ledger that cannot be read leaves the evidence as it is; a record is a measure and never a gate.
 */
async function withThreads(
  deps: ShipDeps,
  input: { repo: string; review: ReviewEvidence; jobs: readonly string[] },
): Promise<ReviewEvidence> {
  if (!deps.review.threads || input.jobs.length === 0) return input.review
  const read = await deps.review.threads({ repo: input.repo, jobs: input.jobs })
  if (!read.ok) return input.review
  return {
    ...input.review,
    threads: read.value.map(({ routed, ...thread }) => {
      const seat = seatOfRouted(routed)
      return { ...thread, routed, ...(seat ? { seat } : {}) }
    }),
  }
}

/**
 * The directory a ship's commits are read in. A ship that names another repo reads it there, and knows no branch and no
 * cut: it must name its commits, and none older than the Issue counts.
 */
async function shippedIn(
  deps: ShipDeps,
  input: ShipInput,
  own: { issueRepo: string; repo: string },
): Promise<Result<{ elsewhere: { name: string; repo: string } | null }, string>> {
  if (!input.repo) return ok({ elsewhere: null })
  // A member of the Issue's own home project wins over a repo of the same name elsewhere, and is stored by the name that
  // finds it again (`home/repos/some-service`).
  const member = await deps.member?.(own.issueRepo, input.repo)
  const name = member ?? input.repo
  const named = await deps.repos.locate(name)
  if (!named.ok) return err(named.error.detail)
  const mine = await deps.repos.locate(own.repo)
  if (mine.ok && mine.value === named.value) return ok({ elsewhere: null })
  // The refusal names no repo: it is stored on the Issue.
  if (!member && (await deps.intoWork({ issueRepo: own.issueRepo, repo: name, directory: named.value })))
    return err('--repo names a work repository and this Issue is not in one: file the work as an Issue of that repo')
  if (input.commits.length === 0)
    return err(
      `--repo ${input.repo} names no commit: nothing of this Issue's branches is looked for in another repo; add --commit <sha>, the commit the land put on its default branch`,
    )
  return ok({ elsewhere: { name, repo: named.value } })
}

/**
 * A met line on a workflow cites a successful run of it on the shipped head: GitHub is asked for the Actions runs of the
 * head (the commit that merged the change, and the pull request's head, which a workflow filtered to pull requests ran
 * for), and a met line that names a workflow the ship touched, is no static check of it (`isStaticCheck`) and has no run
 * is stored as not met (`proveWorkflows`); a run the line names by its id stands in for it (`citedRunIds`), and where a
 * newer push cancelled the head's run, a successful run on a later commit that contains it does (`supersededWorkflows`), and
 * so does a later hand-started run of a workflow no push ran on the head (`handStartedWorkflows`). Asked only when the ship touched a workflow and states a met line; runs that cannot be read leave the lines as stated (NL23).
 */
async function provenAcceptance(
  deps: ShipDeps,
  input: {
    repo: string
    acceptance: AcceptanceEvidence
    commits: CommitsEvidence
    prHead?: string | null
    base?: string | undefined
  },
): Promise<AcceptanceEvidence> {
  const workflows = input.commits.workflows ?? []
  if (workflows.length === 0 || !input.acceptance.statements.some((line) => line.status === 'met'))
    return input.acceptance
  const heads = [
    ...new Set(
      [input.commits.mergedSha ?? input.commits.landedAt, input.commits.head?.sha, input.prHead].filter(
        (sha): sha is string => typeof sha === 'string' && sha.length > 0,
      ),
    ),
  ]
  const runIds = citedRunIds(input.acceptance.statements, workflows)
  if (heads.length === 0 && runIds.length === 0) return input.acceptance
  const headRuns = await deps.ci.workflowRuns({ repo: input.repo, shas: heads })
  // each named run is asked for alone: one that cannot be read leaves only the lines that name it as stated
  const named = await Promise.all(
    runIds.map((id) => deps.ci.workflowRuns({ repo: input.repo, shas: [], runIds: [id] })),
  )
  const runs = headRuns.ok ? [...headRuns.value, ...named.flatMap((one) => (one.ok ? one.value : []))] : null
  const unread = runIds.flatMap((id, index) => (named[index]?.ok ? [] : [id]))
  const shipped = input.commits.mergedSha ?? input.commits.landedAt
  const superseded = runs && shipped ? supersededWorkflows({ workflows, runs, heads, shipped }) : []
  const byHand = runs && shipped ? handStartedWorkflows({ workflows, runs, heads }) : []
  const asked = [
    ...superseded.map((path) => ({ path, event: 'push' as const })),
    ...byHand.map((path) => ({ path, event: 'workflow_dispatch' as const })),
  ].filter(({ path }) =>
    input.acceptance.statements.some((line) => line.status === 'met' && namesWorkflow(line.text, path)),
  )
  const answers = await Promise.all(
    asked.map(async ({ path, event }) => ({
      path,
      answer: await deps.ci.greenAfter({
        repo: input.repo,
        sha: shipped ?? '',
        path,
        event,
        ...(input.base ? { base: input.base } : {}),
      }),
    })),
  )
  const later = answers.flatMap(({ answer }) => (answer.ok && answer.value ? [answer.value] : []))
  const unreadLater = answers.flatMap(({ path, answer }) => (answer.ok ? [] : [path]))
  return proveWorkflows({ acceptance: input.acceptance, workflows, runs, heads, unread, later, unreadLater })
}

/** The directory of the repo a stored ship's commits are in: the one it named, or the lead's checkout's. */
async function repoOfShip(
  deps: ShipDeps,
  issue: Issue,
  input: ShipInput,
  commits: CommitsEvidence,
): Promise<string | null> {
  if (commits.repo) {
    const named = await deps.repos.locate(commits.repo)
    return named.ok ? named.value : null
  }
  const checkout = await checkoutOf(deps.checkout, issue, input.attempt)
  return checkout.ok ? checkout.value.repo : null
}

/** The gate's verdict, and the commits the ship stands for: the ones named, or the ones git found landed. */
interface Judged {
  verdict: ShipVerdict
  reported: readonly string[]
  /** the deployed commit the ship's own proof saw holding the change; unset: nothing was proven */
  seenLive?: string
  /** set where the project releases on a cadence and its live version was not seen holding the change */
  release?: AwaitedRelease
}

/** The git and agw reads of a ship: outside any transaction, the lead's call waits for them. */
async function judge(
  deps: ShipDeps,
  issue: Issue,
  input: ShipInput,
  context: {
    afterCiRegression: boolean
    afterAlert: readonly string[] | null
    filedAt: Date | null
  },
): Promise<Judged> {
  const refuse = (why: string): Judged => ({
    verdict: { accepted: false, error: `ship refused: ${why}` },
    reported: input.commits,
  })
  const checkout = await checkoutOf(deps.checkout, issue, input.attempt)
  if (!checkout.ok) return refuse(`the lead's checkout could not be read: ${checkout.error.detail}`)
  const located = await shippedIn(deps, input, { issueRepo: issue.repo, repo: checkout.value.repo })
  if (!located.ok) return refuse(located.error)
  const { elsewhere } = located.value
  const repo = elsewhere?.repo ?? checkout.value.repo
  const named = await shipCommits(deps, issue, input, checkout.value)
  if (!named.ok) return refuse(named.error)
  const reported = named.value
  const answer = (verdict: ShipVerdict): Judged => ({ verdict, reported })
  // An alert regressed the last ship and still fires: the same commits read the same alert. A monitor that cannot be read never refuses.
  if (context.afterAlert && deps.alertsDown && addsNoCommit(reported, context.afterAlert)) {
    const down = await deps.alertsDown(issue.id)
    if (down.length > 0) return answer({ accepted: false, error: alertStillDown(down) })
  }
  const commits = await deps.commits.read({
    repo,
    branch: elsewhere ? null : checkout.value.branch,
    cut: elsewhere ? null : checkout.value.cut,
    since: elsewhere ? null : checkout.value.issueCut,
    ...(!elsewhere && checkout.value.branches.length > 0 ? { branches: checkout.value.branches } : {}),
    ...(elsewhere && context.filedAt ? { notBefore: context.filedAt } : {}),
    reported,
    ...(input.base ? { base: input.base } : {}),
  })
  // agw is asked only for what git found on the default branch; any failure of it is a recorded absence, never a refusal (NL23).
  // The review (agw, minutes under load) and the CI (GitHub) are independent: asked together, so a slow review keeps the
  // whole of its limit instead of what the CI read left of the call.
  const readReview = async (): Promise<ReviewOutcome> => {
    if (!commits.ok || commits.value.reviewRanges.length === 0) return { read: null, problem: null }
    const read = await deps.review.read({
      repo,
      ranges: commits.value.reviewRanges,
      issue: issueNumber(issue.id),
    })
    return read.ok
      ? { read: read.value, problem: null }
      : { read: null, problem: `review could not be read: ${read.error.detail}` }
  }
  // GitHub is asked as agw is: a failure is a recorded `unknown`, never a refusal (NL23).
  // A project that ships by push has no pull request: its ship records no CI at all, which no friction counts.
  const project = await deps.projects.checksOf(repo, input.base)
  // A base's file is a git read: without it the CI hold and the deploy check below would be skipped unsaid.
  if (!project.ok && input.base)
    return refuse(`the project file of ${input.base} could not be read: ${project.error.detail}; ship again`)
  const readCi = async (): Promise<CiOutcome | null> => {
    if (!commits.ok) return { read: null, problem: null }
    if (project.ok && !project.value.ci) return null
    const { commits: landed, branchCommits = [], mergedSha } = commits.value
    const read = await deps.ci.ofShip({ repo, commits: [...landed, ...branchCommits], mergedSha })
    return read.ok
      ? { read: read.value, problem: null }
      : { read: null, problem: `CI could not be read: ${read.error.detail}` }
  }
  const [review, ci] = await Promise.all([readReview(), readCi()])
  const verdict = judgeShip({
    ...(elsewhere ? { elsewhere: elsewhere.name } : {}),
    reported,
    commits,
    review,
    ci,
    acceptance: input.acceptance,
    ...(project.ok && project.value.deployPaths ? { deployPaths: project.value.deployPaths } : {}),
    ...(project.ok && project.value.views ? { views: project.value.views } : {}),
    // a picture the store leaves out later still counts: a bad file never refuses a ship
    pictured: input.picture !== undefined || input.noPicture !== undefined,
  })
  if (!verdict.accepted) return answer(verdict)
  // The last Watch regressed on the default branch's CI: a ship is held while that CI is still red for the commit it
  // landed at and no later commit that contains it is green. A CI that cannot be read never refuses (NL23).
  const landedAt = verdict.commits.mergedSha ?? verdict.commits.landedAt
  if (context.afterCiRegression && landedAt && project.ok && project.value.ci) {
    const state = await deps.ci.ofCommit({ repo, sha: landedAt })
    if (state.ok && state.value.status === 'red') {
      const cleared = await deps.ci.clearedBy({ repo, sha: landedAt, ...(input.base ? { base: input.base } : {}) })
      const refusal = cleared.ok ? ciStillRed(state.value, landedAt, cleared.value) : null
      if (refusal) return answer({ accepted: false, error: refusal })
    }
  }
  // The Watch would fail on a landed commit the deployed version lacks: say so now, with the missing step. Only a version
  // that is readable and lacks the commit refuses; one that cannot be read is the Watch's to report, never the ship's.
  // The lead is held to the Issue's own newest land, which another lead's later merge does not move; the tip only where
  // git found none on the default branch's line.
  const deployedAt =
    (commits.ok ? commits.value.deployAt : null) ?? verdict.commits.mergedSha ?? verdict.commits.landedAt
  let seenLive: string | undefined
  let release: AwaitedRelease | undefined
  if (deployedAt && verdict.commits.deploys && project.ok && project.value.deployMode === 'make') {
    const ran = await deps.proof.run(
      {
        repo,
        makeVerify: false,
        probes: [],
        ...(input.base ? { base: input.base } : {}),
        version: {
          landedAt: deployedAt,
          commits: verdict.commits.commits,
          ...(project.value.deployPaths ? { deployPaths: project.value.deployPaths } : {}),
        },
      },
      deps.signal,
    )
    const lacking = ran.ok ? ran.value.find((check) => check.name === 'deployed version' && check.lacks) : undefined
    seenLive = ran.ok ? ran.value.find((check) => check.name === 'deployed version' && check.ok)?.deployed : undefined
    if (project.value.cadence && !input.base) {
      // the release loop deploys it, and reads the version again: one that could not be read here waits as well
      const urgent = seenLive ? null : await deps.urgency?.({ issue, repo: project.value.cadence.project })
      if (!seenLive)
        release = { commit: deployedAt, repo: project.value.cadence.project, ...(urgent ? { urgent } : {}) }
    } else if (lacking)
      return answer({ accepted: false, error: notDeployed(lacking.detail, elsewhere?.name ?? repoNameOf(issue.repo)) })
  }
  const batch = project.ok ? project.value.batch : undefined
  if (!release && landedAt && batch && !input.base) {
    const together = await deps.testsWait?.({ issue, repo, sha: landedAt, batch })
    // what may not wait keeps the repo's own rule: its watch begins now, and its plan holds no run back from it
    if (together && !(await deps.urgency?.({ issue, repo: together })))
      release = { commit: landedAt, repo: together, tests: true }
  }
  const proven = answer({
    ...verdict,
    acceptance: await provenAcceptance(deps, {
      repo,
      acceptance: verdict.acceptance,
      commits: verdict.commits,
      prHead: ci?.read?.headSha,
      base: input.base,
    }),
    review: await withThreads(deps, { repo, review: verdict.review, jobs: review.read?.jobs ?? [] }),
  })
  return { ...proven, ...(seenLive ? { seenLive } : {}), ...(release ? { release } : {}) }
}

/**
 * The key of the `shipped` event this call stands for. A call the machine refused (the Issue waited for an Errand) stored
 * its refusal under the call's key, and the same call again would replay that refusal for ever, though the wait has
 * ended since: a refused or ignored call is decided again, under the next key in line (`ship-1`, `ship-1:retry:1`, ...).
 * An applied one is the answer of every repeat.
 */
async function shipKey(work: WorkStore, input: ShipInput): Promise<Key> {
  const base = key('shipped', input.issueId, input.attempt, input.call)
  for (let retry = 0; ; retry++) {
    const candidate = retry === 0 ? base : key('shipped', input.issueId, input.attempt, input.call, 'retry', retry)
    const stored = await work.eventByKey(candidate)
    if (!stored || stored.result === 'applied') return candidate
  }
}

/**
 * The lead's `ship`. The merged commits are checked outside any transaction: git for where they landed, agw for the
 * review, GitHub for the CI of its pull request. A ship the gate refuses is stored as refused with the verb's error and moves nothing. An accepted one records
 * `shipped` on the Issue (which plans the watch), its commits as evidence, its review as evidence or the record
 * that there was none, and what it states of the acceptance, in one transaction. The same call again gets the first answer without asking git;
 * where that ship stated nothing of the acceptance, the lines of the repeat fill it in; a repeat that states other lines
 * than the stored ones keeps the stored ones and the answer says so (`acceptanceKept`).
 */
export async function shipIssue(
  deps: ShipDeps,
  given: ShipInput,
): Promise<Result<ShipAnswer, IssueWriteError | PortError>> {
  const loaded = await deps.uow.run(async ({ work, quality }) => {
    const history = await work.history(given.issueId)
    if (!history) return err<IssueWriteError>({ kind: 'unknown_issue', issueId: given.issueId })
    const issue = replay(given.issueId, history)
    const eventKey = await shipKey(work, given)
    const view = await quality.view(given.issueId)
    const stored = view.ships.find((ship) => ship.eventKey === eventKey)?.evidence.find((one) => one.kind === 'commits')
    return ok({
      eventKey,
      issue,
      accepted: await quality.shipAccepted(eventKey),
      storedCommits: stored?.kind === 'commits' ? stored.payload : null,
      specOwed: issue.checkpoint === 'gate' && !(await quality.specSubmitted(given.issueId)),
      annotationsOwed: await quality.undisposedAnnotations(given.issueId),
      marksOwed: await quality.undisposedMarks(given.issueId),
      afterCiRegression: regressedOnCi(view.watches),
      afterAlert: afterAlertRegression(history, view.watches, view.ships),
      filedAt: history[0]?.at ?? null,
      upkeep:
        (await quality.onlyUpkeepFindings(given.issueId)) ||
        // a library's own release files its bump with no loop finding: its title and filing source say what it is
        releaseBumpOf(issue.title, filedSource(history[0]?.payload)) !== null,
    })
  })
  if (!loaded.ok) return loaded
  const {
    eventKey,
    issue,
    accepted,
    storedCommits,
    specOwed,
    annotationsOwed: owed,
    marksOwed: unanswered,
    afterCiRegression,
    afterAlert,
    filedAt,
    upkeep,
  } = loaded.value

  const addressed = lookAddressed(deps.consoleUrl, given, issue.repo)
  if (!addressed.ok) return ok({ result: 'refused', detail: addressed.error, issue, evidence: [] })
  const input = addressed.value

  if (accepted) {
    // The lines a repeat fills in are held to the same runs as the first ship's: its stored commits say which workflows it touched.
    const repoOf =
      storedCommits && input.acceptance.statements.length > 0
        ? await repoOfShip(deps, issue, input, storedCommits)
        : null
    const stated =
      storedCommits && repoOf
        ? await provenAcceptance(deps, {
            repo: repoOf,
            acceptance: input.acceptance,
            commits: storedCommits,
            base: input.base,
          })
        : input.acceptance
    return deps.uow.run(async ({ work, quality, planning, intake }) => {
      // the stored event stands: a repeat writes no picture and records nothing new
      const recorded = await recordIn(work, deps, { issueId: input.issueId, key: eventKey, event: shipped(input) })
      if (!recorded.ok) return recorded
      if (stated.statements.length > 0) await quality.stateAcceptance(eventKey, stated)
      const ship = (await quality.view(input.issueId)).ships.find((one) => one.eventKey === eventKey)
      const evidence = ship?.evidence ?? []
      const stored = storedLines(evidence)
      const acceptanceKept = stored.length > 0 && stated.statements.length > 0 && !sameLines(stored, stated.statements)
      const decidedKept = recorded.value.result === 'replayed' && statesOtherLines(recorded.value.event.payload, input)
      const shownKept = recorded.value.result === 'replayed' && statesOtherShown(recorded.value.event.payload, input)
      return ok({
        result: resultOf(recorded.value),
        detail: recorded.value.event.detail,
        issue: recorded.value.issue,
        evidence,
        ...(shownKept ? { shownKept } : {}),
        ...unknownSeen(input.seenBy),
        ...(acceptanceKept ? { acceptanceKept } : {}),
        ...(decidedKept ? { decidedKept } : {}),
        ...(resultOf(recorded.value) === 'refused'
          ? {}
          : withReleaseWait(
              recorded.value.issue,
              await recordNotices(
                { work, planning, intake },
                {
                  issueId: input.issueId,
                  payload: recorded.value.event.payload,
                  measures: true,
                  sentence: { given: input.result },
                },
              ),
            )),
      })
    })
  }

  const { verdict, reported, seenLive, release }: Judged = specOwed
    ? { verdict: { accepted: false, error: SPEC_OWED }, reported: input.commits }
    : owed.length > 0
      ? { verdict: { accepted: false, error: annotationsOwed(owed) }, reported: input.commits }
      : unanswered.length > 0
        ? { verdict: { accepted: false, error: marksOwed(unanswered) }, reported: input.commits }
        : await judge(deps, issue, input, { afterCiRegression, afterAlert, filedAt })
  // a file write, so before the transaction; one the ship then never names is the clean-up's
  const picture = verdict.accepted && input.picture !== undefined ? await storePicture(deps, input.picture) : null
  const seen = verdict.accepted ? seenOfShip(input, { upkeep, deploys: verdict.commits.deploys }) : undefined
  const event = shipped(input, seen, picture?.name, release)
  return deps.uow.run<ShipAnswer, IssueWriteError>(async ({ work, quality, planning, intake }) => {
    const at = deps.clock.now()
    const ship = {
      id: deps.ids.next('ship'),
      issueId: input.issueId,
      attempt: input.attempt,
      eventKey,
      at,
      reported,
    }
    if (!verdict.accepted) {
      await quality.recordShip({ ...ship, result: 'refused', detail: verdict.error }, [])
      // A light lead's second refused ship moves it up; the answer is still the refusal.
      const moved = await moveUpIfDue({ work, quality }, deps, { issueId: input.issueId })
      if (!moved.ok) return moved
      return ok({ result: 'refused', detail: verdict.error, issue, evidence: [] })
    }
    const recorded = await recordIn(work, deps, { issueId: input.issueId, key: eventKey, event })
    if (!recorded.ok) return recorded
    const result = resultOf(recorded.value)
    if (result === 'refused') {
      // The machine said no (the Issue is closed, or it is another attempt): the refusal is the verb's error.
      const detail = recorded.value.event.detail
      await quality.recordShip({ ...ship, result: 'refused', detail: detail ?? 'the Issue refused the ship' }, [])
      const moved = await moveUpIfDue({ work, quality }, deps, { issueId: input.issueId })
      if (!moved.ok) return moved
      return ok({ result, detail, issue: recorded.value.issue, evidence: [] })
    }
    const evidence: StoredEvidence[] = [
      { id: deps.ids.next('evidence'), kind: 'commits', payload: verdict.commits },
      { id: deps.ids.next('evidence'), kind: 'review', payload: verdict.review },
      { id: deps.ids.next('evidence'), kind: 'acceptance', payload: verdict.acceptance },
      ...(verdict.ci ? [{ id: deps.ids.next('evidence'), kind: 'ci' as const, payload: verdict.ci }] : []),
    ]
    await quality.recordShip({ ...ship, result: 'accepted', detail: null }, evidence)
    if (seenLive) await quality.sawLive(eventKey, { at, by: 'ship', commit: seenLive })
    const notice = await recordNotices(
      { work, planning, intake },
      {
        issueId: input.issueId,
        payload: recorded.value.event.payload,
        measures: true,
        sentence: { given: input.result },
      },
    )
    return ok({
      result,
      detail: null,
      issue: recorded.value.issue,
      evidence,
      ...withReleaseWait(recorded.value.issue, notice),
      ...(picture?.leftOut ? { pictureLeftOut: picture.leftOut } : {}),
      ...unknownSeen(input.seenBy),
    })
  })
}
