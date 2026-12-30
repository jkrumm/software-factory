import { dayWords } from '@software-factory/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../../src/adapters/git/worktrees.ts'
import type { LeadDeps } from '../../src/app/leads.ts'
import { runOutbox } from '../../src/app/outbox.ts'
import type { EffectPorts } from '../../src/domains/work/ports.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { issueDetail } from '../../src/read/issues.ts'
import { amendIssue } from '../../src/app/issue-amend.ts'
import { recordIn } from '../../src/app/issues.ts'
import { key } from '../../src/kernel/keys.ts'
import { plannedSeatTable } from '../../src/app/leads-seat-table.ts'
import { readLeadSeats } from '../../src/read/seats.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { startLead as startLeadEffect } from '../../src/domains/work/effects.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { ok, portError } from '../../src/kernel/result.ts'
import { startWorld, type World } from './world.ts'

let w: World

beforeAll(async () => {
  w = await startWorld()
})
afterAll(async () => {
  await w.db.stop()
})
beforeEach(async () => {
  await w.reset()
})

const effect = (issue: IssueId, attempt = 1) => {
  const e = startLeadEffect(issue, attempt)
  if (e.kind !== 'start_lead') throw new Error('not a start_lead')
  return { ...e, issueId: issue }
}

/** how often the outbox looks, on the test clock */
const PASS_MS = 15_000

