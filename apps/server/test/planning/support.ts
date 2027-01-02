import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { postgresLeadStore } from '../../src/adapters/leads/store.ts'
import { postgresCapacityStore } from '../../src/adapters/postgres/capacity-store.ts'
import { postgresChangeStore } from '../../src/adapters/postgres/change-store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import type { QuietDeps } from '../../src/app/capacity-quiet.ts'
import type { CapacityDeps } from '../../src/app/capacity-admit.ts'
import { forgetStepReads } from '../../src/app/capacity-slots.ts'
import { fileIssue, recordIssueEvent } from '../../src/app/issues.ts'
import type { SyncDeps } from '../../src/app/planning-sync.ts'
import type { AccountReading } from '../../src/domains/capacity/accounts.ts'
import type { MemoryReading } from '../../src/domains/capacity/host.ts'
import type { AccountDesk, AccountSource, HostReader } from '../../src/domains/capacity/ports.ts'
import type { ProjectSource, RepoRef } from '../../src/domains/planning/ports.ts'
import type { RepoRead } from '../../src/domains/planning/sync.ts'
import type { AnyIssueEvent, EventKind, IssueEvent } from '../../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { readIssues } from '../../src/read/planning.ts'
import type { Actor } from '../../src/kernel/events.ts'

/** The role table the planning tests file seats against. */
const ROLE_ROWS = {
  lead: { tier: 'sonnet' as const, effort: 'high' as const },
  deep: { tier: 'opus' as const, effort: 'max' as const },
}
const ROLES = {
  role: async (name: string) => {
    const row = ROLE_ROWS[name as keyof typeof ROLE_ROWS]
    return row ? ok({ ...row }) : err(portError('refused', `no role "${name}"`))
  },
}

export const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

/** Repos the fake source knows, and what their default branches say; a test edits `files` and the next read sees it. */
class FakeSource implements ProjectSource {
  repos = new Map<string, { ref: RepoRef; read: RepoRead | 'fail' }>()
  reads: string[] = []

  /** no repo of these tests has a store: a work repo's plan is proven on the real source (thread-rights.test.ts) */
  async stored() {
    return ok(null)
  }

  add(directory: string, read: Partial<RepoRead> = {}): RepoRef {
    const ref = { directory, path: `/src/${directory}` }
    this.repos.set(ref.path, {
      ref,
      read: { branch: 'origin/main', project: { state: 'absent' }, plan: { state: 'absent' }, ...read },
    })
    return ref
  }

  set(directory: string, read: Partial<RepoRead>): void {
    const entry = this.repos.get(`/src/${directory}`)
    if (!entry || entry.read === 'fail') throw new Error(`no repo ${directory}`)
    entry.read = { ...entry.read, ...read }
  }

  async discover() {
    return ok(
      [...this.repos.values()]
        .filter(
          (e) =>
            e.read !== 'fail' &&
            (e.read.project.state !== 'absent' || (e.read.hostFile?.state ?? 'absent') !== 'absent'),
        )
        .map((e) => e.ref),
    )
  }

  async resolve(repo: string) {
    const hit = [...this.repos.values()].find((e) => e.ref.path === repo || e.ref.directory === repo)
    return ok(hit?.ref ?? null)
  }

  /** a repo the test removed (`repos.delete`) is gone from disk; one that merely fails to read is still there */
  async present(path: string) {
    return this.repos.has(path)
  }

  async read(repo: RepoRef) {
    this.reads.push(repo.path)
    const entry = this.repos.get(repo.path)
    if (!entry || entry.read === 'fail') return err(portError('gone', `${repo.path}: cannot be read`))
    return ok(entry.read)
  }
}

class FakeHost implements HostReader {
  loadValue: Result<number> = ok(1)
  memoryValue: Result<MemoryReading> = ok({ swapoutMbPer300s: 0, swapUsedPct: 10 })
  /** readings handed out one by one before `loadValue`, for a test where the load moves between two looks */
  loadQueue: Result<number>[] = []
  async load() {
    return this.loadQueue.shift() ?? this.loadValue
  }
  ramMibValue: Result<number> = ok(32_768)
  async memory() {
    return this.memoryValue
  }
  async ramMib() {
    return this.ramMibValue
  }
  /** a host up for a day, unless a test says it just booted */
  uptimeValue: Result<number> = ok(24 * 3_600_000)
  async uptimeMs() {
    return this.uptimeValue
  }
}

const unusedDesk: AccountDesk = {
  status: () => err(portError('gone', 'no desk in this world')),
  lines: () => err(portError('gone', 'no desk in this world')),
  setMode: () => err(portError('gone', 'no desk in this world')),
  setShortOrder: () => err(portError('gone', 'no desk in this world')),
  clearMode: () => err(portError('gone', 'no desk in this world')),
  exhaust: () => err(portError('gone', 'no desk in this world')),
}

class FakeAccounts implements AccountSource {
  rows: Omit<AccountReading, 'readAt' | 'sampledAt'>[] = []
  fail = false
  reads = 0
  async read(at: Date) {
    this.reads++
    if (this.fail) return err(portError('gone', 'the picker is not installed'))
    // the package's order of the bulk lane: the rows' order, unless a row names its own place
    let place = 0
    return ok(
      this.rows.map((row) => {
        if (row.open) place++
        return {
          ...row,
          position: row.open ? (row.position ?? place) : null,
          readAt: at,
          sampledAt: new Date(at.getTime() - 30_000),
        }
      }),
    )
  }
}

