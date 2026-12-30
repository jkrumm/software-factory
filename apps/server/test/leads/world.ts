import type { ResolvedSeat } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { postgresQualityStore } from '../../src/adapters/quality/store.ts'
import { postgresLeadStore } from '../../src/adapters/leads/store.ts'
import { postgresCapacityStore } from '../../src/adapters/postgres/capacity-store.ts'
import { postgresIntakeStore } from '../../src/adapters/intake/store.ts'
import { postgresPlanningStore } from '../../src/adapters/postgres/planning-store.ts'
import { readIssues } from '../../src/read/planning.ts'
import { fileIn, recordIn } from '../../src/app/issues.ts'
import { LeadGuard } from '../../src/app/lead-guard.ts'
import { LeadRevivals } from '../../src/app/lead-revivals.ts'
import type { LeadDeps, LeadsUow } from '../../src/app/leads.ts'
import type {
  Claims,
  Repos,
  Roles,
  Seats,
  StartTerminal,
  TerminalInfo,
  Terminals,
  Transcripts,
  BranchCleaning,
  BranchClosure,
  LeadBranches,
  Windows,
  WorktreeRemoval,
  WorktreeRemovalInput,
  Worktrees,
  SavedWork,
  CheckTiers,
  MergePolicy,
} from '../../src/domains/leads/ports.ts'
import type { AnyIssueEvent } from '../../src/domains/work/events.ts'
import type { Clock } from '../../src/kernel/clock.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { sequentialIds } from '../../src/kernel/ids.ts'
import { key } from '../../src/kernel/keys.ts'
import { err, ok, portError, type PortError, type Result } from '../../src/kernel/result.ts'

export const BASE = Date.parse('2026-11-07T10:00:00Z')

/** A clock the test moves. */
class MovingClock implements Clock {
  constructor(private at = BASE) {}
  now(): Date {
    return new Date(this.at)
  }
  advance(ms: number): void {
    this.at += ms
  }
  /** the clock stands at `seconds` after where it started */
  at_(seconds: number): void {
    this.at = BASE + seconds * 1000
  }
}

const info = (address: string, live = true): TerminalInfo => ({
  address,
  live,
  agent: true,
  reported: true,
  status: 'idle',
  turn: 0,
  exitCode: null,
  tab: 'tb-1',
  tabName: null,
  space: 'sp-1',
})

/**
 * Fake herdr-core: terminals by key, with the answers a test scripts. Unscripted, it answers as the real one does:
 * `test/support/terminal-contract.ts` holds both to it.
 */
export class FakeTerminals implements Terminals {
  terminals = new Map<string, TerminalInfo[]>()
  /** what a terminal's screen shows, by address; empty when nothing is set */
  screens = new Map<string, string>()
  /** the terminals whose turn a stop key does not end */
  ignoresStop = new Set<string>()
  /** the terminal at the address, of any key */
  at(address: string): TerminalInfo | undefined {
    return [...this.terminals.values()].flat().find((t) => t.address === address)
  }
  /** why nothing may be typed into the address, as the real one says it; undefined: an agent hears it */
  private deaf(address: string): PortError | undefined {
    const found = this.at(address)
    if (!found) return portError('refused', `no terminal ${address}`)
    if (!found.live) return portError('gone', `${address} has finished; nothing was typed`)
    if (!found.agent) return portError('refused', `${address} runs a shell, not the agent; nothing was typed`)
    return undefined
  }
  started: StartTerminal[] = []
  typed: { terminal: string; text: string; force: boolean; idle?: boolean }[] = []
  closed: string[] = []
  named: { tab: string; name: string }[] = []
  startError: PortError | null = null
  typeAnswers: Result<'typed' | 'busy'>[] = []
  resumed: { terminal: string; text: string }[] = []
  resumeAnswers: Result<'continued' | 'draft' | 'busy'>[] = []
  next = 1

