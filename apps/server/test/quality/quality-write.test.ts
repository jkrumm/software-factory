import {
  CAUSELESS_NOTICE,
  CloseBody,
  CUT_RESULT_NOTICE,
  NO_RESULT_NOTICE,
  RESULT_MAX,
  SEEN_BY,
  ShipBody,
  UNMEASURED_NOTICE,
} from '@software-factory/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { filePictures } from '../../src/adapters/blobs/pictures.ts'
import { deployedHolds, GitCommits } from '../../src/adapters/quality/git.ts'
import { createApp } from '../../src/api/app.ts'
import { until } from 'basalt-server/test'
import { startGitRepo } from '@software-factory/tests/git-repo'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresIntakeStore } from '../../src/adapters/intake/store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { postgresQualityStore } from '../../src/adapters/quality/store.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import { closeIssue } from '../../src/app/leads-verbs.ts'
import { runOutbox } from '../../src/app/outbox.ts'
import { shipPicture, showQuality, sweepShipPictures } from '../../src/app/quality-read.ts'
import { reopenIssue } from '../../src/app/quality-reopen.ts'
import { type ShipDeps, shipIssue } from '../../src/app/quality-ship.ts'
import { checkWatches, startWatchPort, type WatchDeps } from '../../src/app/quality-watch.ts'
import type { AcceptanceEvidence, CiRead, CiState, CommitRead, ReviewRead } from '../../src/domains/quality/evidence.ts'
import type { WorkflowRun } from '../../src/domains/quality/workflows.ts'
import type {
  AttemptCheckout,
  Ci,
  Commits,
  LandedRead,
  LeadCheckout,
  Projects,
  Proof,
  Review,
} from '../../src/domains/quality/ports.ts'
import type { Check, ProjectChecks } from '../../src/domains/quality/watch.ts'
import type { AnyIssueEvent, EventKind, IssueEvent } from '../../src/domains/work/events.ts'
import type { EffectPorts } from '../../src/domains/work/ports.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import type { Actor } from '../../src/kernel/events.ts'
import { type IssueId, issueId as issueIdOf, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { countedMs, passTime, withPassTime } from '../../src/kernel/pass-time.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'

let db: TestCluster
beforeAll(async () => {
  db = await startMigratedCluster()
})
afterAll(async () => {
  await db.stop()
})

const clock = fixedClock('2026-03-01T12:00:00Z')
let ids = sequentialIds()
let uow: ShipDeps['uow']
const SHA = 'a'.repeat(40)

/** The fakes of the ports, each recording whether it was called inside a transaction. */
let inside: string[]
let commitReads: number
let commitAnswer: Result<CommitRead>
let reviewAnswer: Result<ReviewRead>
let checkoutAnswer: Result<AttemptCheckout | null>
let landedAnswer: Result<LandedRead>
let landedAsked: Parameters<Commits['landed']>[0][]
let projectsSeen: string[]
let basesSeen: (string | undefined)[]
let commitRepos: string[]
let commitSince: (Date | undefined)[]
let proofAnswer: () => Result<Check[]>
let proofRuns: number
let duringProof: () => Promise<void>
let project: ProjectChecks
let projectAnswer: Awaited<ReturnType<Projects['checksOf']>> | null

const landed = (extra: Partial<CommitRead> = {}): CommitRead => ({
  landedAt: 'f'.repeat(40),
  mergedSha: 'e'.repeat(40),
  commits: [SHA],
  paths: ['src/a.ts'],
  mergedAt: new Date('2026-03-01T11:59:00Z'),
  reviewRanges: [{ base: 'b'.repeat(40), head: SHA }],
  ...extra,
})

const watch = (): Pick<Projects, 'checksOf'> => ({
  checksOf: async (repo, base) => {
    projectsSeen.push(repo)
    basesSeen.push(base)
    if (uow.inTransaction()) inside.push('projects')
    return projectAnswer ?? ok(project)
  },
})

const commits: Commits = {
  read: async (input) => {
    commitReads++
    commitRepos.push(input.repo)
    commitSince.push(input.notBefore)
    if (uow.inTransaction()) inside.push('commits')
    return commitAnswer
  },
  landed: async (input) => {
    landedAsked.push(input)
    if (uow.inTransaction()) inside.push('landed')
    return landedAnswer
  },
}
let threadsAnswer: Awaited<ReturnType<NonNullable<Review['threads']>>> = ok([])
const review: Review = {
  read: async () => {
    if (uow.inTransaction()) inside.push('review')
    return reviewAnswer
  },
  threads: async () => threadsAnswer,
}
const checkout: LeadCheckout = {
  of: async () => {
    if (uow.inTransaction()) inside.push('checkout')
    return checkoutAnswer
  },
}
let proofInputs: Parameters<Proof['run']>[0][]
const proof: Proof = {
  run: async (input) => {
    proofInputs.push(input)
    proofRuns++
    if (uow.inTransaction()) inside.push('proof')
    await duringProof()
    return proofAnswer()
  },
}

let commitCi: Result<CiState> = err(portError('refused', 'no token'))
let shipCi: Result<CiRead> = err(portError('refused', 'no token'))
let clearance: Result<string | null> = ok(null)
let workflowRunsAnswer: Result<WorkflowRun[]> = err(portError('refused', 'no token'))
let workflowRunsAsked: string[][] = []
let greenAfterAnswer: Result<WorkflowRun | null> = ok(null)
const ci: Ci = {
  greenAfter: async () => greenAfterAnswer,
  workflowRuns: async ({ shas }) => {
    workflowRunsAsked.push([...shas])
    return workflowRunsAnswer
  },
  ofShip: async () => {
    if (uow.inTransaction()) inside.push('ci')
    return shipCi
  },
  ofCommit: async () => commitCi,
  ofParent: async () => err(portError('refused', 'unused')),
  clearedBy: async () => clearance,
  coveredBy: async () => ok(null),
}
let alertsDownNow: string[] = []
let deployingNow = false
/** Every repo name sits under one root; `/repo/<name>` is its directory. */
const repos: ShipDeps['repos'] = {
  locate: async (repo) =>
    repo === 'outside'
      ? err(portError('refused', 'repo outside is not inside the allowed roots'))
      : ok(repo.startsWith('/') ? repo : `/repo/${repo}`),
}
let picturesDir: string
beforeAll(async () => {
  picturesDir = await mkdtemp('/tmp/factory-ship-pictures-')
})
afterAll(async () => {
  await rm(picturesDir, { recursive: true, force: true })
})

const deps = (): ShipDeps => ({
  pictures: filePictures(picturesDir),
  repos,
  intoWork: async ({ repo }) => repo === 'theirs',
  alertsDown: async () => alertsDownNow,
  consoleUrl: 'https://console.example.com',
  uow,
  clock,
  ids,
  commits,
  review,
  ci,
  projects: watch(),
  checkout,
  proof,
  signal: new AbortController().signal,
})
const watchDeps = (extra: Partial<WatchDeps> = {}): WatchDeps => ({
  repos,
  uow,
  clock,
  ids,
  projects: watch(),
  checkout,
  proof,
  deploys: { deploying: async () => ok(deployingNow) },
  timing: { retryMs: 60_000, recheckMs: 300_000 },
  checksFrom: new Date(0),
  signal: new AbortController().signal,
  ...extra,
})

beforeEach(async () => {
  deployingNow = false
  await resetMigrated(db.sql)
  clock.set(new Date('2026-03-01T12:00:00Z'))
  ids = sequentialIds()
  uow = postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    quality: postgresQualityStore(tx),
    planning: postgresPlanningStore(tx),
    intake: postgresIntakeStore(tx),
  }))
  inside = []
  commitReads = 0
  commitAnswer = ok(landed())
  reviewAnswer = ok({ tier: 'standard', covered: true, uncovered: [] })
  checkoutAnswer = ok(null)
  landedAnswer = ok({ commits: [], held: false, base: 'origin/master' })
  landedAsked = []
  projectsSeen = []
  basesSeen = []
  projectAnswer = null
  commitRepos = []
  commitSince = []
  proofAnswer = () => ok([{ name: 'make verify', ok: true, detail: 'exit 0' }])
  proofRuns = 0
  proofInputs = []
  commitCi = err(portError('refused', 'no token'))
  shipCi = err(portError('refused', 'no token'))
  workflowRunsAnswer = err(portError('refused', 'no token'))
  workflowRunsAsked = []
  greenAfterAnswer = ok(null)
  alertsDownNow = []
  duringProof = async () => {}
  project = { windowMs: 30 * 60_000, deployMode: 'none', makeVerify: true, ci: true, probes: [] }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

const ev = <K extends EventKind>(kind: K, payload: IssueEvent<K>['payload'], actor: Actor) =>
  ({ kind, payload, actor }) as AnyIssueEvent

const record = async (issueId: IssueId, name: string, event: AnyIssueEvent) =>
  value(await recordIssueEvent({ uow, clock, ids }, { issueId, key: key(name, issueId), event }))

/** An Issue whose attempt 1 has a lead working. */
async function working(
  extra: { checkpoint?: 'spec' | 'gate'; title?: string; source?: string; repo?: string } = {},
): Promise<IssueId> {
  const filed = ev(
    'filed',
    {
      repo: extra.repo ?? '/repo/example',
      title: extra.title ?? 'the probe fails',
      kind: 'bug',
      origin: 'you',
      ...(extra.checkpoint ? { checkpoint: extra.checkpoint } : {}),
      ...(extra.source ? { filer: { source: extra.source } } : {}),
    },
    'factory',
  )
  if (filed.kind !== 'filed') throw new Error('unreachable')
  const { issue } = value(await fileIssue({ uow, clock, ids }, { key: key('filed', ids.next('signal')), event: filed }))
  await record(issue.id, 'settled', ev('settled', {}, 'factory'))
  await record(issue.id, 'admitted', ev('admitted', {}, 'factory'))
  await record(issue.id, 'lead_started', ev('lead_started', { attempt: 1, terminal: 'lead-1' }, 'factory'))
  return issue.id
}

const ship = (
  issueId: IssueId,
  call = 'call-1',
  attempt = 1,
  named = [SHA],
  acceptance: AcceptanceEvidence = { statements: [] },
  base?: string,
) => shipIssue(deps(), { issueId, attempt, call, commits: named, acceptance, ...(base ? { base } : {}) })

const shipStating = (issueId: IssueId, call: string, stated: { decided?: string[]; idea?: string[] }) =>
  shipIssue(deps(), {
    issueId,
    attempt: 1,
    call,
    commits: [SHA],
    acceptance: { statements: [] },
    ...stated,
  })