export const account = (
  name: string,
  extra: Partial<AccountReading> = {},
): Omit<AccountReading, 'readAt' | 'sampledAt'> => ({
  account: name,
  enabled: true,
  authOk: true,
  fiveHourUsed: 10,
  weeklyUsed: 20,
  fiveHourResetsAt: new Date('2026-11-07T15:00:00Z'),
  weeklyResetsAt: new Date('2026-11-10T00:00:00Z'),
  exhaustedUntil: null,
  open: true,
  position: null,
  reason: 'home',
  closedWhy: null,
  opensAt: null,
  wallResetAt: null,
  ...extra,
})

/** An account the package closes: its 5-hour window is full until 15:00 on the test day. */
export const closedAccount = (
  name: string,
  extra: Partial<AccountReading> = {},
): Omit<AccountReading, 'readAt' | 'sampledAt'> =>
  account(name, {
    fiveHourUsed: 100,
    open: false,
    position: null,
    reason: null,
    closedWhy: 'its 5 h window is at 100 % (limit 90)',
    opensAt: new Date('2026-11-07T15:00:00Z'),
    ...extra,
  })

export interface World {
  db: TestCluster
  clock: FixedClock
  source: FakeSource
  host: FakeHost
  accounts: FakeAccounts
  deps: CapacityDeps & SyncDeps
  /** the same unit of work with the lead store */
  leadsUow: QuietDeps['uow']
  reset(): Promise<void>
  /**
   * The lead aim gates every admission (it is always on): a roomy count and a pressure level read one second before the
   * clock, so the rules a test is about decide. A reset does it; call it again after the clock moved five minutes on. The
   * aim's own tests replace both rows.
   */
  calm(): Promise<void>
  stop(): Promise<void>
  file(input: {
    repo: string
    title?: string
    kind?: IssueEvent<'filed'>['payload']['kind']
    lane?: string
    notBefore?: string
  }): Promise<IssueId>
  send(issue: IssueId, name: string, kind: EventKind, payload: object, actor?: Actor): Promise<string>
  /** file, settle and return the Issue */
  queued(input: {
    repo: string
    title?: string
    kind?: IssueEvent<'filed'>['payload']['kind']
    lane?: string
    notBefore?: string
  }): Promise<IssueId>
}

export async function startWorld(): Promise<World> {
  const db = await startMigratedCluster()
  const clock = fixedClock('2026-11-07T12:00:00Z')
  const source = new FakeSource()
  const host = new FakeHost()
  const accounts = new FakeAccounts()
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    planning: postgresPlanningStore(tx),
    capacity: postgresCapacityStore(tx),
    reads: readIssues(tx),
    leads: postgresLeadStore(tx),
    changes: postgresChangeStore(tx),
  }))
  const world: World = {
    leadsUow: uow,
    db,
    clock,
    source,
    host,
    accounts,
    deps: {
      uow,
      clock,
      ids: sequentialIds(),
      source,
      roles: ROLES,
      host,
      accounts,
      desk: unusedDesk,
      limits: { loadCeiling: 60, memoryCeilings: { swapoutMbPer300s: 2048, swapUsedPct: 75 } },
    },
    async reset() {
      await resetMigrated(db.sql)
      forgetStepReads(uow)
      source.repos.clear()
      source.reads = []
      host.loadValue = ok(1)
      host.memoryValue = ok({ swapoutMbPer300s: 0, swapUsedPct: 10 })
      host.ramMibValue = ok(32_768)
      accounts.rows = [account('me')]
      accounts.fail = false
      accounts.reads = 0
      clock.set(new Date('2026-11-07T12:00:00Z'))
      world.deps.ids = sequentialIds()
      await world.calm()
    },
    stop: () => db.stop(),
    async calm() {
      await db.sql`
        INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target)
        VALUES (1, 64, NULL, ${clock.now()}, 64) ON CONFLICT (id) DO NOTHING`
      await db.sql`
        INSERT INTO factory.host_samples (at, pressure_level)
        VALUES (${new Date(clock.now().getTime() - 1000)}, 1) ON CONFLICT (at) DO NOTHING`
    },
    async file(input) {
      const n = world.deps.ids.next('signal')
      const result = value(
        await fileIssue(world.deps, {
          key: key('filed', n),
          event: {
            kind: 'filed',
            payload: {
              repo: input.repo,
              title: input.title ?? 'a change',
              kind: input.kind ?? 'feature',
              origin: 'you',
              ...(input.lane ? { lane: input.lane } : {}),
              ...(input.notBefore ? { notBefore: input.notBefore } : {}),
            },
            actor: 'factory',
          },
        }),
      )
      return result.issue.id
    },
    async send(issue, name, kind, payload, actor = 'factory') {
      const recorded = value(
        await recordIssueEvent(world.deps, {
          issueId: issue,
          key: key('test', issue, name),
          event: { kind, payload, actor } as AnyIssueEvent,
        }),
      )
      return recorded.result === 'applied' ? recorded.issue.state : `${recorded.result}: ${recorded.event.detail}`
    },
    async queued(input) {
      const issue = await world.file(input)
      await world.send(issue, 'settled', 'settled', {})
      return issue
    },
  }
  return world
}
