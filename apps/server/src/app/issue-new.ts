import {
  cleanBody,
  cleanText,
  type Filer,
  notBeforeMs,
  parseCure,
  parseSeat,
  type ResolvedSeat,
} from '@software-factory/contract'
import type { CheckpointStore, CollectionStore } from '../domains/checkpoints/ports.ts'
import { planStatus, slateOf } from '../domains/planning/slate.ts'
import { projectOf, repoNameOf, repoTextOf } from '../domains/planning/sync.ts'
import type { Issue } from '../domains/work/issue.ts'
import { factsOf, type Sheet, sheetText } from '../kernel/sheet.ts'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { type CollabActor, isThreadActor } from '../kernel/events.ts'
import type { IssueId } from '../kernel/ids.ts'
import { key } from '../kernel/keys.ts'
import { givenName, unnamedNotice } from '../kernel/name.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { fileIn, type IssueWriteError, recordIn } from './issues.ts'
import { noteHis } from './issue-owner.ts'
import type { HisMessage } from './threads.ts'
import { cureRefusal } from './limit-cures.ts'
import { attachReport, type FiledReportDeps, type StoredReport, storeReportBlob } from './filed-report.ts'
import { laterPlansOf } from './plan-later.ts'
import { addEdges } from './planning-chain.ts'
import { setupBlocker, type SetupPolicy } from './issue-setup.ts'
import type { PlanningDeps, PlanningError, PlanningStores } from './planning-deps.ts'
import { resolveSeat, type SeatRefused, type SeatRoles } from './seat.ts'
import type { UnitOfWork } from './unit-of-work.ts'

export interface NewIssueInput {
  /** an absolute path inside a source root, or a repo's directory name */
  repo: string
  title: string
  /** the short name as given; none: made from the title when it is read */
  name?: string | undefined
  facts?: Record<string, unknown> | undefined
  /** the lead's seat as the request gave it, unchecked: `{tier, effort}` or `{role}` */
  seat?: Record<string, unknown> | undefined
  /** the resource, already a valid lane name */
  lane?: string | undefined
  /** `gate`: the lead owes a Spec only the owner's verdict ends; `spec` is read as none */
  checkpoint?: 'spec' | 'gate' | undefined
  /** a document the filer wrote (markdown): stored as a Report of the Issue, named in its brief; nothing waits on it */
  spec?: string | undefined
  /** its title; default: the first `# ` heading, else the Issue's title */
  specTitle?: string | undefined
  text?: string | undefined
  /** a repeated key files nothing again */
  key?: string | undefined
  source: 'request' | 'alert'
  after: readonly IssueId[]
  /** waits for nothing, and says so: like a non-empty `after`, it states the edges, so settling adds none */
  alone?: boolean | undefined
  /** dated work, in a plan row's `not_before` format: stored as its instant, and no lead is admitted before it */
  notBefore?: string | undefined
  /** the plan it belongs to, as `<project>/<plan>`: it must be synced and not closed */
  plan?: string | undefined
  /** the limit the Issue cures, as `<limit>[:<project>]` (`limit_cures`) */
  cures?: string | undefined
  /** who files it: the owner, the orchestrator for him, a member or a chat's agent as itself (a filing is not a touch either way), or a loop of the factory */
  actor: CollabActor | 'factory'
  /** the owner's message the agent of a chat follows: its text is added as a note of his */
  his?: HisMessage | null | undefined
  /** the calling session, as the request said it; absent when it said none */
  filer?: Filer | undefined
}

export type NewIssueError =
  /** the repo is not a directory inside the allowed roots (`realpath` on both sides): nothing is stored */
  | { kind: 'repo_outside_roots'; detail: string }
  | { kind: 'unknown_plan'; detail: string }
  | { kind: 'plan_not_open'; detail: string }
  | SeatRefused
  | PlanningError
  | IssueWriteError

export interface NewIssued {
  issue: Issue
  /** false when the key was filed before */
  filed: boolean
  /** its plan's place on the slate (null: unranked); absent outside a plan */
  planRank?: number | null
  /** one line the filer reads when the filing was changed on the way in (source alert from the orchestrator) */
  notice?: string
  /** one line on why the Issue's seat is not the one asked for */
  seatNotice?: string
}

/** The line an orchestrator's `--source alert` filing answers with: it is filed as a bug and stops no repo. */
export const ALERT_NOTICE =
  'filed as a bug: only a monitor or the owner stops a repo with an incident; raise its priority with factory issue prio <id> <value>'

/**
 * What a hand-filed Issue is. `source: alert` is an incident, the Issue that stops its repo's other work, under the
 * owner's own token only; the orchestrator's alert is a bug, so nothing waits behind it.
 */