  async find(k: string) {
    return ok(this.terminals.get(k) ?? [])
  }
  async findMany(keys: readonly string[]) {
    return ok(new Map(keys.map((k) => [k, this.terminals.get(k) ?? []] as const)))
  }
  async start(input: StartTerminal) {
    if (this.startError) return err(this.startError)
    const found = this.terminals.get(input.key)
    const existing = found?.find((t) => t.live && t.agent)
    if (existing) return ok(existing)
    // The work a finished terminal did is not done a second time; a member's session has no prompt to repeat.
    const worked = found?.find((t) => !t.live && t.reported)
    if (worked && !input.member) return ok(worked)
    this.started.push(input)
    const made = { ...info(`t${this.next++}`), tabName: input.tabName }
    this.terminals.set(input.key, [made])
    return ok(made)
  }
  async type(input: { terminal: string; text: string; force: boolean; idle?: boolean }) {
    this.typed.push(input)
    const scripted = this.typeAnswers.shift()
    if (scripted) return scripted
    const deaf = this.deaf(input.terminal)
    if (deaf) return err(deaf)
    const status = this.at(input.terminal)?.status
    if (status === 'blocked' || (status === 'working' && !input.force)) return ok('busy' as const)
    return ok('typed' as const)
  }
  async hears(terminal: string) {
    const deaf = this.deaf(terminal)
    return deaf ? err(deaf) : ok(undefined)
  }
  async screen(terminal: string) {
    if (!this.at(terminal)) return err(portError('refused', `no terminal ${terminal}`))
    return ok(this.screens.get(terminal) ?? '')
  }
  async interrupt(terminal: string) {
    const found = this.at(terminal)
    if (!found?.live) return err(portError('refused', `${terminal} has finished`))
    if (this.ignoresStop.has(terminal)) return ok('still_working' as const)
    found.status = 'idle'
    return ok('stopped' as const)
  }
  puts: { terminal: string; name: string; text: string }[] = []
  async put(input: { terminal: string; name: string; text: string }) {
    if (!this.at(input.terminal)?.live) return err(portError('refused', `no live terminal ${input.terminal}`))
    this.puts.push(input)
    return ok(`/tmp/hc-put/${input.name}`)
  }
  async resume(input: { terminal: string; text: string }) {
    this.resumed.push(input)
    return this.resumeAnswers.shift() ?? ok('continued' as const)
  }
  drafts = new Set<string>()
  /** the keys whose program reads its input box (OpenCode): Claude Code's is read for the owner's draft only */
  readsBox = new Set<string>()
  async holdsDraft(k: string, options: { owner?: boolean; ours?: RegExp } = {}) {
    const [terminal] = this.terminals.get(k) ?? []
    const text = (this.screens.get(terminal?.address ?? '') ?? '').replace(/^❯ /, '')
    return ok((options.owner === true || this.readsBox.has(k)) && this.drafts.has(k) && !options.ours?.test(text))
  }
  async answerStart(_key: string) {
    return ok(false)
  }
  planErrored: string[] = []
  async planErrors() {
    return ok(this.planErrored)
  }
  planResumed: { name: string; text: string }[] = []
  async resumePlan(input: { name: string; text: string }): Promise<Result<'continued' | 'busy'>> {
    this.planResumed.push(input)
    return ok('continued' as const)
  }
  dormant: string[] = []
  revived: (StartTerminal & { session: string })[] = []
  reviveError: PortError | null = null
  /** an end that fails leaves the terminal live: the session is still running */
  quiesceError: PortError | null = null
  async quiesce(k: string) {
    if (this.quiesceError) return err(this.quiesceError)
    this.dormant.push(k)
    this.lose(k)
    return ok(undefined)
  }
  async revive(input: StartTerminal & { session: string }) {
    if (this.reviveError) return err(this.reviveError)
    const running = this.terminals.get(input.key)?.find((t) => t.live && t.agent)
    if (running) return ok({ ...running, wasRunning: true })
    this.revived.push(input)
    const made = { ...info(`t${this.next++}`), tabName: input.tabName }
    this.terminals.set(input.key, [made])
    return ok({ ...made, wasRunning: false })
  }
  async close(k: string) {
    this.closed.push(k)
    this.terminals.delete(k)
    return ok(undefined)
  }
  async nameTab(input: { tab: string; name: string }) {
    this.named.push(input)
  }
  lose(k: string) {
    this.terminals.set(
      k,
      (this.terminals.get(k) ?? []).map((t) => ({ ...t, live: false })),
    )
  }
  reset() {
    this.terminals.clear()
    this.started = []
    this.typed = []
    this.closed = []
    this.named = []
    this.startError = null
    this.typeAnswers = []
    this.resumed = []
    this.resumeAnswers = []
    this.dormant = []
    this.revived = []
    this.reviveError = null
    this.quiesceError = null
    this.screens.clear()
    this.ignoresStop.clear()
    this.drafts.clear()
    this.readsBox.clear()
  }
}