const shippedPayloads = (issueId: IssueId) =>
  db.sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = 'shipped'`

/** Files the Issue for a plan row whose file says what it measures. */
const measureRow = async (issueId: IssueId) => {
  await db.sql`
    INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, synced_at)
    VALUES ('example', ${issueId}, 'p', 'docs/plan/p/r.yaml', true, 'b', 'c', ${{ measures: 'release lag' }}, ${clock.now()})`
  await db.sql`
    INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at)
    VALUES ('example', ${issueId}, ${issueId}, ${clock.now()})`
}

const FIGURE = {
  figure: 'release lag',
  before: '9 days',
  target: 'under 2 days',
  now: '3 days',
  verdict: 'missed' as const,
}

const stateOf = async (issueId: IssueId) => {
  const [row] = await db.sql`SELECT state, wait_reason, outcome, version FROM factory.issues WHERE id = ${issueId}`
  return row as { state: string; wait_reason: string | null; outcome: string | null; version: number }
}

const outbox = (issueId: IssueId) =>
  db.sql`SELECT kind, done_at IS NOT NULL AS done FROM factory.issue_effects WHERE issue_id = ${issueId} ORDER BY version, position`

/** Runs the outbox with the watch's real port and nothing else to do. */
async function runEffects(): Promise<void> {
  const nothing = async () => ok(undefined)
  const ports: EffectPorts = {
    start_lead: nothing,
    note_lead: nothing,
    finalize: nothing,
    start_watch: startWatchPort({ uow, clock, projects: watch(), checkout, repos }),
  }
  // One effect per Issue per pass, in order: run until nothing is left.
  for (let pass = 0; pass < 10; pass++) {
    if (value(await runOutbox({ uow, clock, ports })).ran === 0) return
  }
  throw new Error('the outbox did not drain')
}

describe('the ship gate', () => {
  test('an owner gate is refused with no Spec, never asks git, and ships once a Spec is submitted', async () => {
    const id = await working({ checkpoint: 'gate' })
    const refused = value(await ship(id))
    expect(refused.result).toBe('refused')
    expect(refused.detail).toContain('checkpoint `gate`')
    expect(refused.detail).toContain('factory artifact submit --kind spec')
    expect(commitReads).toBe(0)
    expect((await stateOf(id)).state).toBe('working')

    // a Concept is not a Spec: the checkpoint wants the one-page Spec
    await db.sql`
      INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at)
      VALUES ('artifact_c', 'k-c', ${id}, 'concept', 'a concept', 'markdown', 'lead', ${clock.now()})`
    expect(value(await ship(id, 'call-2')).result).toBe('refused')

    await db.sql`
      INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at)
      VALUES ('artifact_s', 'k-s', ${id}, 'spec', 'the Spec', 'markdown', 'lead', ${clock.now()})`
    const accepted = value(await ship(id, 'call-3'))
    expect(accepted.result).toBe('applied')
    expect(commitReads).toBe(1)
    expect((await stateOf(id)).state).toBe('watching')
  })

  test('a ship is refused while an annotation on its Spec has no disposition, naming each, and goes through after the replies', async () => {
    const id = await working()
    await db.sql`
      INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at)
      VALUES ('artifact_d', 'k-d', ${id}, 'spec', 'the Spec', 'markdown', 'lead', ${clock.now()})`
    await db.sql`
      INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, note, created_at)
      VALUES ('artifact_d', 1, 'k-r', 'blob', 'sha', 1, null, ${clock.now()})`
    for (const n of [1, 2]) {
      await db.sql`
        INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, path, comment, author, at)
        VALUES (${`annotation_${n}`}, ${`k-a${n}`}, 'artifact_d', 1, ${`quote ${n}`}, null, 'widen it', 'owner', ${clock.now()})`
    }
    // the lead's own comment is not the owner's to be answered
    await db.sql`
      INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, path, comment, author, at)
      VALUES ('annotation_l', 'k-al', 'artifact_d', 1, 'lead quote', null, 'noted', 'lead', ${clock.now()})`
    const refused = value(await ship(id, 'call-a'))
    expect(refused.result).toBe('refused')
    expect(refused.detail).toContain('2 annotation(s)')
    expect(refused.detail).toContain('annotation_1')
    expect(refused.detail).toContain('annotation_2')
    expect(refused.detail).not.toContain('annotation_l')
    expect(refused.detail).toContain('factory artifact annotation-reply')
    expect(commitReads).toBe(0)

    await db.sql`UPDATE factory.annotations SET disposition = 'applied', disposed_at = ${clock.now()} WHERE id = 'annotation_1'`
    const half = value(await ship(id, 'call-b'))
    expect(half.detail).toContain('1 annotation(s)')
    expect(half.detail).toContain('annotation_2')
    expect(half.detail).not.toContain('annotation_1')

    await db.sql`UPDATE factory.annotations SET disposition = 'declined', disposition_note = 'no', disposed_at = ${clock.now()} WHERE id = 'annotation_2'`
    expect(value(await ship(id, 'call-c')).result).toBe('applied')
  })

  test('a close as done is refused while an owner annotation on its Spec has no disposition; dropped stays open, a replay is no refusal', async () => {
    const id = await working()
    await db.sql`
      INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at)
      VALUES ('artifact_c', 'k-c', ${id}, 'spec', 'the Spec', 'markdown', 'lead', ${clock.now()})`
    await db.sql`
      INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, note, created_at)
      VALUES ('artifact_c', 1, 'k-rc', 'blob', 'sha', 1, null, ${clock.now()})`
    await db.sql`
      INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, path, comment, author, at)
      VALUES ('annotation_c', 'k-ac', 'artifact_c', 1, 'a quote', null, 'widen it', 'owner', ${clock.now()})`
    const close = (outcome: 'done' | 'dropped', call: string) =>
      closeIssue({ uow, clock, ids }, id, { attempt: 1, outcome, reason: 'nothing to deploy', call })

    const refused = await close('done', 'c-1')
    expect(refused).toMatchObject({ ok: false, error: { kind: 'filing_refused' } })
    expect(JSON.stringify(refused)).toContain('close refused')
    expect(JSON.stringify(refused)).toContain('annotation_c')
    expect((await stateOf(id)).state).not.toBe('closed')

    await db.sql`UPDATE factory.annotations SET disposition = 'applied', disposed_at = ${clock.now()} WHERE id = 'annotation_c'`
    expect(value(await close('done', 'c-2')).result).toBe('applied')
    // an annotation the lead's call left behind never turns its recorded close into a refusal
    await db.sql`
      INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, path, comment, author, at)
      VALUES ('annotation_d', 'k-ad', 'artifact_c', 1, 'late', null, 'more', 'owner', ${clock.now()})`
    expect(value(await close('done', 'c-2')).result).toBe('replayed')
  })

  test('a close as dropped goes through with an annotation unanswered', async () => {
    const id = await working()
    await db.sql`
      INSERT INTO factory.artifacts (id, key, issue_id, kind, title, format, author, created_at)
      VALUES ('artifact_e', 'k-e', ${id}, 'spec', 'the Spec', 'markdown', 'lead', ${clock.now()})`
    await db.sql`
      INSERT INTO factory.artifact_revisions (artifact_id, n, key, blob, sha256, bytes, note, created_at)
      VALUES ('artifact_e', 1, 'k-re', 'blob', 'sha', 1, null, ${clock.now()})`
    await db.sql`
      INSERT INTO factory.annotations (id, key, artifact_id, revision, quote, path, comment, author, at)
      VALUES ('annotation_e', 'k-ae', 'artifact_e', 1, 'a quote', null, 'widen it', 'owner', ${clock.now()})`
    const closed = value(
      await closeIssue({ uow, clock, ids }, id, { attempt: 1, outcome: 'dropped', reason: 'superseded', call: 'e-1' }),
    )
    expect(closed.result).toBe('applied')
    expect(await stateOf(id)).toMatchObject({ state: 'closed', outcome: 'dropped' })
  })

  test('a refusal for the missing Spec is a refused ship on the record, counted as a refusal', async () => {
    const id = await working({ checkpoint: 'gate' })
    await ship(id)
    const [row] = await db.sql`SELECT result, detail FROM factory.quality_ships WHERE issue_id = ${id}`
    expect(row).toMatchObject({ result: 'refused' })
    expect(String(row.detail)).toContain('no Spec was submitted')
  })

  test('an Issue filed with checkpoint spec ships with no Spec', async () => {
    const id = await working({ checkpoint: 'spec' })
    expect(value(await ship(id)).result).toBe('applied')
  })

  test('an Issue without the checkpoint ships with no Spec', async () => {
    const id = await working()
    expect(value(await ship(id)).result).toBe('applied')
  })

  test('a project that ships by push records no CI evidence and never asks GitHub', async () => {
    project = { ...project, ci: false }
    const issueId = await working()
    const shipped = value(await ship(issueId))
    expect(shipped.result).toBe('applied')
    expect(shipped.evidence.map((e) => e.kind)).toEqual(['commits', 'review', 'acceptance'])
    expect(inside).not.toContain('ci')
  })

  test('merged commits are evidence: the ship records them, its review and the Issue watching', async () => {
    const issueId = await working()
    const shipped = value(await ship(issueId))
    expect(shipped).toMatchObject({ result: 'applied', detail: null, issue: { state: 'watching', watch: 1 } })
    expect(shipped.evidence.map((e) => e.kind)).toEqual(['commits', 'review', 'acceptance', 'ci'])
    expect(shipped.evidence[0]).toMatchObject({ payload: { commits: [SHA], landedAt: 'f'.repeat(40), deploys: true } })
    expect(shipped.evidence[1]).toMatchObject({ payload: { status: 'covered', tier: 'standard' } })
    // a CI the port could not read is recorded as unknown, with why, and the ship stands
    expect(shipped.evidence[3]).toMatchObject({
      kind: 'ci',
      payload: { status: 'unknown', pr: null, reason: 'CI could not be read: no token' },
    })
    expect((await stateOf(issueId)).state).toBe('watching')
    expect((await outbox(issueId)).map((e: { kind: string }) => e.kind)).toContain('start_watch')
    const view = value(await showQuality({ uow }, issueId))
    expect(view.ships.map((s) => [s.result, s.attempt, s.evidence.length])).toEqual([['accepted', 1, 4]])
  })

  test('a review is recorded with the seat agw routed it to, in tier and effort words; a model id leaves the thread without a seat', async () => {
    const thread = (over: object) => ({
      thread: 't1',
      key: 'factory-1',
      job: 'rv_1',
      tier: 'standard',
      rounds: 2,
      outcome: 'clean',
      routed: { model: 'haiku', effort: 'high' },
      wallMs: 30_000,
      findings: { total: 3, important: 1, applied: 2, declined: 1, open: 0 },
      ...over,
    })
    reviewAnswer = ok({ tier: 'deep', covered: true, uncovered: [], jobs: ['rv_1', 'rv_2', 'rv_3'] })
    threadsAnswer = ok([
      thread({}),
      thread({ thread: 't2', job: 'rv_2', tier: 'deep', routed: { model: 'sonnet', effort: 'high' } }),
      thread({ thread: 't3', job: 'rv_3', routed: { model: 'claude-x-9', effort: 'x' } }),
    ])
    try {
      const shipped = value(await ship(await working()))
      const payload = shipped.evidence[1]?.payload as {
        threads: { thread: string; seat?: object }[]
        reviewer?: string
      }
      expect(payload).not.toHaveProperty('reviewer')
      expect(payload.threads.map((t) => [t.thread, t.seat])).toEqual([
        ['t1', { role: 'reviewer', tier: 'haiku', effort: 'high' }],
        ['t2', { role: 'reviewer', tier: 'sonnet', effort: 'high' }],
        ['t3', undefined],
      ])
    } finally {
      threadsAnswer = ok([])
    }
  })

  test('a ledger that cannot be read leaves the review as it is', async () => {
    reviewAnswer = ok({ tier: 'standard', covered: true, uncovered: [], jobs: ['rv_1'] })
    threadsAnswer = err(portError('unreadable', 'agw is down'))
    try {
      const down = value(await ship(await working()))
      expect(down.evidence[1]).toMatchObject({ payload: { status: 'covered' } })
      expect(down.evidence[1]?.payload).not.toHaveProperty('threads')
    } finally {
      threadsAnswer = ok([])
    }
  })

  test('what the ship states against the acceptance is evidence; stating nothing is recorded as empty', async () => {
    const stated = await working()
    const one = value(
      await ship(stated, 'call-1', 1, [SHA], {
        statements: [
          { status: 'met', text: 'the page shows it' },
          { status: 'not_met', text: 'no time' },
        ],
      }),
    )
    expect(one.evidence[2]).toMatchObject({
      kind: 'acceptance',
      payload: {
        statements: [
          { status: 'met', text: 'the page shows it' },
          { status: 'not_met', text: 'no time' },
        ],
      },
    })
    const replay = value(await ship(stated, 'call-1'))
    expect(replay.result).toBe('replayed')
    expect(replay.evidence[2]).toEqual(one.evidence[2])
    const unstated = value(
      await ship(await working(), 'call-3', 1, [SHA], {
        statements: [{ status: 'not_met', text: 'x' }],
        unstated: [1],
      }),
    )
    expect(unstated.evidence[2]).toMatchObject({ kind: 'acceptance', payload: { unstated: [1] } })
    const silent = value(await ship(await working(), 'call-2'))
    expect(silent.evidence[2]).toMatchObject({ kind: 'acceptance', payload: { statements: [] } })
  })

  describe('a met line on a workflow', () => {
    const FLOW = '.github/workflows/demo-apps.yml'
    const lines: AcceptanceEvidence = {
      statements: [
        { status: 'met', text: 'demo-apps renders every scenario on master' },
        { status: 'met', text: 'the page shows it' },
      ],
    }
    const run = (conclusion: string | null, sha = 'e'.repeat(40), path = FLOW): WorkflowRun => ({
      path,
      status: conclusion ? 'completed' : 'queued',
      conclusion,
      sha,
    })
    const touching = () => {
      commitAnswer = ok(landed({ paths: [FLOW, 'src/a.ts'] }))
    }

    test('without a successful run of the workflow on the head is stored as not met, and the ship is accepted', async () => {
      touching()
      workflowRunsAnswer = ok([run('cancelled'), run('cancelled'), run('failure'), run('success', 'd'.repeat(40))])
      const shipped = value(await ship(await working(), 'call-1', 1, [SHA], lines))
      expect(shipped.result).toBe('applied')
      expect(shipped.evidence[2]).toMatchObject({
        kind: 'acceptance',
        payload: {
          statements: [
            {
              status: 'not_met',
              text: expect.stringContaining(
                `no successful run of ${FLOW} on the shipped head eeeeeee (cancelled 2, failure 1)`,
              ),
            },
            { status: 'met', text: 'the page shows it' },
          ],
          unproven: [1],
        },
      })
      expect(shipped.evidence[0]).toMatchObject({ kind: 'commits', payload: { workflows: [FLOW] } })
      expect(workflowRunsAsked).toEqual([['e'.repeat(40)]])
    })

    test('stays met where a newer push cancelled the run of the head and a later commit ran green', async () => {
      touching()
      workflowRunsAnswer = ok([run('cancelled')])
      greenAfterAnswer = ok({ ...run('success', 'f'.repeat(40)), id: 53174504001 })
      const shipped = value(await ship(await working(), 'call-1', 1, [SHA], lines))
      const evidence = shipped.evidence[2] as { payload: AcceptanceEvidence }
      expect(evidence.payload.unproven).toBeUndefined()
      expect(evidence.payload.statements).toEqual([
        {
          status: 'met',
          text: expect.stringContaining('run 53174504001 of demo-apps.yml succeeded on fffffff, which contains'),
        },
        { status: 'met', text: 'the page shows it' },
      ])
    })

    test('stays met where nothing ran on the head and a later hand-started run is green', async () => {
      touching()
      workflowRunsAnswer = ok([])
      greenAfterAnswer = ok({ ...run('success', 'f'.repeat(40)), id: 53196974436, event: 'workflow_dispatch' })
      const shipped = value(await ship(await working(), 'call-1', 1, [SHA], lines))
      const evidence = shipped.evidence[2] as { payload: AcceptanceEvidence }
      expect(evidence.payload.unproven).toBeUndefined()
      expect(evidence.payload.statements[0]?.text).toContain(
        'run 53196974436 of demo-apps.yml succeeded on fffffff, which is or contains the shipped head eeeeeee; it was started by hand',
      )
    })

    test('is not met where the run of the head was cancelled and no later commit has a green run', async () => {
      touching()
      workflowRunsAnswer = ok([run('cancelled')])
      const shipped = value(await ship(await working(), 'call-1', 1, [SHA], lines))
      expect(shipped.evidence[2]).toMatchObject({ payload: { unproven: [1] } })
    })

    test('stands as stated where the later runs cannot be read', async () => {
      touching()
      workflowRunsAnswer = ok([run('cancelled')])
      greenAfterAnswer = err(portError('unreadable', 'github 502'))
      const shipped = value(await ship(await working(), 'call-1', 1, [SHA], lines))
      expect(shipped.evidence[2]).toMatchObject({ kind: 'acceptance', payload: lines })
    })

    test('stays met with a successful run of it on the head', async () => {
      touching()
      workflowRunsAnswer = ok([run('cancelled'), run('success')])
      const shipped = value(await ship(await working(), 'call-1', 1, [SHA], lines))
      expect(shipped.evidence[2]).toMatchObject({ kind: 'acceptance', payload: lines })
      expect((shipped.evidence[2] as { payload: AcceptanceEvidence }).payload.unproven).toBeUndefined()
    })

    test('stands as stated where GitHub cannot be read', async () => {
      touching()
      const shipped = value(await ship(await working(), 'call-1', 1, [SHA], lines))
      expect(shipped.evidence[2]).toMatchObject({ kind: 'acceptance', payload: lines })
    })

    test('is not asked for when the ship touches no workflow', async () => {
      const shipped = value(await ship(await working(), 'call-1', 1, [SHA], lines))
      expect(shipped.evidence[2]).toMatchObject({ kind: 'acceptance', payload: lines })
      expect(workflowRunsAsked).toEqual([])
    })

    test('is held to the same runs when a repeat of the call fills the lines in', async () => {
      touching()
      workflowRunsAnswer = ok([run('failure')])
      const issueId = await working()
      value(await ship(issueId))
      const filled = value(await ship(issueId, 'call-1', 1, [SHA], lines))
      expect(filled.result).toBe('replayed')
      expect(filled.acceptanceKept).toBeUndefined()
      expect(filled.evidence[2]).toMatchObject({
        kind: 'acceptance',
        payload: { statements: [{ status: 'not_met' }, { status: 'met' }], unproven: [1] },
      })
    })
  })

  test('the same call again fills the acceptance of a ship that stated nothing, once', async () => {
    const issueId = await working()
    value(await ship(issueId))
    const lines: AcceptanceEvidence = { statements: [{ status: 'met', text: 'the page shows it' }] }
    const filled = value(await ship(issueId, 'call-1', 1, [SHA], lines))
    expect(filled.result).toBe('replayed')
    expect(filled.evidence[2]).toMatchObject({ kind: 'acceptance', payload: lines })
    const again = value(await ship(issueId, 'call-1', 1, [SHA], { statements: [{ status: 'not_met', text: 'other' }] }))
    expect(again.evidence[2]).toEqual(filled.evidence[2])
  })

  test('what the ship decided and the ideas it states are stored on the shipped event, as given', async () => {
    const stated = await working()
    const lines = {
      decided: ['kept the flag. Revert: drop it', 'no revert clause here'],
      idea: ['read them back. Why: 218 lines'],
    }
    expect(value(await shipStating(stated, 'call-1', lines)).result).toBe('applied')
    expect(await shippedPayloads(stated)).toEqual([{ payload: { attempt: 1, ...lines } }])
    const again = value(await shipStating(stated, 'call-1', { decided: ['another answer. Revert: none'] }))
    expect(again.result).toBe('replayed')
    expect(await shippedPayloads(stated)).toEqual([{ payload: { attempt: 1, ...lines } }])
  })

  test('a ship that states nothing stores the payload it always had', async () => {
    const silent = await working()
    value(await shipStating(silent, 'call-1', {}))
    value(await shipStating(await working(), 'call-2', { decided: [], idea: [] }))
    expect(await shippedPayloads(silent)).toEqual([{ payload: { attempt: 1 } }])
    const [empty] =
      await db.sql`SELECT payload FROM factory.issue_events WHERE kind = 'shipped' AND issue_id <> ${silent}`
    expect(empty).toEqual({ payload: { attempt: 1 } })
  })

  test('a ship that names no commit and has no branch on record is refused with its error named, and the refusal is stored', async () => {
    const issueId = await working()
    const refused = value(await ship(issueId, 'call-1', 1, []))
    const none = "ship refused: ship names no merged commit and the lead's branch holds none since its cut"
    expect(refused.result).toBe('refused')
    expect(refused.detail).toStartWith(none)
    expect(commitReads).toBe(0)
    expect(landedAsked).toEqual([])
    expect((await stateOf(issueId)).state).toBe('working')
    const view = value(await showQuality({ uow }, issueId))
    expect(view.ships).toMatchObject([{ result: 'refused', evidence: [] }])
    expect(view.ships[0]?.detail).toStartWith(none)
    expect(await db.sql`SELECT 1 FROM factory.issue_events WHERE kind = 'shipped'`).toHaveLength(0)
  })

  test('a ship that names no commit ships what git finds landed of the Issue’s branches, and records those commits', async () => {
    const issueId = await working()
    const branches = [
      { branch: 'factory/issue_1-2', cut: 'd'.repeat(40) },
      { branch: 'factory/issue_1-1', cut: 'c'.repeat(40) },
    ]
    checkoutAnswer = ok({
      repo: '/roots/example',
      branch: 'factory/issue_1-2',
      cut: 'd'.repeat(40),
      issueCut: 'c'.repeat(40),
      branches,
    })
    landedAnswer = ok({ commits: [SHA], held: true, base: 'origin/master' })
    const shipped = value(await ship(issueId, 'call-1', 1, []))
    expect(shipped.result).toBe('applied')
    expect(landedAsked).toEqual([{ repo: '/roots/example', branches }])
    const view = value(await showQuality({ uow }, issueId))
    expect(view.ships).toMatchObject([{ result: 'accepted', reported: [SHA] }])
  })

  test('a ship that names no commit while its branch has not landed is refused with the merge window to take next', async () => {
    const issueId = await working()
    checkoutAnswer = ok({
      repo: '/roots/example',
      branch: 'factory/issue_1-1',
      cut: 'c'.repeat(40),
      issueCut: 'c'.repeat(40),
      branches: [{ branch: 'factory/issue_1-1', cut: 'c'.repeat(40) }],
    })
    landedAnswer = ok({ commits: [], held: true, base: 'origin/master' })
    const refused = value(await ship(issueId, 'call-1', 1, []))
    expect(refused.result).toBe('refused')
    expect(refused.detail).toStartWith('ship refused: nothing of factory/issue_1-1 is on origin/master yet')
    expect(refused.detail).toContain('land it first with `factory land` in the worktree')
    expect(commitReads).toBe(0)
  })

  test('commits git refuses are refused with git’s reason, and the same call may try again', async () => {
    const issueId = await working()
    commitAnswer = err(portError('refused', `commit ${SHA.slice(0, 12)} is not on origin/master: merge it first`))
    const refused = value(await ship(issueId))
    expect(refused.detail).toBe(`ship refused: commit ${SHA.slice(0, 12)} is not on origin/master: merge it first`)
    commitAnswer = ok(landed())
    const accepted = value(await ship(issueId))
    expect(accepted.result).toBe('applied')
    const view = value(await showQuality({ uow }, issueId))
    expect(view.ships.map((s) => s.result)).toEqual(['refused', 'accepted'])
  })

  test('a git that cannot answer refuses the ship, saying so', async () => {
    const issueId = await working()
    commitAnswer = err(portError('timeout', 'git fetch did not finish in time'))
    expect(value(await ship(issueId)).detail).toBe(
      'ship refused: the commits could not be read: git fetch did not finish in time',
    )
    checkoutAnswer = err(portError('gone', 'no such worktree'))
    expect(value(await ship(issueId, 'call-2')).detail).toBe(
      "ship refused: the lead's checkout could not be read: no such worktree",
    )
  })

  test('a ship without a review is accepted, and the absence is recorded with its reason (NL23)', async () => {
    const issueId = await working()
    reviewAnswer = err(portError('refused', 'agw review covered exited 1'))
    const shipped = value(await ship(issueId))
    expect(shipped.result).toBe('applied')
    expect(shipped.evidence[1]).toMatchObject({
      kind: 'review',
      payload: { status: 'unknown', tier: null, reason: 'review could not be read: agw review covered exited 1' },
    })
    expect((await stateOf(issueId)).state).toBe('watching')
  })

  test('a review that does not cover the range is evidence of its own absence, not a refusal', async () => {
    const issueId = await working()
    reviewAnswer = ok({
      tier: 'deep',
      covered: false,
      uncovered: [{ sha: SHA, subject: 'feat: a', required: 'deep', reason: 'an important finding is open' }],
    })
    const shipped = value(await ship(issueId))
    expect(shipped.evidence[1]).toMatchObject({ payload: { status: 'uncovered', tier: 'deep' } })
    expect((await stateOf(issueId)).state).toBe('watching')
  })

  test('the same call again is a replay: git is not asked and nothing doubles', async () => {
    const issueId = await working()
    value(await ship(issueId))
    const reads = commitReads
    const again = value(await ship(issueId))
    expect(again).toMatchObject({ result: 'replayed', issue: { state: 'watching', version: 5 } })
    expect(again.evidence.map((e) => e.kind)).toEqual(['commits', 'review', 'acceptance', 'ci'])
    expect(commitReads).toBe(reads)
    const [counts] = await db.sql`
      SELECT (SELECT count(*) FROM factory.quality_ships)::int AS ships, (SELECT count(*) FROM factory.quality_evidence)::int AS evidence,
             (SELECT count(*) FROM factory.issue_effects WHERE kind = 'start_watch')::int AS watches`
    expect(counts).toEqual({ ships: 1, evidence: 4, watches: 1 })
  })

  test('the Issue refusing the ship is the verb’s error: another attempt, or a closed Issue', async () => {
    const issueId = await working()
    const wrong = value(await ship(issueId, 'call-1', 2))
    expect(wrong.result).toBe('refused')
    expect(wrong.detail).toContain('attempt 2')
    await record(issueId, 'cancelled', ev('cancelled', { reason: 'no longer wanted' }, 'owner'))
    const closed = value(await ship(issueId, 'call-2'))
    expect(closed).toMatchObject({
      result: 'refused',
      detail: expect.stringContaining('it is closed: file the work as a signal with `factory signal file'),
    })
    const view = value(await showQuality({ uow }, issueId))
    expect(view.ships.map((s) => s.result)).toEqual(['refused', 'refused'])
    expect(view.ships.every((s) => s.evidence.length === 0)).toBe(true)
  })

  test('an unknown Issue is an error, not a refusal', async () => {
    const result = await ship(issueIdOf(99))
    expect(result).toEqual({ ok: false, error: { kind: 'unknown_issue', issueId: issueIdOf(99) } })
  })

  test('the lead’s checkout says where the work is: the directory, not the Issue’s repo name; the cut and branch go to git', async () => {
    const issueId = await working()
    checkoutAnswer = ok({
      repo: '/roots/example',
      branch: 'factory/issue_1-2',
      cut: 'c'.repeat(40),
      issueCut: 'b'.repeat(40),
      branches: [],
    })
    const seen: unknown[] = []
    const spy: Commits = {
      ...commits,
      read: async (input) => {
        seen.push(input)
        return commitAnswer
      },
    }
    value(
      await shipIssue(
        { ...deps(), commits: spy },
        { issueId, attempt: 1, call: 'call-1', commits: [SHA], acceptance: { statements: [] } },
      ),
    )
    expect(seen).toEqual([
      {
        repo: '/roots/example',
        branch: 'factory/issue_1-2',
        cut: 'c'.repeat(40),
        since: 'b'.repeat(40),
        reported: [SHA],
      },
    ])
    // The watch runs in that directory too.
    await runEffects()
    clock.advance(30 * 60_000)
    const proofSeen: string[] = []
    const spyProof: Proof = {
      run: async (input) => {
        proofSeen.push(input.repo)
        return ok([])
      },
    }
    value(await checkWatches(watchDeps({ proof: spyProof })))
    expect(proofSeen).toEqual(['/roots/example'])
    expect(new Set(projectsSeen)).toEqual(new Set(['/roots/example']))
  })

  test('git, agw and the lead’s checkout are never called inside a transaction', async () => {
    const issueId = await working()
    value(await ship(issueId))
    expect(inside).toEqual([])
  })
})