export function filedAs(input: Pick<NewIssueInput, 'source' | 'actor' | 'his'>): {
  kind: 'incident' | 'bug' | 'feature' | 'chore'
  origin: 'application' | 'you' | 'factory'
  notice?: string
} {
  // a loop's own filing is upkeep, never an incident
  if (input.actor === 'factory') return { kind: 'chore', origin: 'factory' }
  // a chat's agent files his work when it follows a message of his, else its own; never an incident
  if (isThreadActor(input.actor)) {
    return { kind: input.source === 'alert' ? 'bug' : 'feature', origin: input.his ? 'you' : 'factory' }
  }
  if (input.source !== 'alert') return { kind: 'feature', origin: 'you' }
  if (input.actor === 'owner') return { kind: 'incident', origin: 'application' }
  return { kind: 'bug', origin: 'you', notice: ALERT_NOTICE }
}

export interface NewIssueDeps extends Omit<PlanningDeps, 'uow'>, Pick<FiledReportDeps, 'blobs' | 'copies'> {
  /** planning's stores, and the checkpoints' for the document a filer attaches */
  uow: UnitOfWork<PlanningStores & { checkpoints: CheckpointStore; collections: CollectionStore }>
  /** the trust boundary: the repo's real path, or a refusal when it is outside the roots (`adapters/git/repos.ts`) */
  locate(repo: string): Promise<Result<string, PortError>>
  /** the role table, for a seat that names a role */
  roles: SeatRoles
  /** absent: no repo is told apart, and no setup Issue is filed */
  setup?: SetupPolicy | undefined
}

/** The request as the filing note keeps it: the text, then the facts. */
export const requestSheet = (input: Pick<NewIssueInput, 'text' | 'facts'>): Sheet => ({
  body: input.text ? cleanBody(input.text) : '',
  facts: factsOf(input.facts ?? {}),
})

/** Why no Issue can be filed into this plan, or null when it takes one. */
export async function planRefusal(
  planning: PlanningStores['planning'],
  id: string,
): Promise<Extract<NewIssueError, { kind: 'unknown_plan' | 'plan_not_open' }> | null> {
  if (!(await planning.plans()).some((plan) => plan.id === id)) {
    return { kind: 'unknown_plan', detail: `no plan ${id}: a plan is <project>/<folder under docs/plan>` }
  }
  const status = planStatus(await planning.planEvents(id))
  return status === 'closed'
    ? { kind: 'plan_not_open', detail: `plan ${id} is ${status}: it takes no new Issue` }
    : null
}

/** The plan's place on the slate, null when unranked. */
async function rankIn(stores: Pick<PlanningStores, 'planning' | 'reads'>, id: string): Promise<number | null> {
  const ids = (await stores.planning.plans()).map((plan) => plan.id)
  const slate = slateOf(ids, await stores.planning.planEvents(), await laterPlansOf(stores))
  return slate.find((entry) => entry.plan === id)?.rank ?? null
}

/**
 * The owner files an Issue by hand, the way a plan row files one: `filed` under a key (idempotent), the edges it waits
 * for (each must exist and be open, else nothing is filed), and the text and facts as the first note its lead reads.
 * It begins `settling`; the triage loop settles it.
 */