const unused: EffectPorts = {
  start_lead: async () => ok(undefined),
  note_lead: async () => ok(undefined),
  start_watch: async () => ok(undefined),
  finalize: async () => ok(undefined),
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`)
  return out.trim()
}

/** A checkout with one commit, pushed to a bare origin beside it. */
async function repoWithOrigin(root: string): Promise<string> {
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  mkdirSync(origin)
  mkdirSync(work)
  await git(origin, 'init', '-q', '--bare', '-b', 'master')
  await git(work, 'init', '-q', '-b', 'master')
  writeFileSync(join(work, 'a.txt'), 'a\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '-q', '-m', 'init')
  await git(work, 'remote', 'add', 'origin', origin)
  await git(work, 'push', '-q', 'origin', 'master')
  return work
}

const events = async (issue: IssueId, kind: string) =>
  w.db
    .sql`SELECT payload, version FROM factory.issue_events WHERE issue_id = ${issue} AND kind = ${kind} AND result = 'applied'`

const detail = async (issue: IssueId) =>
  issueDetail({ sql: w.db.sql, clock: w.deps.clock, deriveSession }, { id: issue, quota: new Map() })

describe('start_lead', () => {
  test('makes the worktree, starts the terminal under its key with the brief, and records lead_started once', async () => {
    const issue = await w.admitted(['the owner said: be careful with the migration'])
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)

    expect(w.worktrees.created).toEqual([{ repo: '/roots/example', branch: 'factory/1-1' }])
    expect(w.terminals.started).toHaveLength(1)
    const [started] = w.terminals.started
    expect(started).toMatchObject({
      key: 'lead-1-1',
      cwd: '/w/factory-1-1',
      space: '/roots/example',
      tier: 'sonnet',
      effort: 'high',
    })
    expect(started?.prompt).toContain('be careful with the migration')
    expect(started?.prompt).toContain('## Notes that bind you, recorded before you started')
    expect(started?.prompt).not.toContain('## Notes recorded before you started')
    expect(await events(issue, 'lead_started')).toEqual([
      { payload: { attempt: 1, terminal: 't1', seat: { tier: 'sonnet', effort: 'high', role: 'lead' } }, version: 5 },
    ])
  })

  test('an even Issue starts with the trial compaction limit, an odd one without', async () => {
    const odd = await w.admitted([])
    const even = await w.admitted([])
    await startLead(w.deps, effect(odd))
    await startLead(w.deps, effect(even))
    expect(w.terminals.started[0]).not.toHaveProperty('compactWindow')
    expect(w.terminals.started[1]?.compactWindow).toBe(200_000)
  })

  test('the brief carries the project check tiers when it has them, and none when it has none', async () => {
    const plain = await w.admitted()
    await startLead(w.deps, effect(plain))
    expect(w.terminals.started[0]?.prompt).not.toContain('## Checks in this repo')

    await w.reset()
    w.checkTiers = { fast: 'make check-fast', full: 'make check', ci: true }
    const tiered = await w.admitted()
    await startLead(w.deps, effect(tiered))
    expect(w.terminals.started[0]?.prompt).toContain('run it once before the first review')
  })

  test('the brief of a lead whose plan row measures asks for the figures', async () => {
    const issue = await w.admitted()
    await w.db.sql`
      INSERT INTO factory.plan_rows (project, key, plan, path, open, blob, commit, head, synced_at)
      VALUES ('example', 'r', 'p', 'docs/plan/p/r.yaml', true, 'b', 'c', ${{ measures: 'release lag' }}, now())`
    await w.db.sql`
      INSERT INTO factory.planning_filed_rows (project, row_key, issue_id, filed_at) VALUES ('example', 'r', ${issue}, now())`
    await startLead(w.deps, effect(issue))
    expect(w.terminals.started[0]?.prompt).toContain('## Figures of a measurement')
  })

  test("the project's env reaches the terminal start, and a repo with none passes no env", async () => {
    const plain = await w.admitted()
    await startLead(w.deps, effect(plain))
    expect(w.terminals.started[0]).not.toHaveProperty('env')

    await w.reset()
    w.projectEnv = { ORB_FORMAT: 'json' }
    const withEnv = await w.admitted()
    await startLead(w.deps, effect(withEnv))
    expect(w.terminals.started[0]?.env).toEqual({ ORB_FORMAT: 'json' })
  })

  test('the brief of a repo without merge-guard says so, with it says it has one, unreadable says nothing', async () => {
    const unknown = await w.admitted()
    await startLead(w.deps, effect(unknown))
    expect(w.terminals.started[0]?.prompt).not.toContain('## Merge guard in this repo')

    await w.reset()
    w.mergeGuard = false
    const without = await w.admitted()
    await startLead(w.deps, effect(without))
    expect(w.terminals.started[0]?.prompt).toContain('has no `make merge-guard` target')

    await w.reset()
    w.mergeGuard = true
    const has = await w.admitted()
    await startLead(w.deps, effect(has))
    expect(w.terminals.started[0]?.prompt).toContain('has a `make merge-guard` target')
  })

  test('the brief of a repo with basalt-ui names the design skill; one without does not', async () => {
    const plain = await w.admitted()
    await startLead(w.deps, effect(plain))
    expect(w.terminals.started[0]?.prompt).not.toContain('## Basalt UI in this repo')

    await w.reset()
    w.basaltSkill = 'basalt-design'
    const basalt = await w.admitted()
    await startLead(w.deps, effect(basalt))
    expect(w.terminals.started[0]?.prompt).toContain('load the `basalt-design` skill')
  })

  test('the brief names who merges and the rules paths where the project states them, and says nothing where it does not', async () => {
    const none = await w.admitted()
    await startLead(w.deps, effect(none))
    expect(w.terminals.started[0]?.prompt).not.toContain('## Merging in this project')

    await w.reset()
    w.mergePolicy = { merger: 'person', rules: ['docs/rules.md'] }
    const person = await w.admitted()
    await startLead(w.deps, effect(person))
    expect(w.terminals.started[0]?.prompt).toContain("Merging here is a person's")
    expect(w.terminals.started[0]?.prompt).toContain('docs/rules.md')
  })

  test('a fix proven for what the finding names is the first thing of the attempt in the brief', async () => {
    const issue = await w.admitted(['fixed on master by #2431'])
    let asked: unknown
    w.deps.fixedBefore = {
      look: async (_repo, refs) => {
        asked = refs.pulls
        return [{ kind: 'pull', number: 2431, branch: 'master', sha: 'c'.repeat(40) }]
      },
    }
    await startLead(w.deps, effect(issue))
    w.deps.fixedBefore = undefined
    expect(asked).toEqual([2431])
    const prompt = w.terminals.started[0]?.prompt ?? ''
    expect(prompt.indexOf('## Check first')).toBeGreaterThan(-1)
    expect(prompt.indexOf('## Check first')).toBeLessThan(prompt.indexOf('## As filed'))
  })

  test('a replay finds the lead that runs: nothing is made or started twice, the fact is recorded once', async () => {
    const issue = await w.admitted()
    await startLead(w.deps, effect(issue))
    await startLead(w.deps, effect(issue))
    expect(w.worktrees.created).toHaveLength(1)
    expect(w.terminals.started).toHaveLength(1)
    expect(await events(issue, 'lead_started')).toHaveLength(1)
    const [row] = await w.db.sql`SELECT tries FROM factory.lead_attempts WHERE issue_id = ${issue}`
    expect(row?.tries).toBe(2)
  })

  test('a transient failure is retried, and the worktree already made is not made again', async () => {
    const issue = await w.admitted()
    w.terminals.startError = portError('timeout', 'hc timed out')
    const failed = await startLead(w.deps, effect(issue))
    // the failure names its step, which self-watch groups failing starts by
    expect(failed).toEqual({ ok: false, error: portError('timeout', 'the terminal host: hc timed out') })
    expect(await events(issue, 'lead_started')).toHaveLength(0)

    w.terminals.startError = null
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.worktrees.created).toHaveLength(1)
    expect(w.terminals.started).toHaveLength(1)
  })

  test('a worktree failure that names no command is given the worktree step; one that names its command is left', async () => {
    const issue = await w.admitted()
    w.worktrees.createError = portError('gone', "worktree path '' is missing after the create")
    expect(await startLead(w.deps, effect(issue))).toEqual({
      ok: false,
      error: portError('gone', "the worktree setup: worktree path '' is missing after the create"),
    })
    w.worktrees.createError = portError('gone', 'wtp add failed (exit 1): no space left on device')
    expect(await startLead(w.deps, effect(issue))).toEqual({ ok: false, error: w.worktrees.createError })
  })

  test('a refusal that retrying cannot fix is the lead gone, with the reason', async () => {
    const issue = await w.admitted()
    w.repoError = portError('refused', 'repo example is not inside the allowed roots')
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started).toHaveLength(0)
    const [gone] = await events(issue, 'lead_gone')
    expect(gone?.payload).toEqual({ attempt: 1, detail: 'repo example is not inside the allowed roots' })
    const [row] = await w.db.sql`SELECT state FROM factory.issues WHERE id = ${issue}`
    expect(row?.state).toBe('queued')
  })

  test('a fetch that fails for two hours ends nothing: tried at most five minutes apart, then the lead starts as attempt 1', async () => {
    const root = mkdtempSync(join(tmpdir(), 'factory-start-'))
    try {
      const repo = await repoWithOrigin(root)
      const origin = await git(repo, 'remote', 'get-url', 'origin')
      // nothing listens on port 1: the fetch fails at once and git names why, with no network
      await git(repo, 'remote', 'set-url', 'origin', 'http://127.0.0.1:1/example.git')
      const deps: LeadDeps = { ...w.deps, worktrees: gitWorktrees(), repos: { locate: async () => ok(repo) } }
      const issue = await w.admitted()
      const ports: EffectPorts = { ...unused, start_lead: (claimed) => startLead(deps, claimed) }
      const outbox = () => runOutbox({ uow: deps.uow, clock: deps.clock, ports })
      const step = async (ms: number) => {
        for (let passed = 0; passed < ms; passed += PASS_MS) {
          expect((await outbox()).ok).toBe(true)
          w.clock.advance(PASS_MS)
        }
      }

      await step(2 * 60 * 60_000)
      const runs: { at: Date; ok: boolean; detail: string }[] = await w.db
        .sql`SELECT at, ok, detail FROM factory.issue_effect_runs ORDER BY id`
      expect(runs.length).toBeGreaterThan(20)
      expect(runs.every((run) => !run.ok)).toBe(true)
      expect(runs.at(-1)?.detail).toStartWith('git fetch origin failed (exit 128): fatal: unable to access')
      const gaps = runs.slice(1).map((run, i) => run.at.getTime() - (runs[i]?.at.getTime() ?? 0))
      expect(Math.max(...gaps)).toBeLessThanOrEqual(5 * 60_000 + PASS_MS)
      expect(await events(issue, 'lead_gone')).toHaveLength(0)
      const failing = await detail(issue)
      expect(failing?.state).toBe('working')
      expect(failing?.summary).toContain(
        `the start fails on the host after ${runs.length} tries, next try at ${dayWords('2026-11-07')}, `,
      )
      expect(failing?.summary).toContain('Git fetch origin failed (exit 128): fatal: unable to access')

      await git(repo, 'remote', 'set-url', 'origin', origin)
      await step(5 * 60_000 + PASS_MS)
      const after: { ok: boolean }[] = await w.db.sql`SELECT ok FROM factory.issue_effect_runs ORDER BY id`
      expect(after.map((run) => run.ok)).toEqual([...runs.map(() => false), true])
      const startedEvents = await events(issue, 'lead_started')
      expect(startedEvents).toHaveLength(1)
      expect(startedEvents[0]?.payload.attempt).toBe(1)
      expect(w.terminals.started.map((t) => t.key)).toEqual(['lead-1-1'])
      expect((await detail(issue))?.summary).toBe('Running: a lead is on it.')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)

  test("only a lead on the server's own repo is told the live Console's address", async () => {
    const deps: LeadDeps = { ...w.deps, consoleUrl: 'https://example.com' }
    const other = await w.admitted()
    await startLead(deps, effect(other))
    expect(w.terminals.started.at(-1)?.prompt).not.toContain('The live Console')

    const own = await w.admitted([], undefined, 'bug', undefined, 'software-factory')
    await startLead(deps, effect(own))
    expect(w.terminals.started.at(-1)?.prompt).toContain('The live Console: https://example.com.')
  })

  test('an Issue that closed meanwhile gets no lead', async () => {
    const issue = await w.admitted()
    await w.event(issue, 'cancel', { kind: 'cancelled', payload: { reason: 'no longer needed' }, actor: 'owner' })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.worktrees.created).toHaveLength(0)
    expect(w.terminals.started).toHaveLength(0)
  })

  test("the next attempt's brief carries the previous attempt's kept work", async () => {
    const issue = await w.admitted()
    await startLead(w.deps, effect(issue))
    await w.event(issue, 'gone:1', {
      kind: 'lead_gone',
      payload: { attempt: 1, detail: 'its terminal was lost' },
      actor: 'factory',
    })
    await w.db.sql`
      INSERT INTO factory.lead_finalizations (issue_id, attempt, worktree_kept, worktree_path, done_at)
      VALUES (${issue}, 1, 'it has uncommitted changes', '/w/factory-1-1', now())`
    await w.event(issue, 'admitted:2', { kind: 'admitted', payload: {}, actor: 'factory' })
    await startLead(w.deps, effect(issue, 2))
    const second = w.terminals.started.at(-1)
    expect(second?.key).toBe('lead-1-2')
    expect(second?.prompt).toContain('The previous attempt')
    expect(second?.prompt).toContain('it has uncommitted changes')
    expect(second?.prompt).toContain('its terminal was lost')
  })

  test('a reopening before the admission is in the brief; one after it is not', async () => {
    const before = await w.admitted()
    await w.event(before, 'closed:1', {
      kind: 'closed',
      payload: { attempt: 1, outcome: 'done', reason: 'shipped' },
      actor: 'lead',
    })
    await w.event(before, 'reopened:1', {
      kind: 'reopened',
      payload: { reason: 'hygiene probe red again: 24 done rows' },
      actor: 'factory',
    })
    await w.event(before, 'settled:2', { kind: 'settled', payload: {}, actor: 'factory' })
    await w.event(before, 'admitted:2', { kind: 'admitted', payload: {}, actor: 'factory' })
    await startLead(w.deps, effect(before, 2))
    expect(w.terminals.started.at(-1)?.prompt).toContain('## Reopened')
    expect(w.terminals.started.at(-1)?.prompt).toContain('hygiene probe red again: 24 done rows')

    const after = await w.admitted()
    await w.event(after, 'closed:1', {
      kind: 'closed',
      payload: { attempt: 1, outcome: 'done', reason: 'shipped' },
      actor: 'lead',
    })
    await w.event(after, 'reopened:1', { kind: 'reopened', payload: { reason: 'later' }, actor: 'factory' })
    await startLead(w.deps, effect(after, 1))
    expect(w.terminals.started.at(-1)?.prompt).not.toContain('## Reopened')
  })
})

const attemptSeat = async (issue: IssueId, attempt: number) => {
  const [row] = await w.db
    .sql`SELECT tier, effort FROM factory.lead_attempts WHERE issue_id = ${issue} AND attempt = ${attempt}`
  return row as { tier: string | null; effort: string | null } | undefined
}

describe('the seat badge (leadSeat)', () => {
  const seatTable = { lead: async () => ({ tier: 'sonnet' as const, effort: 'high' as const }) }
  const shown = async (issue: IssueId) =>
    (
      await issueDetail(
        { sql: w.db.sql, clock: w.deps.clock, deriveSession, seatTable },
        { id: issue, quota: new Map() },
      )
    )?.leadSeat

  test('an Issue with no lead yet shows the lead row as planned; its lead, once started, the seat it started on', async () => {
    const issue = await w.admitted()
    expect(await shown(issue)).toEqual({
      tier: 'sonnet',
      effort: 'high',
      role: 'lead',
      planned: true,
      rule: null,
      sizeKnown: true,
    })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(await shown(issue)).toEqual({
      tier: 'sonnet',
      effort: 'high',
      role: 'lead',
      planned: false,
      rule: null,
      sizeKnown: true,
    })
  })

  test('a filed seat is the planned one before the start and the real one after', async () => {
    const issue = await w.admitted([], { tier: 'opus', effort: 'high' })
    expect(await shown(issue)).toEqual({
      tier: 'opus',
      effort: 'high',
      role: null,
      planned: true,
      rule: null,
      sizeKnown: true,
    })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(await shown(issue)).toEqual({
      tier: 'opus',
      effort: 'high',
      role: null,
      planned: false,
      rule: null,
      sizeKnown: true,
    })
  })

  test('a filed light seat with moveUp starts light, is moved up, and the next lead starts on the lead row', async () => {
    const issue = await w.admitted([], { tier: 'haiku', effort: 'high', role: 'light', moveUp: true })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'haiku', effort: 'high' })
    expect((await detail(issue))?.ranOn).toMatchObject({ tier: 'haiku', effort: 'high', role: 'light' })
    expect(w.terminals.started.at(-1)?.prompt).toContain('--out-of-depth')

    await w.event(issue, 'moved_up:1', {
      kind: 'moved_up',
      payload: { attempt: 1, why: 'the light lead stalled 2 times' },
      actor: 'factory',
    })
    await w.event(issue, 'admitted:2', { kind: 'admitted', payload: {}, actor: 'factory' })
    expect(await shown(issue)).toMatchObject({ tier: 'sonnet', effort: 'high', planned: true })
    expect((await startLead(w.deps, effect(issue, 2))).ok).toBe(true)
    expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'sonnet', effort: 'high' })
    expect(w.terminals.started.at(-1)?.prompt).not.toContain('## Your seat')
  })

  test('with no lead row and no filed seat, nothing is shown', async () => {
    const issue = await w.admitted()
    const none = await issueDetail(
      { sql: w.db.sql, clock: w.deps.clock, deriveSession },
      { id: issue, quota: new Map() },
    )
    expect(none?.leadSeat).toBeNull()
  })
})

describe('start_lead seats', () => {
  test('a filed seat whose role row names a program starts through it; lead_started, the attempt row and the reads carry it', async () => {
    const issue = await w.admitted([], { tier: 'open', effort: 'high', role: 'stub' })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'open', effort: 'high', program: 'stub' })
    expect(await events(issue, 'lead_started')).toEqual([
      {
        payload: {
          attempt: 1,
          terminal: expect.stringMatching(/^t\d+$/),
          seat: { tier: 'open', effort: 'high', role: 'stub', program: 'stub' },
        },
        version: 4,
      },
    ])
    // the attempt row takes the tier word `open`
    expect(await attemptSeat(issue, 1)).toEqual({ tier: 'open', effort: 'high' })
    expect((await detail(issue))?.ranOn).toEqual({ tier: 'open', effort: 'high', role: 'stub', program: 'stub' })
    const [attempt] = await w.db.sql`SELECT program FROM factory.lead_attempts WHERE issue_id = ${issue}`
    expect(attempt?.program).toBe('stub')
  })

  test('a seat on the open row starts OpenCode with its own brief section and no reviewer row', async () => {
    const issue = await w.admitted([], { tier: 'open-lead', effort: 'high', role: 'open-lead' })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'open-lead', effort: 'high', program: 'opencode' })
    const prompt = w.terminals.started[0]?.prompt ?? ''
    expect(prompt).toContain('PROGRAM-SECTION opencode issue')
    expect(prompt).not.toContain('## Your reviewer seat')
    const [started] = await events(issue, 'lead_started')
    expect(started?.payload).toMatchObject({
      seat: { tier: 'open-lead', effort: 'high', role: 'open-lead', program: 'opencode' },
    })
    expect(started?.payload).not.toHaveProperty('reviewer')
    expect(await events(issue, 'noted')).toHaveLength(0)
  })

  test('a seat filed on the light rung’s old row (role open, tier open) starts as open-light', async () => {
    const issue = await w.admitted([], { tier: 'open', effort: 'high', role: 'open' })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'open-light', effort: 'high', program: 'opencode' })
    const [started] = await events(issue, 'lead_started')
    expect(started?.payload).toMatchObject({ seat: { tier: 'open-light', role: 'open-light', program: 'opencode' } })
  })

  test('a work project’s Issue seated on the open row starts on the lead row, with a note', async () => {
    w.workProject = true
    const issue = await w.admitted([], { tier: 'open-lead', effort: 'high', role: 'open-lead' })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'sonnet', effort: 'high' })
    expect(w.terminals.started[0]?.program).toBeUndefined()
    expect(w.terminals.started[0]?.prompt).not.toContain('PROGRAM-SECTION')
    const [started] = await events(issue, 'lead_started')
    expect((started?.payload as { seat: object } | undefined)?.seat).toEqual({
      tier: 'sonnet',
      effort: 'high',
      role: 'lead',
    })
    const notes = await events(issue, 'noted')
    expect(notes).toHaveLength(1)
    expect(JSON.stringify(notes[0]?.payload)).toContain('work project')
    expect(JSON.stringify(notes[0]?.payload)).toContain('lead row')
    // a replay of the start records no second note
    await startLead(w.deps, effect(issue))
    expect(await events(issue, 'noted')).toHaveLength(1)
  })

  test('a filed seat of tier open whose row names no program any more is refused, not started on Claude Code', async () => {
    const issue = await w.admitted([], { tier: 'open', effort: 'high', role: 'stub' })
    w.stubGone = true
    await startLead(w.deps, effect(issue))
    expect(w.terminals.started).toHaveLength(0)
    expect(await events(issue, 'lead_gone')).toHaveLength(1)
  })

  test('a seat filed on another tier than its row names now, once the row names a program, is refused', async () => {
    const issue = await w.admitted([], { tier: 'sonnet', effort: 'high', role: 'stub' })
    await startLead(w.deps, effect(issue))
    expect(w.terminals.started).toHaveLength(0)
    expect(await events(issue, 'lead_gone')).toHaveLength(1)
  })

  test('a seat of tier and effort alone, and a Claude Code row, start with no program and record none', async () => {
    const issue = await w.admitted([], { tier: 'opus', effort: 'high' })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]?.program).toBeUndefined()
    const [started] = await events(issue, 'lead_started')
    expect((started?.payload as { seat: object } | undefined)?.seat ?? {}).not.toHaveProperty('program')
  })

  test('an Issue filed with a seat starts its lead on it, records it, and reads it back as seat and ranOn', async () => {
    const issue = await w.admitted([], { tier: 'opus', effort: 'high' })
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'opus', effort: 'high' })
    expect(await events(issue, 'lead_started')).toEqual([
      {
        payload: { attempt: 1, terminal: expect.stringMatching(/^t\d+$/), seat: { tier: 'opus', effort: 'high' } },
        version: 4,
      },
    ])
    const shown = await detail(issue)
    expect(shown?.seat).toEqual({ tier: 'opus', effort: 'high', role: null, why: null, moveUp: false })
    expect(shown?.ranOn).toEqual({ tier: 'opus', effort: 'high', role: null, program: 'claude-code' })
    expect(await attemptSeat(issue, 1)).toEqual({ tier: 'opus', effort: 'high' })
    expect(shown?.timeline.find((line) => line.kind === 'lead_started')?.text).toBe(
      'A lead started on opus at high effort.',
    )
  })

  test('an Issue without a seat starts on the lead role and reads seat null', async () => {
    const issue = await w.admitted()
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'sonnet', effort: 'high' })
    const shown = await detail(issue)
    expect(shown?.seat).toBeNull()
    expect(shown?.ranOn).toEqual({ tier: 'sonnet', effort: 'high', role: 'lead', program: 'claude-code' })
    // the attempt's row holds what the role table said at the start
    expect(await attemptSeat(issue, 1)).toEqual({ tier: 'sonnet', effort: 'high' })
    expect(w.terminals.started[0]?.prompt).not.toContain('## Your seat')
  })

  test('no reviewer row is assigned or told: the seat is agw’s, at every tier', async () => {
    const first = await w.admitted()
    expect((await startLead(w.deps, effect(first))).ok).toBe(true)
    expect(w.terminals.started[0]?.prompt).not.toContain('## Your reviewer seat')
    expect((await events(first, 'lead_started'))[0]?.payload).not.toHaveProperty('reviewer')
  })

  test('a batch that holds a telemetry-lint finding starts on the lead row, wherever its key sorts', async () => {
    const issue = await w.admitted()
    await w.db
      .sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key) VALUES (${issue}, 'hygiene', 'example', 'unused', 'deps'), (${issue}, 'hygiene', 'example', 'telemetry-lint', 'probe:telemetry-lint:environment.x')`
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'sonnet' })
  })

  test('a hygiene finding with no size starts light', async () => {
    const issue = await w.admitted()
    await w.db
      .sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key) VALUES (${issue}, 'hygiene', 'example', 'unused', 'unused:x')`
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'haiku', effort: 'high' })
    expect(w.terminals.started[0]?.prompt).toContain('rule `hygiene:unused`')
  })

  test("a sized mechanical Issue starts light by triage's small, read from its first note; one that names a migration stays on the lead row", async () => {
    w.deps.lightGate = async () => true
    try {
      const mechanical = await w.admitted(
        ['Rename the repo in three config files and the doc that names it.'],
        undefined,
        'bug',
        'small',
      )
      expect((await startLead(w.deps, effect(mechanical))).ok).toBe(true)
      expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'haiku', effort: 'high' })
      expect(w.terminals.started.at(-1)?.prompt).toContain('rule `triage:small`')

      const risky = await w.admitted(['Add a migration that renames the column.'], undefined, 'bug', 'small')
      expect((await startLead(w.deps, effect(risky))).ok).toBe(true)
      expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'sonnet', effort: 'high' })

      // no size: the lead row, as before the size was asked for stated edges
      const unsized = await w.admitted(['Rename the repo in three config files.'])
      expect((await startLead(w.deps, effect(unsized))).ok).toBe(true)
      expect(w.terminals.started.at(-1)).toMatchObject({ tier: 'sonnet', effort: 'high' })
    } finally {
      delete w.deps.lightGate
    }
  })

  test('the light rule reads the key lines of an amended Issue and of one whose lines are spread over notes', async () => {
    const head = ['why: the export times out', 'what: src/export/stream.ts', 'change: write it in pages of 500 rows.']
    const tail = [
      'acceptance: `bun test test/export.test.ts` passes.',
      'decided: pages of 500, no job.',
      'not: the import path.',
    ]
    w.deps.lightGate = async () => true
    try {
      const noted = await w.admitted([head.join('\n'), tail.join('\n')], undefined, 'bug', 'medium')
      expect((await startLead(w.deps, effect(noted))).ok).toBe(true)
      expect(w.terminals.started.at(-1)?.prompt).toContain('rule `checklist`')

      const amended = await w.admitted([], undefined, 'bug', 'medium')
      const written = await amendIssue(w.deps, {
        issueId: amended,
        text: [...head, ...tail].join('\r\n'),
        reason: 'the owner said more',
        actor: 'owner',
      })
      expect(written.ok).toBe(true)
      expect((await startLead(w.deps, effect(amended))).ok).toBe(true)
      expect(w.terminals.started.at(-1)?.prompt).toContain('rule `checklist`')
    } finally {
      delete w.deps.lightGate
    }
  })

  test('an amend that settles the open choice of a signal starts the Issue light, and it is planned light', async () => {
    const signal = [
      'what: src/export/stream.ts',
      'change: write it in pages.',
      'acceptance: `bun test test/export.test.ts` passes.',
      'decided: either 500 or 1000 rows.',
      'not: the import path.',
    ].join('\n')
    w.deps.lightGate = async () => true
    try {
      const issue = await w.admitted([], undefined, 'bug', 'medium')
      await w.db.sql`
        INSERT INTO factory.intake_signals (id, source, trust, kind, title, text, repo, fingerprint, origin, state, issue_id, received_at)
        VALUES ('signal_amend', 'agent:example', 'agent', 'request', 'Page the export', ${signal}, 'example', 'amend', 'you', 'filed', ${issue}, ${w.clock.now()})`
      const written = await amendIssue(w.deps, {
        issueId: issue,
        set: ['decided=pages of 500.'],
        reason: 'settled',
        actor: 'owner',
      })
      expect(written.ok).toBe(true)

      // a changed-facts note recorded after the amend: the rule reads it, as the brief does. The amend settles the choice,
      // so the seat is checklist until the note adds a migration.
      const after = await w.admitted([], undefined, 'bug', 'medium')
      await amendIssue(w.deps, {
        issueId: after,
        text: signal.replace('either 500 or 1000 rows.', 'pages of 500.'),
        set: ['decided=pages of 500.'],
        reason: 'r',
        actor: 'owner',
      })
      const table = plannedSeatTable({ roles: w.deps.roles, light: w.deps })
      expect((await readLeadSeats(w.db.sql, [after], table)).get(after)).toMatchObject({
        planned: true,
        rule: 'checklist',
      })
      await w.deps.uow.run(({ work }) =>
        recordIn(work, w.deps, {
          issueId: after,
          key: key('plan', 'p', 'r', 'facts', 'abc123'),
          event: {
            kind: 'noted',
            payload: { text: 'Plan row r changed.\nchange: add a migration.' },
            actor: 'factory',
          },
        }),
      )
      expect((await readLeadSeats(w.db.sql, [after], table)).get(after)).not.toMatchObject({ rule: 'checklist' })
      expect((await startLead(w.deps, effect(after))).ok).toBe(true)
      expect(w.terminals.started.at(-1)?.prompt).not.toContain('rule `checklist`')

      const planned = await readLeadSeats(w.db.sql, [issue], table)
      expect(planned.get(issue)).toMatchObject({ planned: true, rule: 'checklist' })
      expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
      expect(w.terminals.started.at(-1)?.prompt).toContain('rule `checklist`')
    } finally {
      delete w.deps.lightGate
    }
  })

  test('a docs Issue with no seat starts light, says so in its brief, and a moved-up one starts on the lead row', async () => {
    const issue = await w.admitted([], undefined, 'docs')
    expect((await startLead(w.deps, effect(issue))).ok).toBe(true)
    expect(w.terminals.started[0]).toMatchObject({ tier: 'haiku', effort: 'high' })
    expect(w.terminals.started[0]?.prompt).toContain('You run on the light seat (rule `kind:docs`)')
    expect(w.terminals.started[0]?.prompt).toContain('--out-of-depth')
    expect((await detail(issue))?.ranOn).toEqual({
      tier: 'haiku',
      effort: 'high',
      role: 'light',
      program: 'claude-code',
    })
    expect(await attemptSeat(issue, 1)).toEqual({ tier: 'haiku', effort: 'high' })

    await w.event(issue, 'moved_up:1', {
      kind: 'moved_up',
      payload: { attempt: 1, why: 'the light lead stalled 2 times' },
      actor: 'factory',
    })
    await w.event(issue, 'admitted:2', { kind: 'admitted', payload: {}, actor: 'factory' })
    expect((await startLead(w.deps, effect(issue, 2))).ok).toBe(true)
    const second = w.terminals.started.at(-1)
    expect(second).toMatchObject({ tier: 'sonnet', effort: 'high' })
    expect(second?.prompt).toContain('## Moved up from the light seat')
    expect(second?.prompt).toContain('the light lead stalled 2 times')
    expect(second?.prompt).not.toContain('## Your seat')
    expect((await detail(issue))?.ranOn).toEqual({
      tier: 'sonnet',
      effort: 'high',
      role: 'lead',
      program: 'claude-code',
    })
    // the second attempt's row holds the seat it moved up to
    expect(await attemptSeat(issue, 2)).toEqual({ tier: 'sonnet', effort: 'high' })
  })
})