describe('the sentence of the result', () => {
  const shipSentence = (issueId: IssueId, result?: string, call = 'call-1') =>
    shipIssue(deps(), {
      issueId,
      attempt: 1,
      call,
      commits: [SHA],
      acceptance: { statements: [] },
      ...(result === undefined ? {} : { result }),
    })

  test('is stored as one line on the shipped event, replays, and no notice is answered', async () => {
    const id = await working()
    const first = value(await shipSentence(id, '  A chat shows its model\n  and you can change it. '))
    expect(first).not.toHaveProperty('notice')
    const stored = 'A chat shows its model and you can change it.'
    expect(await shippedPayloads(id)).toEqual([{ payload: { attempt: 1, result: stored } }])
    const again = value(await shipSentence(id, stored))
    expect(again).toMatchObject({ result: 'replayed', issue: { state: 'watching' } })
    expect(again).not.toHaveProperty('shownKept')
    expect(value(await shipSentence(id, 'Something else.'))).toMatchObject({ result: 'replayed', shownKept: true })
  })

  test('missing is a notice, never a refusal', async () => {
    const id = await working()
    expect(value(await shipSentence(id, ' '))).toMatchObject({ result: 'applied', notice: NO_RESULT_NOTICE })
    expect(value(await shipSentence(id))).toMatchObject({ result: 'replayed', notice: NO_RESULT_NOTICE })
    expect(await shippedPayloads(id)).toEqual([{ payload: { attempt: 1 } }])
  })

  test('a long one is cut at a word, with a notice', async () => {
    const id = await working()
    expect(value(await shipSentence(id, 'word '.repeat(60)))).toMatchObject({ notice: CUT_RESULT_NOTICE })
    const [row] = (await shippedPayloads(id)) as { payload: { result: string } }[]
    expect(row?.payload.result).toEndWith('word…')
    expect(row?.payload.result.length).toBeLessThanOrEqual(RESULT_MAX)
  })
})