class FakeWorktrees implements Worktrees {
  created: { repo: string; branch: string }[] = []
  removed: WorktreeRemovalInput[] = []
  createError: PortError | null = null
  removal: WorktreeRemoval = { removed: true }
  saved: SavedWork | null = null
  async savedWork() {
    return ok(this.saved)
  }
  async applySave() {
    return ok(undefined)
  }
  async create(input: { repo: string; branch: string }) {
    if (this.createError) return err(this.createError)
    this.created.push(input)
    return ok({ path: `/w/${input.branch.replace('/', '-')}`, base: 'origin/master', sha: 'a'.repeat(40) })
  }
  restored: { repo: string; branch: string; path: string }[] = []
  /** the worktrees `restore` finds gone, by path */
  gone = new Set<string>()
  restoreError: PortError | null = null
  async restore(input: { repo: string; branch: string; path: string }) {
    if (this.restoreError) return err(this.restoreError)
    const restored = this.gone.delete(input.path)
    if (restored) this.restored.push(input)
    return ok({ restored })
  }
  async remove(input: WorktreeRemovalInput) {
    this.removed.push(input)
    return ok(this.removal)
  }
  refreshed: string[] = []
  async refresh(repo: string) {
    this.refreshed.push(repo)
    return ok('b'.repeat(40))
  }
  head = 'a'.repeat(40)
  async tips() {
    return ok<string | null>(this.head)
  }
  reset() {
    this.created = []
    this.removed = []
    this.restored = []
    this.gone = new Set()
    this.restoreError = null
    this.createError = null
    this.removal = { removed: true }
  }
}

class FakeBranches implements LeadBranches {
  cleaned: { repo: string; issue: number; closed: BranchClosure; shipped: readonly string[] }[] = []
  answer: Result<BranchCleaning> = ok({ deleted: [], kept: [] })
  async clean(input: { repo: string; issue: number; closed: BranchClosure; shipped: readonly string[] }) {
    this.cleaned.push(input)
    return this.answer
  }
  reset() {
    this.cleaned = []
    this.answer = ok({ deleted: [], kept: [] })
  }
}

export interface World {
  db: TestCluster
  deps: LeadDeps
  clock: MovingClock
  terminals: FakeTerminals
  worktrees: FakeWorktrees
  branches: FakeBranches
  claims: {
    released: { issue: IssueId; attempt: number }[]
    resumed: { issue: IssueId; attempt: number }[]
    error: PortError | null
    resumeError: PortError | null
    /** what a resume that does not fail answers */
    resumeAnswer: 'claimed' | 'closed'
  } & Claims
  transcripts: {
    archived: unknown[]
    error: PortError | null
    tidied: number
    tidyError: PortError | null
  } & Transcripts
  repoError: PortError | null
  /** the check tiers the fake project has; null: none */
  checkTiers: CheckTiers | null
  /** the project's `env` the stored project answers with */
  projectEnv: Record<string, string>
  /** whether the fake project is a work project (`Checks.work`) */
  workProject: boolean
  /** whether the fake repo has a merge-guard target; null: unreadable */
  mergeGuard: boolean | null
  /** the design skill the fake repo's basalt-ui hook names; null: none installed */
  basaltSkill: 'basalt-design' | 'basalt-site' | null
  /** who merges and the rules paths the stored project answers with; null: it states neither */
  mergePolicy: MergePolicy | null
  /** the `stub` role row is gone from the table (refused) */
  stubGone: boolean
  seatError: PortError | null
  /** the account the fake capacity gives every attempt */
  seatAccount: string
  windowReset: Date | null
  /** the accounts a limit stop marked limit-hit, and until when the fake says */
  hits: string[]
  hitUntil: Date | null
  /** the account's own limit is reached, not only the factory's ceiling */
  windowSpent: boolean
  /** the account `seats.moveSpent` moves a lead to, once; null: its account is not spent */
  spentMovesTo: string | null
  /** files, settles and admits an Issue in the repo `example`; returns its id */
  admitted(
    notes?: string[],
    seat?: ResolvedSeat,
    kind?: 'bug' | 'docs',
    /** triage's size, kept on the Issue by its `settled` event */
    size?: 'small' | 'medium' | 'large',
    repo?: string,
  ): Promise<IssueId>
  event(issue: IssueId, name: string, event: AnyIssueEvent): Promise<unknown>
  /** empties every table and every fake */
  reset(): Promise<void>
}