export async function fileNewIssue(
  deps: NewIssueDeps,
  input: NewIssueInput,
): Promise<Result<NewIssued, NewIssueError | PortError>> {
  const located = await deps.locate(input.repo)
  if (!located.ok) {
    return located.error.kind === 'refused'
      ? err({ kind: 'repo_outside_roots', detail: located.error.detail })
      : located
  }
  const title = cleanText(input.title) || 'untitled'
  const named = givenName(input.name === undefined ? undefined : cleanText(input.name), basename(located.value))
  // the same filing of a chat's agent is one Issue: by the message it follows, else by repo and title
  const own = isThreadActor(input.actor)
    ? `${input.actor}:${input.his?.n ?? 'own'}:${createHash('sha256').update(`${located.value}\n${title}`).digest('hex')}`
    : undefined
  const given = input.key ?? own
  const cure = input.cures === undefined ? null : parseCure(input.cures)
  const request = key('request', given ?? deps.ids.next('request'))
  let seat: ResolvedSeat | undefined
  let seatNotice: { seatNotice?: string } = {}
  if (input.seat !== undefined) {
    const parsed = parseSeat(input.seat)
    if (!parsed.ok) return err({ kind: 'seat_refused', field: parsed.field, detail: parsed.detail })
    // A repeated key files nothing, so its replay never reads the role table: the Issue is there whatever the table says.
    const before =
      given === undefined ? null : await deps.uow.run(async ({ work }) => ok(await work.eventByKey(request)))
    if (before !== null && !before.ok) return before
    if (!before?.value) {
      const resolved = await resolveSeat(deps.roles, parsed.seat)
      if (!resolved.ok) return resolved
      seat = resolved.value.seat
      if (resolved.value.notice) seatNotice = { seatNotice: resolved.value.notice }
    }
  }
  let report: StoredReport | undefined
  if (input.spec !== undefined) {
    const stored = await storeReportBlob(deps, { content: input.spec, given: input.specTitle, fallback: title })
    if (!stored.ok) return stored
    report = stored.value
  }
  const filedKind = filedAs(input)
  // a repo only the allowlist admits is another organisation's: decided before the transaction (it reads the disk)
  const viaAllow =
    deps.setup && !input.alone && filedKind.kind !== 'incident' ? await deps.setup.allowOnly(located.value) : false
  const filer = input.filer ? { filer: input.filer } : {}
  return deps.uow.run<NewIssued, NewIssueError>(async (stores) => {
    // The edges are checked against the open chain and then written: two filings at once must not both pass.
    await stores.capacity.lock()
    const project = projectOf(await stores.planning.projects(), located.value)
    const filed = await fileIn(stores.work, deps, {
      key: request,
      event: {
        kind: 'filed',
        payload: {
          repo: project ? repoTextOf(project) : repoNameOf(located.value),
          title,
          ...(named.name ? { name: named.name } : {}),
          kind: filedKind.kind,
          origin: filedKind.origin,
          ...(seat ? { seat } : {}),
          ...(input.lane ? { lane: input.lane } : {}),
          ...(input.checkpoint ? { checkpoint: input.checkpoint } : {}),
          ...(input.after.length > 0 || input.alone ? { edges: 'stated' as const } : {}),
          ...filer,
          ...(input.notBefore ? { notBefore: new Date(notBeforeMs(input.notBefore)).toISOString() } : {}),
          ...(input.plan ? { plan: input.plan } : {}),
        },
        actor: input.actor,
      },
    })
    if (!filed.ok) return filed
    // On a replay the stored Issue decides: a key the owner filed as an incident is not a bug because the orchestrator repeats it.
    const notice =
      filedKind.notice && (filed.value.result !== 'replayed' || filed.value.issue.kind === 'bug')
        ? { notice: filedKind.notice }
        : {}
    // the stored Issue's plan, not the request's: a replayed key answers for what was filed
    const planned = filed.value.issue.plan
    const ranked = planned ? { planRank: await rankIn(stores, planned) } : {}
    if (filed.value.result === 'replayed') return ok({ issue: filed.value.issue, filed: false, ...notice, ...ranked })
    const issue = filed.value.issue
    // after the replay answer, so a key filed before its plan was closed still answers; an error rolls the filing back
    if (input.plan) {
      const refused = await planRefusal(stores.planning, input.plan)
      if (refused) return err(refused)
    }
    const edges = await addEdges(stores, deps, issue.id, input.after, { actor: input.actor, source: 'verb' })
    if (!edges.ok) return edges
    if (cure) {
      const refused = await cureRefusal(stores.planning, cure)
      if (refused) return err(refused)
      await stores.capacity.addCure({ issue: issue.id, ...cure, by: input.actor, at: deps.clock.now() })
    }
    if (deps.setup && viaAllow) {
      const setup = await setupBlocker(stores, deps, {
        project,
        repo: project ? repoTextOf(project) : repoNameOf(located.value),
        // what the sync names the host file by: the project's directory, else the checkout's
        directory: project ? (project.name.split('~')[0] ?? project.name) : repoNameOf(located.value),
        policy: deps.setup,
      })
      if (!setup.ok) return setup
      if (setup.value) {
        const waits = await addEdges(stores, deps, issue.id, [setup.value], { actor: 'factory', source: 'queue' })
        if (!waits.ok) return waits
      }
    }
    if (report) {
      const attached = await attachReport(deps, stores.checkpoints, issue.id, report)
      if (!attached.ok) return attached
    }
    const nameNotice = named.name ? named.notice : unnamedNotice(title, basename(located.value), issue.id)
    const notices = [notice.notice, nameNotice].filter(Boolean).join('; ')
    const answered = { filed: true, ...(notices ? { notice: notices } : {}), ...seatNotice, ...ranked }
    const sheet = requestSheet(input)
    const text = sheetText(sheet)
    let stands = issue
    if (text) {
      const noted = await recordIn(stores.work, deps, {
        issueId: issue.id,
        key: key('request', request, 'note'),
        event: { kind: 'noted', payload: { text, sheet, ...filer }, actor: input.actor },
      })
      if (!noted.ok) return noted
      stands = noted.value.issue
    }
    if (!input.his) return ok({ issue: stands, ...answered })
    const his = await noteHis(stores.work, deps, issue.id, stands, input.his)
    return his.ok ? ok({ issue: stands, ...answered }) : his
  })
}