describe('the figures of a measurement', () => {
  const payloadOf = async (issueId: IssueId, kind: string) => {
    const [row] = await db.sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = ${kind}`
    return (row as { payload: unknown }).payload
  }
  const shipFigures = (issueId: IssueId, measured?: (typeof FIGURE)[]) =>
    shipIssue(deps(), {
      issueId,
      attempt: 1,
      call: 'call-1',
      commits: [SHA],
      acceptance: { statements: [] },
      result: 'The figure is on the page.',
      ...(measured ? { measured } : {}),
    })
  const closeFigures = (issueId: IssueId, call: string, measured?: (typeof FIGURE)[]) =>
    closeIssue({ uow, clock, ids }, issueId, {
      attempt: 1,
      outcome: 'done',
      reason: 'read',
      call,
      ...(measured ? { measured } : {}),
    })

  test('are stored on a ship and on a close, and no notice is answered', async () => {
    const shipped = await working()
    await measureRow(shipped)
    expect(value(await shipFigures(shipped, [FIGURE])).notice).toBeUndefined()
    expect(await payloadOf(shipped, 'shipped')).toMatchObject({ measured: [FIGURE] })

    const closed = await working()
    await measureRow(closed)
    expect(value(await closeFigures(closed, 'c-1', [FIGURE])).notice).toBeUndefined()
    expect(await payloadOf(closed, 'closed')).toMatchObject({ measured: [FIGURE] })
  })

  test('a measurement without them ships and closes, and answers the notice, on the repeat too', async () => {
    const shipped = await working()
    await measureRow(shipped)
    expect(value(await shipFigures(shipped)).notice).toContain('not measured')
    const again = value(await shipFigures(shipped, [FIGURE]))
    expect(again).toMatchObject({ result: 'replayed', decidedKept: true })
    expect(again.notice).toContain('not measured')

    const closed = await working()
    await measureRow(closed)
    expect(value(await closeFigures(closed, 'c-1'))).toMatchObject({ result: 'applied', notice: UNMEASURED_NOTICE })
    expect(value(await closeFigures(closed, 'c-1'))).toMatchObject({ result: 'replayed', notice: UNMEASURED_NOTICE })
    expect(await stateOf(closed)).toMatchObject({ state: 'closed', outcome: 'done' })
  })

  test('an Issue of no measurement row hears nothing, and a verdict outside the three is refused', async () => {
    const id = await working()
    expect(value(await closeFigures(id, 'c-1'))).not.toHaveProperty('notice')
    const body = { attempt: 1, outcome: 'done', reason: 'read', call: 'c', measured: [{ ...FIGURE, verdict: 'half' }] }
    expect(CloseBody.safeParse(body).success).toBe(false)
    expect(ShipBody.safeParse({ attempt: 1, call: 'c', measured: body.measured }).success).toBe(false)
  })
})

describe('the cause of a fault', () => {
  /** An Issue an alert filed: its filer is the source of its first subject. */
  const alerted = async () => {
    const id = await working({ source: 'kuma' })
    await db.sql`
      INSERT INTO factory.intake_subjects (source, subject, issue_id, filed_at, last_seen, repeats, admitted)
      VALUES ('kuma', ${id}, ${id}, ${clock.now()}, ${clock.now()}, 0, true)`
    await db.sql`
      INSERT INTO factory.intake_signals
        (id, source, kind, origin, trust, fingerprint, title, text, alert, received_at, state, issue_id)
      VALUES (${id}, 'kuma', 'alert', 'infrastructure', 'machine', ${id}, 'down', '',
        ${{ subject: id, event: 'e', status: 'down', facts: {} }}, ${clock.now()}, 'filed', ${id})`
    return id
  }
  const eventOf = async (issueId: IssueId, kind: string) => {
    const [row] = await db.sql`SELECT payload FROM factory.issue_events WHERE issue_id = ${issueId} AND kind = ${kind}`
    return (row as { payload: Record<string, unknown> }).payload
  }
  const said = { cause: `  ${'c'.repeat(400)}`, operation: `GET /mail ${'o'.repeat(200)}` }
  const shipSaying = (issueId: IssueId, given: { cause?: string; operation?: string }) =>
    shipIssue(deps(), {
      issueId,
      attempt: 1,
      call: 'call-1',
      commits: [SHA],
      acceptance: { statements: [] },
      result: 'The mail route answers again.',
      ...given,
    })
  const close = (issueId: IssueId, given: { cause?: string; operation?: string }, outcome: 'done' | 'dropped') =>
    closeIssue({ uow, clock, ids }, issueId, { attempt: 1, outcome, reason: 'gone', call: 'c-1', ...given })

  test('is stored cut on a ship and on a close, and no notice is answered', async () => {
    const stored = { cause: 'c'.repeat(300), operation: `GET /mail ${'o'.repeat(110)}` }
    const shipped = await alerted()
    expect(value(await shipSaying(shipped, said)).notice).toBeUndefined()
    expect(await eventOf(shipped, 'shipped')).toMatchObject(stored)

    const closed = await alerted()
    expect(value(await close(closed, said, 'dropped'))).not.toHaveProperty('notice')
    expect(await eventOf(closed, 'closed')).toMatchObject(stored)
  })

  test('an Issue an alert filed ships and closes without it, and hears both flags, on the repeat too', async () => {
    const shipped = await alerted()
    expect(value(await shipSaying(shipped, {}))).toMatchObject({ result: 'applied', notice: CAUSELESS_NOTICE })
    // the event is never rewritten: the repeat that states one is told the stored one stands
    expect(value(await shipSaying(shipped, { cause: 'late' }))).toMatchObject({
      result: 'replayed',
      decidedKept: true,
      notice: CAUSELESS_NOTICE,
    })

    const closed = await alerted()
    expect(value(await close(closed, { cause: ' ' }, 'dropped'))).toMatchObject({ notice: CAUSELESS_NOTICE })
    expect(await eventOf(closed, 'closed')).not.toHaveProperty('cause')
    expect(CAUSELESS_NOTICE).toContain('--cause')
    expect(CAUSELESS_NOTICE).toContain('--operation')
  })

  test('any other Issue hears nothing', async () => {
    expect(value(await shipSaying(await working(), {})).notice).toBeUndefined()
    expect(value(await close(await working({ source: 'kuma' }), {}, 'done'))).not.toHaveProperty('notice')
  })
})

describe('a ship of commits that landed in another repo', () => {
  const into = (issueId: IssueId, repo: string, commits = [SHA], call = 'call-1') =>
    shipIssue(deps(), { issueId, attempt: 1, call, commits, repo, acceptance: { statements: [] } })

  test('git, the project and the Watch read the named repo, and the evidence names it without a landed range', async () => {
    commitAnswer = ok(landed({ landedRange: { base: 'b'.repeat(40), head: SHA } }))
    const issueId = await working()
    const shipped = value(await into(issueId, 'other'))
    expect(shipped.result).toBe('applied')
    const evidence = shipped.evidence.find((one) => one.kind === 'commits')
    expect(evidence?.payload).toMatchObject({ repo: 'other' })
    expect(evidence?.payload).not.toHaveProperty('landedRange')
    await runEffects()
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps()))
    expect(commitRepos).toEqual(['/repo/other'])
    // no cut exists there: the filing time is what says a commit is older than the Issue
    expect(commitSince).toEqual([clock.now().getTime() - 30 * 60_000].map((at) => new Date(at)))
    expect(new Set(projectsSeen)).toEqual(new Set(['/repo/other']))
    expect(proofInputs.map((input) => input.repo)).toEqual(['/repo/other'])
  })

  test('it is refused when it names no commit, and for a repo outside the allowed roots', async () => {
    const issueId = await working()
    const unnamed = value(await into(issueId, 'other', []))
    expect(unnamed.detail).toContain('add --commit')
    const outside = value(await into(issueId, 'outside', [SHA], 'call-2'))
    expect(outside.detail).toContain('not inside the allowed roots')
    expect(commitReads).toBe(0)
  })

  test('a work repo is refused for an Issue that is not in one, without naming it in the stored refusal', async () => {
    const issueId = await working()
    const refused = value(await into(issueId, 'theirs'))
    expect(refused.detail).toContain('names a work repository')
    expect(refused.detail).not.toContain('theirs')
    expect(commitReads).toBe(0)
  })

  test('a check waits while the project’s deploy lock is held: nothing runs, nothing regresses, then it goes on', async () => {
    let runs = 0
    let lockedDuringRun = false
    const failing: Proof = {
      run: async () => {
        runs++
        if (lockedDuringRun) deployingNow = true
        return ok([{ name: 'make verify', ok: false, detail: 'exit 1: half deployed' }])
      },
    }
    const issueId = await working()
    value(await ship(issueId))
    await runEffects()
    clock.advance(30 * 60_000)
    const pass = () => checkWatches(watchDeps({ proof: failing }))
    deployingNow = true
    for (let n = 0; n < 6; n++) {
      expect(value(await pass())).toEqual({ checked: 0, passed: 0, regressed: 0 })
      clock.advance(10 * 60_000)
    }
    expect(runs).toBe(0)
    // a deploy that starts while the checks run: their red counts for nothing
    deployingNow = false
    lockedDuringRun = true
    expect(value(await pass())).toEqual({ checked: 0, passed: 0, regressed: 0 })
    expect(runs).toBe(1)
    expect((await stateOf(issueId)).state).toBe('watching')
    deployingNow = false
    lockedDuringRun = false
    expect(value(await pass())).toEqual({ checked: 1, passed: 0, regressed: 0 })
  })

  test('the watch of a ship in another repo gives no baseline; a later one in the Issue’s repo does', async () => {
    proofAnswer = () => ok([{ name: 'make verify', ok: false, detail: 'red' }])
    const issueId = await working()
    /** Checks the open watch until its last retry has answered. */
    const regress = async () => {
      await runEffects()
      clock.advance(30 * 60_000)
      for (let n = 0; n < 20; n++) {
        if (value(await checkWatches(watchDeps())).regressed > 0) return
        clock.advance(10 * 60_000)
      }
      throw new Error('the watch did not regress')
    }
    const baseline = async () =>
      value(
        await uow.run(async ({ quality }) =>
          ok(
            await quality.baselineChecks({
              repo: '/repo/example',
              before: new Date(clock.now().getTime() + 86_400_000),
              exceptIssue: issueIdOf(999),
            }),
          ),
        ),
      )
    value(await into(issueId, 'other'))
    await regress()
    expect(await baseline()).toBeNull()
    const owned = async () =>
      value(
        await uow.run(async ({ quality }) =>
          ok(
            await quality.openRegressionChecks({
              repo: '/repo/example',
              exceptIssue: issueIdOf(999),
              now: clock.now(),
            }),
          ),
        ),
      )
    expect(await owned()).toEqual([])
    clock.advance(60_000)
    expect(value(await ship(issueId, 'call-2', 1, ['c'.repeat(40)])).result).toBe('applied')
    await regress()
    expect(await baseline()).not.toBeNull()
    expect(await owned()).not.toEqual([])
  })

  test('naming the Issue’s own repo is an ordinary ship', async () => {
    const issueId = await working()
    const shipped = value(await into(issueId, 'example'))
    expect(shipped.evidence.find((one) => one.kind === 'commits')?.payload).not.toHaveProperty('repo')
  })
})

describe('the watch', () => {
  /** A shipped Issue with its watch opened by the outbox. */
  async function watching(): Promise<IssueId> {
    const issueId = await working()
    value(await ship(issueId))
    await runEffects()
    return issueId
  }

  const watchRow = async () => {
    const [row] = await db.sql`SELECT key, window_ms::int AS window_ms, answer FROM factory.quality_watches`
    return row as { key: string; window_ms: number; answer: string | null } | undefined
  }

  test('the start_watch effect opens the watch with the project’s window, once', async () => {
    const issueId = await watching()
    expect(await watchRow()).toEqual({ key: `start_watch:${issueId}:1`, window_ms: 30 * 60_000, answer: null })
    await db.sql`UPDATE factory.issue_effects SET done_at = NULL WHERE kind = 'start_watch'`
    project = { ...project, windowMs: 1 }
    await runEffects()
    expect(await db.sql`SELECT 1 FROM factory.quality_watches`).toHaveLength(1)
    expect((await watchRow())?.window_ms).toBe(30 * 60_000)
    expect(inside).toEqual([])
  })

  test('boot gives back the claim of an open watch and leaves an answered one alone', async () => {
    await watching()
    await watching()
    const [done, open] = await db.sql`SELECT key FROM factory.quality_watches ORDER BY key`
    await db.sql`UPDATE factory.quality_watches SET answer = 'passed', answered_at = ${clock.now()} WHERE key = ${done?.key}`
    await db.sql`UPDATE factory.quality_watches SET claimed_until = ${new Date(clock.now().getTime() + 900_000)}`
    expect(value(await uow.run(async ({ quality }) => ok(await quality.releaseDeadClaims())))).toBe(1)
    const claims = await db.sql`
      SELECT key, claimed_until IS NOT NULL AS claimed FROM factory.quality_watches ORDER BY key`
    expect(claims).toEqual([
      { key: done?.key, claimed: true },
      { key: open?.key, claimed: false },
    ])
  })

  test('a ship that landed on another base has the window and the checks read for that base', async () => {
    commitAnswer = ok(landed({ base: 'v1' }))
    const issueId = await working()
    value(await ship(issueId, 'call-1', 1, [SHA], { statements: [] }, 'v1'))
    await runEffects()
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps()))
    expect(basesSeen).toEqual(['v1', 'v1', 'v1'])
  })

  test('a ship on another base is refused while that base’s project file cannot be read', async () => {
    const issueId = await working()
    projectAnswer = err(portError('timeout', 'git cat-file timed out'))
    const refused = value(await ship(issueId, 'call-1', 1, [SHA], { statements: [] }, 'v1'))
    expect(refused.result).toBe('refused')
    expect(refused.detail).toContain('the project file of v1 could not be read')
  })

  describe('when a version is first seen live', () => {
    const DEPLOYED = 'd'.repeat(40)
    const holds: Check = { name: 'deployed version', ok: true, detail: 'holds', deployed: DEPLOYED }
    const unread: Check = { name: 'deployed version', ok: false, detail: 'make version exit 2' }
    const verify: Check = { name: 'make verify', ok: true, detail: 'exit 0' }
    const broken: Check = { name: 'make verify', ok: false, detail: 'exit 1' }
    const liveOf = async (issueId: IssueId) => value(await showQuality({ uow }, issueId)).ships.map((s) => s.live)
    const passWindow = async () => {
      clock.advance(30 * 60_000)
      value(await checkWatches(watchDeps()))
    }

    test('the ship writes its own positive proof, and a green watch after it changes nothing', async () => {
      project = { ...project, deployMode: 'make' }
      proofAnswer = () => ok([holds])
      const issueId = await watching()
      const atShip = { at: clock.now(), by: 'ship' as const, commit: DEPLOYED }
      expect(await liveOf(issueId)).toEqual([atShip])
      proofAnswer = () => ok([holds, verify])
      await passWindow()
      expect(await liveOf(issueId)).toEqual([atShip])
    })

    test('the first green version check of a watch writes it, whatever else is red, and the next one does not', async () => {
      project = { ...project, deployMode: 'make' }
      proofAnswer = () => ok([unread])
      const issueId = await watching()
      expect(await liveOf(issueId)).toEqual([undefined])
      proofAnswer = () => ok([holds, broken])
      await passWindow()
      const seen = { at: clock.now(), by: 'watch' as const, commit: DEPLOYED }
      expect(await liveOf(issueId)).toEqual([seen])
      proofAnswer = () => ok([holds, verify])
      clock.advance(60_000)
      value(await checkWatches(watchDeps()))
      expect((await watchRow())?.answer).toBe('passed')
      expect(await liveOf(issueId)).toEqual([seen])
    })

    test('a push that deploys by itself: a green verify writes it without a commit', async () => {
      project = { ...project, deployMode: 'auto' }
      const issueId = await watching()
      await passWindow()
      expect(await liveOf(issueId)).toEqual([{ at: clock.now(), by: 'verify' }])
    })

    test('a project that deploys nowhere, or a ship that deploys nothing, stays without', async () => {
      const nowhere = await watching()
      await passWindow()
      expect(await liveOf(nowhere)).toEqual([undefined])
      project = { ...project, deployMode: 'auto' }
      commitAnswer = ok(landed({ paths: ['docs/a.md'] }))
      const inert = await watching()
      await passWindow()
      expect(await liveOf(inert)).toEqual([undefined])
    })
  })

  test('nothing runs before the window is over; then verify passes and the Issue closes done', async () => {
    const issueId = await watching()
    expect(value(await checkWatches(watchDeps()))).toEqual({ checked: 0, passed: 0, regressed: 0 })
    clock.advance(29 * 60_000)
    expect(value(await checkWatches(watchDeps())).checked).toBe(0)
    expect(proofRuns).toBe(0)
    clock.advance(60_000)
    expect(value(await checkWatches(watchDeps()))).toEqual({ checked: 1, passed: 1, regressed: 0 })
    expect(await stateOf(issueId)).toMatchObject({ state: 'closed', outcome: 'done' })
    expect((await watchRow())?.answer).toBe('passed')
    const view = value(await showQuality({ uow }, issueId))
    expect(view.watches[0]?.checks).toMatchObject([{ n: 1, outcome: 'green' }])
    expect(view.ships[0]?.evidence.map((e) => e.kind)).toEqual(['commits', 'review', 'acceptance', 'ci'])
    expect(inside).toEqual([])
  })

  test('an older watch that cannot be prepared is the pass’s error, and the newer one is still judged', async () => {
    const older = await watching()
    const newer = await watching()
    clock.advance(30 * 60_000)
    let looks = 0
    const projects: WatchDeps['projects'] = {
      checksOf: (repo, base) =>
        looks++ === 0 ? Promise.resolve(err(portError('gone', 'no such repo'))) : watch().checksOf(repo, base),
    }
    expect(await checkWatches(watchDeps({ projects }))).toEqual(err(portError('gone', 'no such repo')))
    expect(await stateOf(older)).toMatchObject({ state: 'watching' })
    expect(await stateOf(newer)).toMatchObject({ state: 'closed', outcome: 'done' })
  })

  test('a finished check restarts the watchdog’s count: the hang limit is for one check, not for the batch', async () => {
    await watching()
    clock.advance(30 * 60_000)
    let at = 0
    const time = passTime(() => at)
    at = 60_000
    expect(value(await withPassTime(time, () => checkWatches(watchDeps()))).checked).toBe(1)
    expect(countedMs(time)).toBe(0)
  })

  test('a pass over a watch that is answered runs nothing: a replayed tick does nothing twice', async () => {
    await watching()
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps()))
    value(await checkWatches(watchDeps()))
    expect(proofRuns).toBe(1)
    expect(await db.sql`SELECT 1 FROM factory.issue_events WHERE kind = 'watch_passed'`).toHaveLength(1)
  })

  test('two passes at once run verify once: the watch is claimed', async () => {
    await watching()
    clock.advance(30 * 60_000)
    duringProof = () => Bun.sleep(50)
    const [one, two] = await Promise.all([checkWatches(watchDeps()), checkWatches(watchDeps())])
    expect(value(one).checked + value(two).checked).toBe(1)
    expect(proofRuns).toBe(1)
  })

  describe('watches side by side', () => {
    /** A watch of the Issue's own repo, or of the other repo its ship names. */
    const watchingIn = async (repo?: string): Promise<IssueId> => {
      const issueId = await working()
      value(
        await shipIssue(deps(), {
          issueId,
          attempt: 1,
          call: 'call-1',
          commits: [SHA],
          acceptance: { statements: [] },
          ...(repo ? { repo } : {}),
        }),
      )
      await runEffects()
      return issueId
    }
    const isDone = async (issueId: IssueId) => (await stateOf(issueId)).outcome === 'done'
    /** A verify that hangs in one repo until it is let go, green everywhere; `order` is what started and ended. */
    const hanging = (hung: string) => {
      const gate = Promise.withResolvers<void>()
      const order: string[] = []
      const run: Proof['run'] = async ({ repo }) => {
        order.push(`start ${repo}`)
        if (repo === hung) await gate.promise
        order.push(`end ${repo}`)
        return ok([{ name: 'make verify', ok: true, detail: 'exit 0' }])
      }
      return { proof: { run }, order, letGo: () => gate.resolve() }
    }

    test('a verify that hangs in one repo holds no other repo, nor a watch there that falls due later', async () => {
      const slow = await watchingIn()
      const quick = await watchingIn('other')
      clock.advance(10 * 60_000)
      const later = await watchingIn('other')
      clock.advance(20 * 60_000)
      const { proof: hung, letGo } = hanging('/repo/example')
      let ended = false
      const pass = checkWatches(watchDeps({ proof: hung, rereadMs: 10 })).finally(() => {
        ended = true
      })
      try {
        await until(() => isDone(quick), 'the quick watch')
        expect(await isDone(later)).toBe(false)
        clock.advance(10 * 60_000)
        await until(() => isDone(later), 'the later watch')
        expect(await isDone(slow)).toBe(false)
        expect(ended).toBe(false)
      } finally {
        letGo()
      }
      expect(value(await pass)).toEqual({ checked: 3, passed: 3, regressed: 0 })
      expect(await isDone(slow)).toBe(true)
    })

    test('two watches of one checkout never overlap, by name or by path, and run in order', async () => {
      const first = await watchingIn()
      clock.advance(60_000)
      const second = await watchingIn('example')
      clock.advance(30 * 60_000)
      const { proof: hung, order, letGo } = hanging('/repo/example')
      const pass = checkWatches(watchDeps({ proof: hung, rereadMs: 10 }))
      try {
        await until(() => order.length > 0, 'the hung verify to start')
        await Bun.sleep(100)
        expect(order).toEqual(['start /repo/example'])
        const claims = await db.sql`SELECT issue_id FROM factory.quality_watches WHERE claimed_until IS NOT NULL`
        expect(claims).toEqual([{ issue_id: first }])
      } finally {
        letGo()
      }
      expect(value(await pass).passed).toBe(2)
      expect(order).toEqual(['start /repo/example', 'end /repo/example', 'start /repo/example', 'end /repo/example'])
      expect(await isDone(second)).toBe(true)
    })

    test('at most two checks run at once', async () => {
      for (const repo of ['a', 'b', 'c', 'd']) await watchingIn(repo)
      clock.advance(30 * 60_000)
      let now = 0
      let most = 0
      duringProof = async () => {
        most = Math.max(most, ++now)
        await Bun.sleep(30)
        now--
      }
      expect(value(await checkWatches(watchDeps({ rereadMs: 10 }))).passed).toBe(4)
      expect(most).toBe(2)
    })

    test('a check that throws ends the pass only after the other one, which is still judged', async () => {
      await watchingIn('broken')
      const slow = await watchingIn()
      clock.advance(30 * 60_000)
      const { proof: hung, order, letGo } = hanging('/repo/example')
      const run: Proof['run'] = async (input, signal) => {
        if (input.repo === '/repo/broken') throw new Error('the proof broke')
        return hung.run(input, signal)
      }
      let ended = false
      const pass = checkWatches(watchDeps({ proof: { run }, rereadMs: 10 })).then(
        () => 'returned',
        (error: unknown) => {
          ended = true
          return String(error)
        },
      )
      try {
        await until(() => order.length > 0, 'the hung verify to start')
        await Bun.sleep(100)
        expect(ended).toBe(false)
      } finally {
        letGo()
      }
      expect(await pass).toBe('Error: the proof broke')
      expect(await isDone(slow)).toBe(true)
    })

    test('a stopping server starts nothing new', async () => {
      await watchingIn()
      await watchingIn()
      clock.advance(30 * 60_000)
      const stopping = new AbortController()
      duringProof = async () => stopping.abort()
      value(await checkWatches(watchDeps({ signal: stopping.signal })))
      expect(proofRuns).toBe(1)
    })

    test('a check that ends beside an older one that hangs leaves the watchdog’s count alone', async () => {
      await watchingIn()
      const quick = await watchingIn('other')
      clock.advance(30 * 60_000)
      const { proof: hung, letGo } = hanging('/repo/example')
      let at = 0
      const time = passTime(() => at)
      at = 60_000
      const pass = withPassTime(time, () => checkWatches(watchDeps({ proof: hung, rereadMs: 10 })))
      try {
        await until(() => isDone(quick), 'the quick watch')
        await Bun.sleep(50)
        expect(countedMs(time)).toBe(60_000)
      } finally {
        letGo()
      }
      value(await pass)
      expect(countedMs(time)).toBe(0)
    })
  })

  test('no check before the server has settled: a restart is a deploy', async () => {
    await watching()
    clock.advance(30 * 60_000)
    const checksFrom = new Date(clock.now().getTime() + 120_000)
    expect(value(await checkWatches(watchDeps({ checksFrom }))).checked).toBe(0)
    expect(proofRuns).toBe(0)
    clock.advance(120_000)
    expect(value(await checkWatches(watchDeps({ checksFrom }))).checked).toBe(1)
  })

  test('a red check is retried 1, 2 and 10 minutes later; the red after the last retry regresses to the lead', async () => {
    const issueId = await watching()
    proofAnswer = () => ok([{ name: 'make verify', ok: false, detail: 'exit 1: boom' }])
    clock.advance(30 * 60_000)
    const times: number[] = []
    for (let minutes = 0; minutes <= 14; minutes++) {
      const pass = value(await checkWatches(watchDeps()))
      if (pass.checked > 0) times.push(minutes)
      if (pass.regressed > 0) break
      clock.advance(60_000)
    }
    expect(times).toEqual([0, 1, 3, 13])
    expect(await stateOf(issueId)).toMatchObject({ state: 'working', outcome: null })
    const [regressed] = await db.sql`SELECT payload FROM factory.issue_events WHERE kind = 'regressed'`
    expect(regressed?.payload).toEqual({ watch: 1, detail: 'make verify failed: exit 1: boom' })
    expect((await watchRow())?.answer).toBe('regressed')
    const view = value(await showQuality({ uow }, issueId))
    expect(view.watches[0]?.checks.map((c) => c.outcome)).toEqual(['red', 'red', 'red', 'red'])
  })

  describe('an Issue born from an alert waits for its subject', () => {
    const MIN = 60_000
    const subject = 'Infra load5 per core'
    const alertAt = (upAt: Date | null) => async () => [{ subject, upAt, windowMs: 5 * MIN }]
    const checksOf = async (issueId: IssueId) =>
      value(await showQuality({ uow }, issueId)).watches[0]?.checks.map((c) => c.outcome)

    test('a subject still down at the end of the hold keeps the watch open and regresses it after the retries', async () => {
      const issueId = await watching()
      clock.advance(30 * MIN)
      const times: number[] = []
      for (let minutes = 0; minutes <= 14; minutes++) {
        const pass = value(await checkWatches(watchDeps({ alerts: alertAt(null) })))
        if (pass.checked > 0) times.push(minutes)
        if (pass.regressed > 0) break
        expect(await stateOf(issueId)).toMatchObject({ state: 'watching' })
        clock.advance(MIN)
      }
      expect(times).toEqual([0, 1, 3, 13])
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
      const [regressed] = await db.sql`SELECT payload FROM factory.issue_events WHERE kind = 'regressed'`
      expect(regressed?.payload).toEqual({ watch: 1, detail: `alert failed: still down: ${subject}` })
    })

    test('a subject that came back less than one window ago neither passes nor regresses; one window up ends the watch', async () => {
      const issueId = await watching()
      clock.advance(30 * MIN)
      const upAt = new Date(clock.now().getTime() - 2 * MIN)
      expect(value(await checkWatches(watchDeps({ alerts: alertAt(upAt) })))).toEqual({
        checked: 1,
        passed: 0,
        regressed: 0,
      })
      expect(await stateOf(issueId)).toMatchObject({ state: 'watching' })
      // looked at again after the recheck delay, not before
      clock.advance(4 * MIN)
      expect(value(await checkWatches(watchDeps({ alerts: alertAt(upAt) }))).checked).toBe(0)
      clock.advance(MIN)
      expect(value(await checkWatches(watchDeps({ alerts: alertAt(upAt) })))).toEqual({
        checked: 1,
        passed: 1,
        regressed: 0,
      })
      expect(await stateOf(issueId)).toMatchObject({ state: 'closed', outcome: 'done' })
      expect(await checksOf(issueId)).toEqual(['blocked', 'green'])
    })

    test('a subject that went down again while the watch waited reads as down', async () => {
      const issueId = await watching()
      clock.advance(30 * MIN)
      const up = new Date(clock.now().getTime() - MIN)
      value(await checkWatches(watchDeps({ alerts: alertAt(up) })))
      clock.advance(5 * MIN)
      value(await checkWatches(watchDeps({ alerts: alertAt(null) })))
      expect(await stateOf(issueId)).toMatchObject({ state: 'watching' })
      expect(await checksOf(issueId)).toEqual(['blocked', 'red'])
    })

    test('an inert change does not excuse a subject that is down: the alert check is never marked inherited', async () => {
      // docs only, under deploy mode make: a red make target or probe is inherited and the watch passes over it
      project = { ...project, deployMode: 'make' }
      commitAnswer = ok(landed({ paths: ['docs/a.md'] }))
      const issueId = await watching()
      clock.advance(30 * MIN)
      for (let run = 0; run < 4; run++) {
        expect(value(await checkWatches(watchDeps({ alerts: alertAt(null) }))).passed).toBe(0)
        clock.advance(10 * MIN)
      }
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
      expect(await checksOf(issueId)).toEqual(['red', 'red', 'red', 'red'])
    })

    const sinceBefore = (downFrom: Date) => async () => [{ subject, upAt: null, windowMs: 45 * MIN, downFrom }]

    test('a down whose window began before the ship holds the watch without a regression, for two windows', async () => {
      const downFrom = new Date(clock.now().getTime() - MIN)
      const issueId = await watching()
      clock.advance(30 * MIN)
      value(await checkWatches(watchDeps({ alerts: sinceBefore(downFrom) })))
      expect(await checksOf(issueId)).toEqual(['blocked'])
      clock.advance(60 * MIN)
      value(await checkWatches(watchDeps({ alerts: sinceBefore(downFrom) })))
      expect(await checksOf(issueId)).toEqual(['blocked', 'red'])
    })

    test('a red make verify beside an old down is not hidden: the watch regresses after the retries', async () => {
      const downFrom = new Date(clock.now().getTime() - MIN)
      const issueId = await watching()
      proofAnswer = () => ok([{ name: 'make verify', ok: false, detail: 'exit 1: boom' }])
      clock.advance(30 * MIN)
      for (let run = 0; run < 4; run++) {
        value(await checkWatches(watchDeps({ alerts: sinceBefore(downFrom) })))
        clock.advance(10 * MIN)
      }
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
      expect(await checksOf(issueId)).toEqual(['red', 'red', 'red', 'red'])
    })

    test('an Issue with no alert subject, or a deploy that reads none, is watched as before', async () => {
      const issueId = await watching()
      clock.advance(30 * MIN)
      expect(value(await checkWatches(watchDeps({ alerts: async () => [] }))).passed).toBe(1)
      expect(await stateOf(issueId)).toMatchObject({ state: 'closed', outcome: 'done' })
      await watching()
      clock.advance(30 * MIN)
      expect(value(await checkWatches(watchDeps())).passed).toBe(1)
    })
  })

  test('a reachability red is blocked until six hours after the window, then it is an ordinary red', async () => {
    const issueId = await watching()
    proofAnswer = () =>
      ok([
        {
          name: 'make verify',
          ok: false,
          detail: 'exit 2: ssh: connect to host <host> port 2222: Operation timed out\nmake: *** [verify] Error 1',
        },
      ])
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps()))
    expect(await stateOf(issueId)).toMatchObject({ state: 'watching' })
    clock.advance(6 * 60 * 60_000)
    value(await checkWatches(watchDeps()))
    const view = value(await showQuality({ uow }, issueId))
    expect(view.watches[0]?.checks.map((c) => c.outcome)).toEqual(['blocked', 'red'])
    expect(await stateOf(issueId)).toMatchObject({ state: 'watching' })
  })

  test('a red that clears on a retry passes: a flaky probe never reaches the lead', async () => {
    const issueId = await watching()
    let first = true
    proofAnswer = () => {
      const ok1 = !first
      first = false
      return ok([{ name: 'probe', ok: ok1, detail: ok1 ? 'HTTP 200' : 'HTTP 503' }])
    }
    clock.advance(30 * 60_000)
    expect(value(await checkWatches(watchDeps())).passed).toBe(0)
    clock.advance(60_000)
    expect(value(await checkWatches(watchDeps())).passed).toBe(1)
    expect(await stateOf(issueId)).toMatchObject({ state: 'closed', outcome: 'done' })
    expect(await db.sql`SELECT 1 FROM factory.issue_events WHERE kind = 'regressed'`).toHaveLength(0)
  })

  describe('a make target that was red before the ship', () => {
    const verifyRed = (n: number): Check => ({
      name: 'make verify',
      ok: false,
      detail: `exit 2: drift-check: ${n} pending macOS updates`,
    })

    /** Another Issue of the repo whose watch ran verify a few minutes before this Issue ships. */
    async function earlierWatch(checks: Check[]): Promise<void> {
      const other = await working()
      value(await ship(other, 'call-other'))
      await runEffects()
      clock.advance(5 * 60_000)
      await db.sql`
        INSERT INTO factory.quality_checks (watch_key, n, at, outcome, checks)
        VALUES (${`start_watch:${other}:1`}, 1, ${clock.now()}, ${checks.every((c) => c.ok) ? 'green' : 'red'},
                ${checks})`
      await db.sql`UPDATE factory.quality_watches SET answer = 'ended', answered_at = ${clock.now()} WHERE issue_id = ${other}`
      clock.advance(5 * 60_000)
    }

    async function regressesWith(now: Check[]): Promise<{ regressed: number; state: string }> {
      const issueId = await working()
      value(await ship(issueId))
      await runEffects()
      proofAnswer = () => ok(now)
      clock.advance(30 * 60_000)
      let regressed = 0
      for (let minutes = 0; minutes <= 14; minutes++) {
        regressed += value(await checkWatches(watchDeps())).regressed
        clock.advance(60_000)
      }
      return { regressed, state: (await stateOf(issueId)).state }
    }

    test('failing the same way is not the Issue’s regression: the watch passes and records the check as inherited', async () => {
      await earlierWatch([verifyRed(3)])
      const result = await regressesWith([verifyRed(7)])
      expect(result).toEqual({ regressed: 0, state: 'closed' })
      const [row] = await db.sql`
        SELECT c.checks, c.outcome FROM factory.quality_checks c
        JOIN factory.quality_watches w ON w.key = c.watch_key WHERE w.answer = 'passed'`
      expect(row?.outcome).toBe('green')
      expect(row?.checks).toMatchObject([{ name: 'make verify', ok: false, inherited: true }])
    })

    test('failing differently than before is still the Issue’s regression', async () => {
      await earlierWatch([verifyRed(3)])
      const result = await regressesWith([{ name: 'make verify', ok: false, detail: 'exit 1: a test broke' }])
      expect(result).toEqual({ regressed: 1, state: 'working' })
    })

    test('a green run before the ship leaves the red to the Issue', async () => {
      await earlierWatch([{ name: 'make verify', ok: true, detail: 'exit 0' }])
      const result = await regressesWith([verifyRed(7)])
      expect(result).toEqual({ regressed: 1, state: 'working' })
    })

    test('with no run before the ship the red is the Issue’s', async () => {
      expect(await regressesWith([verifyRed(7)])).toEqual({ regressed: 1, state: 'working' })
    })

    /** Another Issue of the repo whose watch ended in a regression on `checks` (its lead has it), after this ship began or before it. */
    async function regressedElsewhere(checks: Check[]): Promise<IssueId> {
      const other = await working()
      value(await ship(other, 'call-owner'))
      await runEffects()
      clock.advance(5 * 60_000)
      await db.sql`
        INSERT INTO factory.quality_checks (watch_key, n, at, outcome, checks)
        VALUES (${`start_watch:${other}:1`}, 1, ${clock.now()}, 'red', ${checks})`
      await db.sql`UPDATE factory.quality_watches SET answer = 'regressed', answered_at = ${clock.now()} WHERE issue_id = ${other}`
      return other
    }

    test('a red another Issue’s watch regressed on is that lead’s: this watch passes, the check inherited', async () => {
      // this Issue ships first, so no run precedes its ship: only the other lead's regression, after it, says the red was there
      const issueId = await working()
      value(await ship(issueId))
      await runEffects()
      await regressedElsewhere([verifyRed(3)])
      proofAnswer = () => ok([verifyRed(7)])
      clock.advance(30 * 60_000)
      let regressed = 0
      for (let minutes = 0; minutes <= 14; minutes++) {
        regressed += value(await checkWatches(watchDeps())).regressed
        clock.advance(60_000)
      }
      expect({ regressed, state: (await stateOf(issueId)).state }).toEqual({ regressed: 0, state: 'closed' })
    })

    test('a red another Issue regressed on and since passed is gone: it is this Issue’s again', async () => {
      const other = await regressedElsewhere([verifyRed(3)])
      clock.advance(60_000)
      await db.sql`
        INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
        VALUES (${`start_watch:${other}:2`}, ${other}, 1, 2, ${clock.now()}, 0, 'passed', ${clock.now()})`
      await db.sql`
        INSERT INTO factory.quality_checks (watch_key, n, at, outcome, checks)
        VALUES (${`start_watch:${other}:2`}, 1, ${clock.now()}, 'green', ${[{ name: 'make verify', ok: true, detail: 'exit 0' }]})`
      clock.advance(60_000)
      expect(await regressesWith([verifyRed(7)])).toEqual({ regressed: 1, state: 'working' })
    })

    test('only an Issue’s latest regressed watch is owned: a red its lead fixed since is gone', async () => {
      const issueId = await working()
      value(await ship(issueId))
      await runEffects()
      const other = await regressedElsewhere([verifyRed(3)])
      clock.advance(60_000)
      // the other lead fixed that red and regressed again on something else
      await db.sql`
        INSERT INTO factory.quality_watches (key, issue_id, attempt, watch, started_at, window_ms, answer, answered_at)
        VALUES (${`start_watch:${other}:2`}, ${other}, 1, 2, ${clock.now()}, 0, 'regressed', ${clock.now()})`
      await db.sql`
        INSERT INTO factory.quality_checks (watch_key, n, at, outcome, checks)
        VALUES (${`start_watch:${other}:2`}, 1, ${clock.now()}, 'red', ${[{ name: 'make verify', ok: false, detail: 'exit 1: a test broke' }]})`
      proofAnswer = () => ok([verifyRed(7)])
      clock.advance(30 * 60_000)
      let regressed = 0
      for (let minutes = 0; minutes <= 14; minutes++) {
        regressed += value(await checkWatches(watchDeps())).regressed
        clock.advance(60_000)
      }
      expect(regressed).toBe(1)
    })

    test('the Issue’s own earlier regression does not excuse its next red', async () => {
      const issueId = await working()
      let regressed = 0
      for (const [call, n] of [
        ['call-1', 3],
        ['call-2', 7],
      ] as const) {
        value(await ship(issueId, call))
        await runEffects()
        proofAnswer = () => ok([verifyRed(n)])
        clock.advance(30 * 60_000)
        for (let minutes = 0; minutes <= 14; minutes++) {
          regressed += value(await checkWatches(watchDeps())).regressed
          clock.advance(60_000)
        }
      }
      expect(regressed).toBe(2)
    })
  })

  test('twice back to the lead, the third regression is a stall', async () => {
    const issueId = await working()
    proofAnswer = () => ok([{ name: 'make verify', ok: false, detail: 'exit 1' }])
    const states: string[] = []
    for (let round = 1; round <= 3; round++) {
      value(await ship(issueId, `call-${round}`, 1, [SHA]))
      await runEffects()
      clock.advance(30 * 60_000)
      for (let i = 0; i < 20; i++) {
        if (value(await checkWatches(watchDeps())).regressed > 0) break
        clock.advance(60_000)
      }
      const now = await stateOf(issueId)
      states.push(`${now.state}${now.wait_reason ? `:${now.wait_reason}` : ''}`)
    }
    expect(states).toEqual(['working', 'working', 'waiting:regressed'])
  })

  describe('a ship of a project that deploys with make', () => {
    const lacking: Check = {
      name: 'deployed version',
      ok: false,
      lacks: true,
      detail: `deployed ${'1'.repeat(12)} does not hold ${'f'.repeat(12)}, where the work landed: \`make deploy\` has not run on it`,
    }

    test('is refused, naming the missing deploy, while the deployed version lacks the landed commit', async () => {
      project = { ...project, deployMode: 'make' }
      proofAnswer = () => ok([lacking])
      const issueId = await working()
      const refused = value(await ship(issueId, 'call-1'))
      expect(refused.result).toBe('refused')
      expect(refused.detail).toContain('does not hold')
      expect(refused.detail).toContain('make deploy')
      expect(refused.detail).toContain('factory deploy-lock --project example')
      expect(refused.detail).toContain('wait for the deploy run of the landed commit')
      expect(inside).toEqual([])
      expect(proofInputs).toEqual([
        {
          repo: '/repo/example',
          makeVerify: false,
          probes: [],
          version: { landedAt: 'e'.repeat(40), commits: ['a'.repeat(40)] },
        },
      ])
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
      proofAnswer = () => ok([{ name: 'deployed version', ok: true, detail: 'deployed holds' }])
      expect(value(await ship(issueId, 'call-2')).result).toBe('applied')
    })

    describe('on a cadence', () => {
      const waits = { state: 'waiting', wait_reason: 'release' }
      beforeEach(() => {
        project = { ...project, deployMode: 'make', cadence: { everyMs: 7_200_000, project: 'demo~1a2b' } }
      })

      test('is accepted before it is live, waits for its release, and no watch begins', async () => {
        proofAnswer = () => ok([lacking])
        const issueId = await working()
        for (const answer of [value(await ship(issueId)), value(await ship(issueId))]) {
          expect(answer.notice).toContain('landed, waits for its release')
        }
        expect(await stateOf(issueId)).toMatchObject(waits)
        expect((await outbox(issueId)).map(({ kind }: { kind: string }) => kind)).not.toContain('start_watch')
        const [shipped] = await shippedPayloads(issueId)
        expect(shipped.payload.release).toEqual({ commit: 'e'.repeat(40), repo: 'demo~1a2b' })
      })

      test('waits too while the live version cannot be read, and says why it may not wait for the timer', async () => {
        proofAnswer = () => ok([{ name: 'deployed version', ok: false, detail: 'make version exit 2' }])
        const issueId = await working()
        const urgent = { ...deps(), urgency: async () => 'security' as const }
        const body = { issueId, attempt: 1, call: 'call-1', commits: [SHA], acceptance: { statements: [] } }
        expect(value(await shipIssue(urgent, body)).result).toBe('applied')
        expect(await stateOf(issueId)).toMatchObject(waits)
        const [shipped] = await shippedPayloads(issueId)
        expect(shipped.payload.release).toMatchObject({ urgent: 'security' })
      })

      test('is watched at once where the live version holds it already', async () => {
        proofAnswer = () => ok([{ name: 'deployed version', ok: true, detail: 'deployed holds', deployed: SHA }])
        const issueId = await working()
        const answer = value(await ship(issueId))
        expect(answer.notice ?? '').not.toContain('waits for its release')
        expect(await stateOf(issueId)).toMatchObject({ state: 'watching' })
      })

      test('on another base is refused while it is not live: no timer releases that base', async () => {
        proofAnswer = () => ok([lacking])
        const refused = value(await ship(await working(), 'call-1', 1, [SHA], { statements: [] }, 'next'))
        expect(refused.result).toBe('refused')
      })
    })

    test('a row of a plan released together waits for its tests where there is no cadence, unless it may not wait', async () => {
      project = { ...project, deployMode: 'make', batch: { afterMs: 3_600_000, workflow: 'full.yml', paths: [] } }
      proofAnswer = () => ok([{ name: 'deployed version', ok: true, detail: 'deployed holds' }])
      const shipAs = async (extra: Partial<ReturnType<typeof deps>>) => {
        const issueId = await working()
        const body = { issueId, attempt: 1, call: 'call-1', commits: [SHA], acceptance: { statements: [] } }
        const answer = value(await shipIssue({ ...deps(), testsWait: async () => 'demo', ...extra }, body))
        return { notice: answer.notice ?? '', state: await stateOf(issueId) }
      }
      const held = await shipAs({})
      expect(held.state).toMatchObject({ state: 'waiting', wait_reason: 'release' })
      expect(held.notice).toContain('the one full test run of its plan')
      expect((await shipAs({ urgency: async () => 'security' as const })).state).toMatchObject({ state: 'watching' })
    })

    test('a ship that names no commit is held to its own merge, not to the tip another lead moved', async () => {
      project = { ...project, deployMode: 'make' }
      checkoutAnswer = ok({
        repo: '/repo/example',
        branch: 'factory/1-1',
        cut: 'c'.repeat(40),
        issueCut: 'c'.repeat(40),
        branches: [{ branch: 'factory/1-1', cut: 'c'.repeat(40) }],
      })
      landedAnswer = ok({ commits: [SHA], held: true, base: 'origin/master' })
      expect(value(await ship(await working(), 'call-1', 1, [])).result).toBe('applied')
      expect(proofInputs).toMatchObject([{ version: { landedAt: 'e'.repeat(40) } }])
    })

    test('a stacked land ships the first Issue while the deploy between them lacks only the second', async () => {
      const repo = await startGitRepo()
      try {
        const cut = await repo.git('rev-parse', 'HEAD')
        const squashed = async (branch: string, file: string) => {
          await repo.git('checkout', '-q', '-b', branch, cut)
          await repo.commit(file, 'x\n', `wip ${file}`)
          await repo.git('checkout', '-q', 'master')
          await repo.git('merge', '-q', '--squash', branch)
          await repo.git('commit', '-q', '-m', `feat: ${file}`)
          await repo.git('push', '-q', 'origin', 'master')
          return repo.git('rev-parse', 'HEAD')
        }
        const mine = await squashed('factory/1-1', 'mine.ts')
        await squashed('factory/2-1', 'theirs.ts')
        checkoutAnswer = ok({
          repo: repo.path,
          branch: 'factory/1-1',
          cut,
          issueCut: cut,
          branches: [{ branch: 'factory/1-1', cut }],
        })
        project = { ...project, deployMode: 'make' }
        // the deploy ran between the two merges
        const deployed: Proof = {
          run: async (input) => {
            if (!input.version || 'problem' in input.version) return ok([])
            const held = await deployedHolds(repo.path, mine, input.version.landedAt)
            return ok([{ name: 'deployed version', ...held }])
          },
        }
        const answer = value(
          await shipIssue(
            { ...deps(), commits: new GitCommits(), proof: deployed },
            {
              issueId: await working(),
              attempt: 1,
              call: 'call-1',
              commits: [mine],
              acceptance: { statements: [] },
            },
          ),
        )
        expect(answer).toMatchObject({ result: 'applied', detail: null })
      } finally {
        await repo.stop()
      }
    })

    test('a ship that names its commit is held to the newest land git found of the Issue', async () => {
      project = { ...project, deployMode: 'make' }
      commitAnswer = ok(landed({ deployAt: 'd'.repeat(40) }))
      value(await ship(await working(), 'call-1'))
      expect(proofInputs).toMatchObject([{ version: { landedAt: 'd'.repeat(40) } }])
    })

    test('a ship that names its commit asks for the tip where git found no merge commit too', async () => {
      project = { ...project, deployMode: 'make' }
      commitAnswer = ok(landed({ mergedSha: null }))
      value(await ship(await working(), 'call-1'))
      expect(proofInputs).toMatchObject([{ version: { landedAt: 'f'.repeat(40) } }])
    })

    test('a version that cannot be read never refuses: the Watch reports it', async () => {
      project = { ...project, deployMode: 'make' }
      proofAnswer = () => ok([{ name: 'deployed version', ok: false, detail: 'make version exit 2' }])
      expect(value(await ship(await working(), 'call-1')).result).toBe('applied')
      proofAnswer = () => err(portError('gone', 'the server is stopping'))
      expect(value(await ship(await working(), 'call-1')).result).toBe('applied')
    })

    test('asks nothing of a change that deploys nothing, or of a project that does not deploy with make', async () => {
      proofAnswer = () => ok([lacking])
      project = { ...project, deployMode: 'make' }
      commitAnswer = ok(landed({ paths: ['docs/a.md'] }))
      expect(value(await ship(await working(), 'call-1')).result).toBe('applied')
      expect(proofRuns).toBe(0)
      commitAnswer = ok(landed())
      for (const deployMode of ['none', 'auto'] as const) {
        project = { ...project, deployMode }
        expect(value(await ship(await working(), 'call-1')).result).toBe('applied')
      }
      expect(proofRuns).toBe(0)
    })
  })

  describe('a ship after an alert regressed the last one', () => {
    /** An Issue shipped once, then taken back to its lead by a monitor's `down` while the Watch ran. */
    async function regressedByAlert(): Promise<IssueId> {
      const issueId = await working()
      value(await ship(issueId, 'call-1'))
      await record(
        issueId,
        'regressed-1',
        ev('regressed', { watch: 1, detail: 'Infra load5 per core >= 1.5' }, 'factory'),
      )
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
      alertsDownNow = ['Infra load5 per core']
      return issueId
    }

    test('is refused while the alert is down and the ship names no new commit', async () => {
      const issueId = await regressedByAlert()
      const refused = value(await ship(issueId, 'call-2'))
      expect(refused.result).toBe('refused')
      expect(refused.detail).toContain('Infra load5 per core')
      expect(refused.detail).not.toContain('factory issue ask')
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
    })

    test('a new commit, or an alert that is up, goes through', async () => {
      const issueId = await regressedByAlert()
      expect(value(await ship(issueId, 'call-2', 1, ['9'.repeat(40)])).result).toBe('applied')
      const again = await regressedByAlert()
      alertsDownNow = []
      expect(value(await ship(again, 'call-2')).result).toBe('applied')
    })

    test('a Watch that regressed on its alert check holds the ship the same way: the subject is still down', async () => {
      const issueId = await working()
      value(await ship(issueId, 'call-1'))
      await runEffects()
      clock.advance(30 * 60_000)
      for (let i = 0; i < 20; i++) {
        const pass = value(
          await checkWatches(
            watchDeps({ alerts: async () => [{ subject: 'Infra load5 per core', upAt: null, windowMs: 300_000 }] }),
          ),
        )
        if (pass.regressed > 0) break
        clock.advance(60_000)
      }
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
      alertsDownNow = ['Infra load5 per core']
      const refused = value(await ship(issueId, 'call-2'))
      expect(refused.result).toBe('refused')
      expect(refused.detail).toContain('Infra load5 per core')
      alertsDownNow = []
      expect(value(await ship(issueId, 'call-3')).result).toBe('applied')
    })

    test('a regression of the Watch’s own checks does not hold the ship', async () => {
      const issueId = await working()
      value(await ship(issueId, 'call-1'))
      await runEffects()
      proofAnswer = () => ok([{ name: 'make verify', ok: false, detail: 'exit 1: boom' }])
      clock.advance(30 * 60_000)
      for (let i = 0; i < 20; i++) {
        if (value(await checkWatches(watchDeps())).regressed > 0) break
        clock.advance(60_000)
      }
      alertsDownNow = ['Infra load5 per core']
      expect(value(await ship(issueId, 'call-2')).result).toBe('applied')
    })
  })

  describe('the pull request head beside the merged commit', () => {
    const headRead = (sameTree: boolean): Result<CiRead> =>
      ok({ status: 'green', url: null, reason: null, pr: 4, headSha: 'd'.repeat(40), base: 'master', sameTree })

    /** The ledger keys a repo by the text its Issues name it by, here the path `/repo/example`. */
    const ledger = async (workflow: string, event: string, runId: number) => {
      await db.sql`
        INSERT INTO factory.ci_runs (repo, run_id, workflow, event, head_branch, head_sha, queued_at, started_at, finished_at, conclusion)
        VALUES ('/repo/example', ${runId}, ${workflow}, ${event}, 'master', 'x', ${clock.now()}, ${clock.now()}, ${clock.now()}, 'success')`
    }

    /** What the first check of a shipped Issue's Watch asks CI with. */
    async function askedHead(runs: readonly [string, string][], sameTree = true) {
      shipCi = headRead(sameTree)
      const issueId = await working()
      for (const [index, [workflow, event]] of runs.entries()) await ledger(workflow, event, index + 1)
      value(await ship(issueId, 'call-1'))
      await runEffects()
      clock.advance(30 * 60_000)
      value(await checkWatches(watchDeps()))
      return proofInputs.at(-1)?.ci?.head
    }

    const both: [string, string][] = [
      ['ci', 'pull_request'],
      ['ci', 'push'],
    ]

    test('stands for it where the trees are equal and the ledger knows the repo', async () => {
      expect(await askedHead(both)).toEqual({ sha: 'd'.repeat(40), pushOnly: false })
    })

    test('says so where a workflow runs on push alone', async () => {
      expect(await askedHead([...both, ['deploy', 'push']])).toEqual({ sha: 'd'.repeat(40), pushOnly: true })
    })

    test('does not stand with unequal trees', async () => {
      expect(await askedHead(both, false)).toBeUndefined()
    })

    test('does not stand in a repo the ledger holds nothing of', async () => {
      expect(await askedHead([])).toBeUndefined()
    })
  })

  describe('a ship after a regression on the default branch’s CI', () => {
    const red: CiState = { status: 'red', url: 'https://ci.example/run/1', reason: 'Sonar failure' }

    /** An Issue whose first watch regressed on the check named, back with its lead. */
    async function regressedOn(name: string): Promise<IssueId> {
      const issueId = await working()
      value(await ship(issueId, 'call-1'))
      await runEffects()
      proofAnswer = () => ok([{ name, ok: false, detail: 'exit 1: boom' }])
      clock.advance(30 * 60_000)
      for (let i = 0; i < 20; i++) {
        if (value(await checkWatches(watchDeps())).regressed > 0) break
        clock.advance(60_000)
      }
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
      return issueId
    }

    test('is refused while the CI of the landed commit is still red, and goes through once it is not', async () => {
      const issueId = await regressedOn('ci')
      commitCi = ok(red)
      const refused = value(await ship(issueId, 'call-2'))
      expect(refused.result).toBe('refused')
      expect(refused.detail).toContain(`CI is still red for ${'e'.repeat(7)}: Sonar failure (https://ci.example/run/1)`)
      expect(refused.detail).not.toContain('factory issue ask')
      expect(await stateOf(issueId)).toMatchObject({ state: 'working' })
      commitCi = ok({ status: 'running', url: null, reason: 'Sonar is still running' })
      expect(value(await ship(issueId, 'call-3')).result).toBe('applied')
      expect(await stateOf(issueId)).toMatchObject({ state: 'watching' })
    })

    test('goes through once a later commit that contains the landed one is green', async () => {
      const issueId = await regressedOn('ci')
      commitCi = ok(red)
      clearance = ok('f'.repeat(40))
      expect(value(await ship(issueId, 'call-2')).result).toBe('applied')
    })

    test('later commits that cannot be read never refuse', async () => {
      const issueId = await regressedOn('ci')
      commitCi = ok(red)
      clearance = err(portError('unreadable', 'github 502'))
      expect(value(await ship(issueId, 'call-2')).result).toBe('applied')
    })

    test('a CI that cannot be read never refuses', async () => {
      const issueId = await regressedOn('ci')
      commitCi = err(portError('refused', 'no token'))
      expect(value(await ship(issueId, 'call-2')).result).toBe('applied')
    })

    test('a regression of another check does not hold the ship, even with a red CI', async () => {
      const issueId = await regressedOn('make verify')
      commitCi = ok(red)
      expect(value(await ship(issueId, 'call-2')).result).toBe('applied')
    })

    test('a project that ships by push never asks GitHub', async () => {
      const issueId = await regressedOn('ci')
      project = { ...project, ci: false }
      commitCi = ok(red)
      expect(value(await ship(issueId, 'call-2')).result).toBe('applied')
    })
  })

  test('a blocked checkout is neither a pass nor a regression: verify looks again later', async () => {
    const issueId = await watching()
    let blocked = true
    proofAnswer = () =>
      ok(
        blocked
          ? [{ name: 'checkout', ok: false, blocked: true, detail: 'the checkout is on another branch' }]
          : [{ name: 'make verify', ok: true, detail: 'exit 0' }],
      )
    clock.advance(30 * 60_000)
    expect(value(await checkWatches(watchDeps())).checked).toBe(1)
    clock.advance(60_000)
    expect(value(await checkWatches(watchDeps())).checked).toBe(0)
    blocked = false
    clock.advance(5 * 60_000)
    expect(value(await checkWatches(watchDeps())).passed).toBe(1)
    expect(await stateOf(issueId)).toMatchObject({ state: 'closed', outcome: 'done' })
    const view = value(await showQuality({ uow }, issueId))
    expect(view.watches[0]?.checks.map((c) => c.outcome)).toEqual(['blocked', 'green'])
  })

  test('an unread CI passes the watch and its mark is stored with the check', async () => {
    const issueId = await watching()
    proofAnswer = () => ok([{ name: 'ci', ok: true, unread: true, detail: 'CI was not read: no token' }])
    clock.advance(30 * 60_000)
    expect(value(await checkWatches(watchDeps())).passed).toBe(1)
    const view = value(await showQuality({ uow }, issueId))
    expect(view.watches[0]?.checks.at(-1)?.checks).toMatchObject([{ name: 'ci', ok: true, unread: true }])
  })

  test('an Issue cancelled while verify runs: the watch ends, nothing is recorded on the Issue', async () => {
    const issueId = await watching()
    clock.advance(30 * 60_000)
    duringProof = async () => {
      await record(issueId, 'cancelled', ev('cancelled', { reason: 'stop' }, 'owner'))
    }
    value(await checkWatches(watchDeps()))
    expect((await watchRow())?.answer).toBe('ended')
    expect(await stateOf(issueId)).toMatchObject({ state: 'closed', outcome: 'cancelled' })
    expect(await db.sql`SELECT 1 FROM factory.issue_events WHERE kind IN ('watch_passed', 'regressed')`).toHaveLength(0)
  })

  test('the version check reads what the ship found: landed commit and whether it deploys', async () => {
    const seen: unknown[] = []
    const spy: Proof = {
      run: async (input) => {
        seen.push(input.version)
        return ok([])
      },
    }
    project = { ...project, deployMode: 'make' }
    const issueId = await watching()
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps({ proof: spy })))
    expect(seen).toEqual([{ landedAt: 'e'.repeat(40), commits: ['a'.repeat(40)] }])
    expect((await stateOf(issueId)).state).toBe('closed')
  })

  test('the version check asks for the tip where the ship found no merge commit', async () => {
    const seen: unknown[] = []
    const spy: Proof = {
      run: async (input) => {
        seen.push(input.version)
        return ok([])
      },
    }
    project = { ...project, deployMode: 'make' }
    commitAnswer = ok(landed({ mergedSha: null }))
    await watching()
    // the ship's own proof run is not the Watch's
    seen.length = 0
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps({ proof: spy })))
    expect(seen).toEqual([{ landedAt: 'f'.repeat(40), commits: ['a'.repeat(40)] }])
  })

  test('the ci check is asked for the commit that merged the change, not the tip the ship found', async () => {
    const seen: unknown[] = []
    const spy: Proof = {
      run: async (input) => {
        seen.push(input.ci)
        return ok([])
      },
    }
    const issueId = await watching()
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps({ proof: spy })))
    expect(seen).toMatchObject([{ landedAt: 'f'.repeat(40), mergedSha: 'e'.repeat(40) }])
    expect((await stateOf(issueId)).state).toBe('closed')
  })

  test('a docs-only ship skips the version check; a ship that found no landed commit reds it', async () => {
    const seen: unknown[] = []
    const spy: Proof = {
      run: async (input) => {
        seen.push(input.version)
        return ok([])
      },
    }
    project = { ...project, deployMode: 'make' }
    const docs = await working()
    commitAnswer = ok(landed({ paths: ['docs/a.md'] }))
    value(await ship(docs))
    await runEffects()
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps({ proof: spy })))
    expect(seen).toEqual([undefined])

    seen.length = 0
    const unlanded = await working()
    commitAnswer = ok(landed({ landedAt: null, mergedSha: null }))
    value(await ship(unlanded))
    await runEffects()
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps({ proof: spy })))
    expect(seen).toEqual([
      { problem: 'the ship recorded no landed commit on origin to check the deployed version against' },
    ])
  })

  test('a docs-only ship under deploy mode make passes over a monitor that is DOWN; an inert fix after a deploying ship does not', async () => {
    const down = { name: 'make verify', ok: false, detail: 'exit 2: UNHEALTHY: active monitor(s) DOWN:\n  172 Agent' }
    proofAnswer = () => ok([down])
    project = { ...project, deployMode: 'make' }
    commitAnswer = ok(landed({ paths: ['.claude/skills/upgrade-stack/SKILL.md'] }))
    const docs = await watching()
    const checkOut = async () => {
      clock.advance(30 * 60_000)
      for (let run = 0; run < 4; run++) {
        value(await checkWatches(watchDeps()))
        clock.advance(10 * 60_000)
      }
    }
    await checkOut()
    expect(await stateOf(docs)).toMatchObject({ state: 'closed', outcome: 'done' })
    const stored = await db.sql`SELECT outcome, checks FROM factory.quality_checks ORDER BY n`
    expect(stored.map((row: { outcome: string }) => row.outcome)).toEqual(['red', 'red', 'red', 'green'])
    expect(stored.at(-1)).toMatchObject({ checks: [{ ...down, inherited: true }] })

    commitAnswer = ok(landed())
    await db.sql`DELETE FROM factory.quality_checks`
    const code = await watching()
    await checkOut()
    expect((await stateOf(code)).state).toBe('working')
    commitAnswer = ok(landed({ paths: ['docs/a.md'] }))
    value(await ship(code, 'call-2'))
    await runEffects()
    await checkOut()
    expect((await stateOf(code)).state).toBe('working')
  })

  test('a push that deploys by itself keeps a docs-only ship’s red: the document may be live', async () => {
    proofAnswer = () => ok([{ name: 'probe', ok: false, detail: 'HTTP 503, expected 200' }])
    project = { ...project, deployMode: 'auto' }
    commitAnswer = ok(landed({ paths: ['docs/a.md'] }))
    const issueId = await watching()
    for (let run = 0; run < 4; run++) {
      clock.advance(30 * 60_000)
      value(await checkWatches(watchDeps()))
    }
    expect((await stateOf(issueId)).state).toBe('working')
  })

  test('a docs-only ship’s flap clears before it is marked, so the next ship has a green baseline', async () => {
    project = { ...project, deployMode: 'make' }
    commitAnswer = ok(landed({ paths: ['docs/a.md'] }))
    const docs = await watching()
    proofAnswer = () => ok([{ name: 'make verify', ok: false, detail: 'exit 2: monitor DOWN' }])
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps()))
    expect((await stateOf(docs)).state).toBe('watching')
    proofAnswer = () => ok([{ name: 'make verify', ok: true, detail: 'exit 0' }])
    clock.advance(60_000)
    value(await checkWatches(watchDeps()))
    expect(await stateOf(docs)).toMatchObject({ state: 'closed', outcome: 'done' })
    const [last] = await db.sql`SELECT checks FROM factory.quality_checks ORDER BY n DESC LIMIT 1`
    expect(last).toMatchObject({ checks: [{ ok: true }] })
  })

  test('a stopping server records nothing: the next one checks again', async () => {
    const issueId = await watching()
    clock.advance(30 * 60_000)
    const stopping = new AbortController()
    duringProof = async () => stopping.abort()
    proofAnswer = () => err(portError('gone', 'the server is stopping'))
    value(await checkWatches(watchDeps({ signal: stopping.signal })))
    expect((await watchRow())?.answer).toBeNull()
    expect((await stateOf(issueId)).state).toBe('watching')
    duringProof = async () => {}
    proofAnswer = () => ok([{ name: 'make verify', ok: true, detail: 'exit 0' }])
    expect(value(await checkWatches(watchDeps())).passed).toBe(1)
  })
})