/** A private Postgres, the migrations, and a `LeadDeps` made of fakes: the use cases run for real against real tables. */
export async function startWorld(): Promise<World> {
  const db = await startMigratedCluster()
  const clock = new MovingClock()
  const terminals = new FakeTerminals()
  const worktrees = new FakeWorktrees()
  const branches = new FakeBranches()
  const world: World = {
    db,
    clock,
    terminals,
    worktrees,
    branches,
    claims: {
      released: [],
      resumed: [],
      error: null,
      resumeError: null,
      resumeAnswer: 'claimed',
      async release(input) {
        if (this.error) return err(this.error)
        this.released.push(input)
        return ok(undefined)
      },
      async resume(input) {
        if (this.resumeError) return err(this.resumeError)
        this.resumed.push(input)
        return ok(this.resumeAnswer)
      },
    },
    transcripts: {
      archived: [],
      error: null,
      async archive(input) {
        if (this.error) return err(this.error)
        this.archived.push(input)
        return ok({ archived: input.sessions.length })
      },
      async resolve(input) {
        return input.path
      },
      tidied: 0,
      tidyError: null,
      async tidy() {
        this.tidied++
        return this.tidyError ? err(this.tidyError) : ok(null)
      },
    },
    repoError: null,
    checkTiers: null,
    projectEnv: {},
    workProject: false,
    mergeGuard: null,
    basaltSkill: null,
    mergePolicy: null,
    stubGone: false,
    seatError: null,
    seatAccount: 'default',
    windowReset: null,
    hits: [],
    hitUntil: null,
    windowSpent: true,
    spentMovesTo: null,
    deps: undefined as unknown as LeadDeps,
    admitted: async () => {
      throw new Error('not ready')
    },
    event: async () => {
      throw new Error('not ready')
    },
    reset: async () => {},
  }
  const uow: LeadsUow = postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    leads: postgresLeadStore(tx),
    quality: postgresQualityStore(tx),
    planning: postgresPlanningStore(tx),
    capacity: postgresCapacityStore(tx),
    reads: readIssues(tx),
    intake: postgresIntakeStore(tx),
  }))
  const repos: Repos = {
    locate: async (repo) => (world.repoError ? err(world.repoError) : ok(`/roots/${repo}`)),
  }
  const roles: Roles = {
    lead: async () => ok({ tier: 'sonnet' as const, effort: 'high' as const }),
    role: async (name) =>
      name === 'lead'
        ? ok({ tier: 'sonnet' as const, effort: 'high' as const })
        : name === 'light'
          ? ok({ tier: 'haiku' as const, effort: 'high' as const })
          : name === 'strong'
            ? ok({ tier: 'opus' as const, effort: 'high' as const })
            : name === 'deep'
              ? ok({ tier: 'opus' as const, effort: 'max' as const })
              : name === 'open-light' || name === 'open-lead' || name === 'open-strong'
                ? ok({ tier: name, effort: 'high' as const, program: 'opencode' })
                : name === 'stub' && !world.stubGone
                  ? ok({ tier: 'open' as const, effort: 'high' as const, program: 'stub' })
                  : err(portError('refused', `no role "${name}"`)),
  }
  const seats: Seats = {
    seat: async () => (world.seatError ? err(world.seatError) : ok({ account: world.seatAccount })),
    move: async () => ok(null),
    moveSpent: async () => {
      if (!world.spentMovesTo) return ok(null)
      const from = world.seatAccount
      world.seatAccount = world.spentMovesTo
      world.spentMovesTo = null
      return ok({ from, to: world.seatAccount })
    },
  }
  const windows: Windows = {
    wall: async () => ok({ resetAt: world.windowReset }),
    hit: async (account) => {
      world.hits.push(account)
      return ok({ until: world.hitUntil })
    },
    spent: async () => ok(world.windowSpent),
  }
  world.deps = {
    programBrief: (program, input) => `PROGRAM-SECTION ${program} issue ${input.issue}`,
    uow,
    clock,
    ids: sequentialIds(),
    terminals,
    guard: new LeadGuard(),
    revivals: new LeadRevivals(),
    worktrees,
    branches,
    repos,
    checks: {
      of: async () => ok(world.checkTiers),
      env: async () => ok(world.projectEnv),
      merge: async () => ok(world.mergePolicy),
      work: async () => ok(world.workProject),
    },
    mergeGuard: { has: async () => world.mergeGuard },
    basaltUi: { skill: async () => world.basaltSkill },
    roles,
    seats,
    claims: world.claims,
    windows,
    transcripts: world.transcripts,
    forceNoteAfterMs: 30_000,
    idleScreenMs: 5 * 60_000,
    graceMs: 0,
  }
  world.event = async (issue, name, event) => {
    const result = await uow.run(({ work }) =>
      recordIn(work, world.deps, { issueId: issue, key: key(issue, name), event }),
    )
    if (!result.ok) throw new Error(`event ${name}: ${JSON.stringify(result.error)}`)
    return result.value
  }
  world.admitted = async (notes = [], seat, kind = 'bug', size, repo = 'example') => {
    const filed = await uow.run(({ work }) =>
      fileIn(work, world.deps, {
        key: key('filed', world.deps.ids.next('signal')),
        event: {
          kind: 'filed',
          payload: { repo, title: 'the probe fails', kind, origin: 'you', ...(seat ? { seat } : {}) },
          actor: 'factory',
        },
      }),
    )
    if (!filed.ok) throw new Error(JSON.stringify(filed.error))
    const issue = filed.value.issue.id
    await world.event(issue, 'settled', { kind: 'settled', payload: size ? { size } : {}, actor: 'factory' })
    for (const [i, text] of notes.entries()) {
      await world.event(issue, `note:${i}`, { kind: 'noted', payload: { text }, actor: 'owner' })
    }
    await world.event(issue, 'admitted:1', { kind: 'admitted', payload: {}, actor: 'factory' })
    return issue
  }
  world.reset = async () => {
    await db.sql`TRUNCATE factory.loop_findings, factory.lead_attempts, factory.lead_deliveries, factory.lead_hook_events, factory.lead_sendbacks, factory.lead_finalizations, factory.issue_effect_runs, factory.issue_effects, factory.issue_events, factory.issues, factory.session_story, factory.session_story_cursors CASCADE`
    await db.sql`ALTER SEQUENCE factory.issue_numbers RESTART`
    terminals.reset()
    worktrees.reset()
    branches.reset()
    world.claims.released = []
    world.claims.error = null
    world.claims.resumed = []
    world.claims.resumeError = null
    world.claims.resumeAnswer = 'claimed'
    world.transcripts.archived = []
    world.transcripts.error = null
    world.transcripts.tidied = 0
    world.transcripts.tidyError = null
    world.repoError = null
    world.checkTiers = null
    world.projectEnv = {}
    world.workProject = false
    world.mergeGuard = null
    world.basaltSkill = null
    world.mergePolicy = null
    world.stubGone = false
    world.seatError = null
    world.seatAccount = 'default'
    world.windowReset = null
    world.hits = []
    world.hitUntil = null
    world.windowSpent = true
    world.spentMovesTo = null
    world.deps.ids = sequentialIds()
    clock.at_(0)
  }
  await resetMigrated(db.sql)
  return world
}