describe('reopen', () => {
  const closedIssue = async (): Promise<IssueId> => {
    const issueId = await working()
    value(await ship(issueId))
    await runEffects()
    clock.advance(30 * 60_000)
    value(await checkWatches(watchDeps()))
    return issueId
  }

  test('the owner reopens a closed Issue within 30 days: queued, and the same call is a replay', async () => {
    const issueId = await closedIssue()
    clock.advance(29 * 24 * 60 * 60_000)
    const first = value(await reopenIssue({ uow, clock, ids }, { issueId, call: 'r1', reason: 'it broke again' }))
    expect(first).toMatchObject({ result: 'applied', issue: { state: 'queued', outcome: null } })
    expect(
      value(await reopenIssue({ uow, clock, ids }, { issueId, call: 'r1', reason: 'it broke again' })).result,
    ).toBe('replayed')
  })

  test('past 30 days a reopen is refused: file a new Issue', async () => {
    const issueId = await closedIssue()
    clock.advance(31 * 24 * 60 * 60_000)
    const got = value(await reopenIssue({ uow, clock, ids }, { issueId, call: 'r1', reason: 'late' }))
    expect(got).toMatchObject({ result: 'refused', issue: { state: 'closed' } })
    expect(got.event.detail).toBe('closed more than 30 days ago: file a new Issue with `factory issue new`')
  })

  test('an Issue that is not closed cannot be reopened', async () => {
    const issueId = await working()
    const got = value(await reopenIssue({ uow, clock, ids }, { issueId, call: 'r1', reason: 'x' }))
    expect(got).toMatchObject({
      result: 'refused',
      event: { detail: expect.stringContaining('it is not closed: nothing to reopen') },
    })
  })
})

describe('who can see the change a ship carries', () => {
  const shipSeen = (issueId: IssueId, seenBy?: string, call = 'call-1') =>
    shipIssue(deps(), {
      issueId,
      attempt: 1,
      call,
      commits: [SHA],
      acceptance: { statements: [] },
      ...(seenBy === undefined ? {} : { seenBy }),
    })
  const stored = async (issueId: IssueId) => (await shippedPayloads(issueId))[0]?.payload

  test('each word is stored as the lead said it', async () => {
    for (const word of SEEN_BY) {
      const issueId = await working()
      expect(value(await shipSeen(issueId, word, `call-${issueId}`)).seenByLeftOut).toBeUndefined()
      expect(await stored(issueId)).toEqual({ attempt: 1, seenBy: word })
    }
  })

  test('a missing word stays empty, and an unknown one is left out with a notice', async () => {
    const missing = await working()
    value(await shipSeen(missing))
    expect(await stored(missing)).toEqual({ attempt: 1 })
    const unknown = await working()
    const answer = value(await shipSeen(unknown, 'everyone'))
    expect(answer).toMatchObject({ result: 'applied', seenByLeftOut: expect.stringContaining('"everyone" is none of') })
    expect(await stored(unknown)).toEqual({ attempt: 1 })
  })

  test.each([
    ['a library bump', 'basalt', 'k'],
    ['a dependency update', 'hygiene', 'deps'],
  ])('%s is nobody by the code, and the lead’s word wins', async (_name, loop, findingKey) => {
    const found = async () => {
      const issueId = await working()
      await db.sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, filed_at)
        VALUES (${issueId}, ${loop}, 'example', 'c', ${findingKey}, ${clock.now()})`
      return issueId
    }
    const silent = await found()
    value(await shipSeen(silent))
    expect(await stored(silent)).toEqual({ attempt: 1, seenBy: 'nobody', seenByFrom: 'code' })
    const said = await found()
    value(await shipSeen(said, 'others'))
    expect(await stored(said)).toEqual({ attempt: 1, seenBy: 'others' })
  })

  test('a bump a library’s own release filed is nobody by the code', async () => {
    const issueId = await working({ title: 'bump basalt-ui to 3.4.0', source: 'agent:basalt-ui' })
    value(await shipSeen(issueId))
    expect(await stored(issueId)).toEqual({ attempt: 1, seenBy: 'nobody', seenByFrom: 'code' })
  })

  test('a ship that deploys nothing is nobody by the code, unless it has an address to look at', async () => {
    const before = commitAnswer
    commitAnswer = ok(landed({ paths: ['docs/a.md'] }))
    const inert = await working()
    value(await shipSeen(inert))
    expect(await stored(inert)).toEqual({ attempt: 1, seenBy: 'nobody', seenByFrom: 'code' })
    const looked = await working()
    const look = 'https://example.com/page'
    value(
      await shipIssue(deps(), {
        issueId: looked,
        attempt: 1,
        call: 'c',
        commits: [SHA],
        acceptance: { statements: [] },
        look,
      }),
    )
    expect(await stored(looked)).toEqual({ attempt: 1, look })
    commitAnswer = before
  })

  test('a repeat with another word keeps the first', async () => {
    const issueId = await working()
    value(await shipSeen(issueId, 'agents'))
    expect(value(await shipSeen(issueId, 'agents')).shownKept).toBeUndefined()
    expect(value(await shipSeen(issueId, 'him'))).toMatchObject({ result: 'replayed', shownKept: true })
    expect(await stored(issueId)).toEqual({ attempt: 1, seenBy: 'agents' })
  })
})

describe('the picture a ship carries', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 0, 255])
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

  const shipShown = (issueId: IssueId, call: string, shown: Partial<Parameters<typeof shipIssue>[1]>) =>
    shipIssue(deps(), { issueId, attempt: 1, call, commits: [SHA], acceptance: { statements: [] }, ...shown })

  const get = async (
    issueId: IssueId,
    token: string,
    open: { name: string; repo: string }[],
    extra: Record<string, string> = {},
    picture: (id: IssueId) => ReturnType<typeof shipPicture> = (id) =>
      shipPicture({ uow, pictures: filePictures(picturesDir) }, id),
  ) => {
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789', read: 'read-token-01234567890' },
      health: { read: () => Promise.reject(new Error('unused')) },
      quality: {
        ship: () => Promise.reject(new Error('unused')),
        reopen: () => Promise.reject(new Error('unused')),
        show: () => Promise.reject(new Error('unused')),
        picture,
      },
      openProjects: async () => open,
      log: () => {},
    })
    return app.handle(
      new Request(`http://localhost/v1/issues/${issueId}/picture`, {
        headers: { authorization: `Bearer ${token}`, ...extra },
      }),
    )
  }

  /** An Issue of this server's own repo: only its pages may be named by their path. */
  const workingHere = () => working({ repo: '/repo/software-factory' })

  test('a view lands with a picture or a stated reason, and a repeat of the accepted ship is not asked again', async () => {
    project = { ...project, views: ['src/*.ts'] }
    const issueId = await working()
    const refused = value(await shipShown(issueId, 'call-1', {}))
    expect(refused.result).toBe('refused')
    expect(refused.detail).toContain('src/a.ts changes what a user sees: add --picture <file> or --no-picture')
    expect(await shippedPayloads(issueId)).toHaveLength(0)
    expect(value(await shipShown(issueId, 'call-2', { noPicture: 'only a log line' })).result).toBe('applied')
    const [stored] = await shippedPayloads(issueId)
    expect(stored.payload).toEqual({ attempt: 1, noPicture: 'only a log line' })
    expect(value(await shipShown(issueId, 'call-2', {})).result).toBe('replayed')
  })

  test('a picture the store leaves out still counts for a view', async () => {
    project = { ...project, views: ['src/*.ts'] }
    const answer = value(await shipShown(await working(), 'call-1', { picture: b64(new Uint8Array([1, 2, 3])) }))
    expect(answer.result).toBe('applied')
    expect(answer.pictureLeftOut).toBeDefined()
  })

  test("a page's path is stored as the Console's address, and the same call again is a plain replay", async () => {
    const issueId = await workingHere()
    value(await shipShown(issueId, 'call-1', { look: '/mail' }))
    const again = value(await shipShown(issueId, 'call-1', { look: '/mail' }))
    expect(again.result).toBe('replayed')
    expect(again.shownKept).toBeUndefined()
    const [stored] = await shippedPayloads(issueId)
    expect(stored.payload).toEqual({ attempt: 1, look: 'https://console.example.com/mail' })
  })

  test("a page's path from another repo's Issue is refused and stores nothing", async () => {
    const issueId = await working()
    const answer = value(await shipShown(issueId, 'call-1', { look: '/mail' }))
    expect(answer.result).toBe('refused')
    expect(answer.detail).toContain('give the whole address')
    expect(await shippedPayloads(issueId)).toHaveLength(0)
    const [ships] = await db.sql`SELECT count(*)::int AS n FROM factory.quality_ships WHERE issue_id = ${issueId}`
    expect(ships.n).toBe(0)
  })

  test('a look that is neither a path nor an address answers 422 with the example', async () => {
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      quality: {
        ship: () => Promise.reject(new Error('unused')),
        reopen: () => Promise.reject(new Error('unused')),
        show: () => Promise.reject(new Error('unused')),
        picture: () => Promise.reject(new Error('unused')),
      },
      log: () => {},
    })
    for (const look of ['mail', '//x', '/\\x']) {
      const answer = await app.handle(
        new Request('http://localhost/issues/issue_1/ship', {
          method: 'POST',
          headers: { authorization: 'Bearer owner-token-0123456789', 'content-type': 'application/json' },
          body: JSON.stringify({ attempt: 1, call: 'c', look }),
        }),
      )
      expect(answer.status).toBe(422)
      expect(await answer.text()).toContain('(https://example.com/mail)')
    }
  })

  test('is stored with the address, where it runs and how it was tried, and served byte for byte', async () => {
    const issueId = await working()
    const shown = { look: 'https://example.com/page', live: 'the console', tried: 'live' as const }
    const answer = value(await shipShown(issueId, 'call-1', { ...shown, picture: b64(png) }))
    expect(answer.pictureLeftOut).toBeUndefined()
    const [stored] = await shippedPayloads(issueId)
    expect(stored.payload).toEqual({ attempt: 1, ...shown, picture: expect.stringMatching(/^[0-9a-f]{64}\.png$/) })
    const served = await get(issueId, 'owner-token-0123456789', [])
    expect(served.status).toBe(200)
    expect(served.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png)
  })

  test('is 404 to the read token for the Issue of a work repo, and served to it for an open one', async () => {
    const issueId = await working()
    value(await shipShown(issueId, 'call-1', { picture: b64(png) }))
    expect((await get(issueId, 'read-token-01234567890', [])).status).toBe(404)
    expect((await get(issueId, 'read-token-01234567890', [{ name: 'example', repo: '/repo/example' }])).status).toBe(
      200,
    )
  })

  test('a picture is tagged by its bytes, and the same tag answers 304 with no body', async () => {
    const issueId = await working()
    value(await shipShown(issueId, 'call-1', { picture: b64(png) }))
    const owner = 'owner-token-0123456789'
    const first = await get(issueId, owner, [])
    const etag = first.headers.get('etag') ?? ''
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/)
    expect(first.headers.get('cache-control')).toBe('private, no-cache')
    const same = await get(issueId, owner, [], { 'if-none-match': etag })
    expect(same.status).toBe(304)
    expect(same.headers.get('etag')).toBe(etag)
    expect(same.headers.get('cache-control')).toBe('private, no-cache')
    expect(await same.text()).toBe('')
    for (const sent of [`W/${etag}`, `"other", ${etag}`, '*']) {
      expect((await get(issueId, owner, [], { 'if-none-match': sent })).status).toBe(304)
    }
    expect((await get(issueId, owner, [], { 'if-none-match': '"other"' })).status).toBe(200)
    expect(
      (
        await get(issueId, 'read-token-01234567890', [{ name: 'example', repo: '/repo/example' }], {
          'if-none-match': etag,
        })
      ).status,
    ).toBe(304)
    expect((await get(issueId, 'read-token-01234567890', [], { 'if-none-match': etag })).status).toBe(404)
  })

  test('a picture that changes gets a new tag, and the old tag gets the new bytes', async () => {
    const issueId = await working()
    value(await shipShown(issueId, 'call-1', { picture: b64(png) }))
    const owner = 'owner-token-0123456789'
    const etag = (await get(issueId, owner, [])).headers.get('etag') ?? ''
    // the address answers the newest ship's picture: a ship after this one would name other bytes, shown here as the port's answer
    const next = new Uint8Array([...png, 4])
    const newer = () => Promise.resolve(ok({ repo: 'example', picture: { type: 'png' as const, bytes: next } }))
    const old = await get(issueId, owner, [], { 'if-none-match': etag }, newer)
    expect(old.status).toBe(200)
    expect(old.headers.get('etag')).not.toBe(etag)
    expect(new Uint8Array(await old.arrayBuffer())).toEqual(next)
  })

  test('a text file named .png is left out with why, and the ship goes through', async () => {
    const issueId = await working()
    const text = new TextEncoder().encode('not a picture')
    const answer = value(await shipShown(issueId, 'call-1', { picture: b64(text) }))
    expect(answer.result).toBe('applied')
    expect(answer.pictureLeftOut).toContain('no png, jpeg or webp')
    expect(await shippedPayloads(issueId)).toEqual([{ payload: { attempt: 1 } }])
    expect((await get(issueId, 'owner-token-0123456789', [])).status).toBe(404)
  })

  test('a picture over 2 MB answers 422 and never reaches the use case', async () => {
    const big = new Uint8Array(2 * 1024 * 1024 + 1)
    big.set(png)
    const app = createApp({
      tokens: { owner: 'owner-token-0123456789' },
      health: { read: () => Promise.reject(new Error('unused')) },
      quality: {
        ship: () => Promise.reject(new Error('unused')),
        reopen: () => Promise.reject(new Error('unused')),
        show: () => Promise.reject(new Error('unused')),
        picture: () => Promise.reject(new Error('unused')),
      },
      log: () => {},
    })
    const answer = await app.handle(
      new Request('http://localhost/issues/issue_1/ship', {
        method: 'POST',
        headers: { authorization: 'Bearer owner-token-0123456789', 'content-type': 'application/json' },
        body: JSON.stringify({ attempt: 1, call: 'c', picture: b64(big) }),
      }),
    )
    expect(answer.status).toBe(422)
    expect(await answer.text()).toContain('the limit is 2 MB')
  })

  test('a repeat of the call keeps the first', async () => {
    const issueId = await working()
    value(await shipShown(issueId, 'call-1', { picture: b64(png), tried: 'tested' }))
    const first = await shippedPayloads(issueId)
    const same = value(await shipShown(issueId, 'call-1', { picture: b64(png), tried: 'tested' }))
    expect(same.shownKept).toBeUndefined()
    const other = value(
      await shipShown(issueId, 'call-1', { picture: b64(new Uint8Array([...png, 4])), tried: 'live' }),
    )
    expect(other).toMatchObject({ result: 'replayed', shownKept: true })
    expect(await shippedPayloads(issueId)).toEqual(first)
  })

  test('the clean-up keeps a picture just written and one a recent ship names, and deletes an old unnamed one', async () => {
    await rm(picturesDir, { recursive: true, force: true })
    value(await shipShown(await working(), 'call-1', { picture: b64(png) }))
    const [named] = await readdir(picturesDir)
    const store = filePictures(picturesDir)
    value(await store.put({ name: 'fresh.png', bytes: png }))
    value(await store.put({ name: 'old.png', bytes: png }))
    // the events carry the fixed clock's time, so the files' times and both sweeps count from it
    const after = (days: number) => new Date(clock.now().getTime() + days * 86_400_000)
    for (const name of [named as string, 'old.png']) await utimes(join(picturesDir, name), clock.now(), clock.now())
    await utimes(join(picturesDir, 'fresh.png'), after(10), after(10))
    expect(value(await sweepShipPictures({ uow, pictures: store }, after(10)))).toBe(1)
    expect((await readdir(picturesDir)).toSorted()).toEqual([named as string, 'fresh.png'].toSorted())
    expect(value(await sweepShipPictures({ uow, pictures: store }, after(100)))).toBe(2)
  })
})
