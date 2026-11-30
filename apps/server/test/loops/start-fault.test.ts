import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import type { SignalRequest } from '@software-factory/contract'
import { startLead } from '../../src/app/leads-start.ts'
import { type SelfwatchDeps, selfwatchLoop } from '../../src/app/loops/selfwatch.ts'
import { runOutbox } from '../../src/app/outbox.ts'
import { composeUow } from '../../src/compose-store.ts'
import type { LoopFinding } from '../../src/domains/intake/model.ts'
import type { Finding, StartAttempt } from '../../src/domains/improve/selfwatch-model.ts'
import { evidenceHash, signalText } from '../../src/domains/improve/selfwatch.ts'
import { startFaultFindings, startStepOf } from '../../src/domains/improve/start-faults.ts'
import type { EffectPorts } from '../../src/domains/work/ports.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { ok, portError } from '../../src/kernel/result.ts'
import { startWorld, type World } from '../leads/world.ts'

const FETCH = "git fetch origin failed (exit 128): fatal: unable to access 'https://example.com/app.git/'"
const MINUTE = 60_000

// ---- the rule -------------------------------------------------------------------------------------------------------------

const NOW = new Date('2026-11-27T04:00:00Z')
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MINUTE)
const attempt = (issue: number, over: Partial<StartAttempt> = {}): StartAttempt => ({
  issue: `issue_${issue}`,
  repo: 'app',
  since: ago(61),
  at: ago(2),
  detail: FETCH,
  open: true,
  ...over,
})

const one = (finding: Finding | undefined): Finding => {
  if (!finding) throw new Error('no finding')
  return finding
}

test('the failing step is the command the detail names, or the step start_lead put before it', () => {
  expect(startStepOf(FETCH)).toBe('git fetch origin')
  expect(startStepOf('git fetch origin did not finish in 90 s')).toBe('git fetch origin')
  expect(startStepOf('wtp add failed (exit 1): no space left on device')).toBe('wtp add')
  expect(startStepOf('the terminal host: hc terminal.run: timed out without a reply')).toBe('the terminal host')
  expect(startStepOf('the account seat: no account for issue_7')).toBe('the account seat')
  expect(startStepOf("the worktree setup: worktree path '' is missing after the create")).toBe('the worktree setup')
  expect(startStepOf('Issue issue_7 moved under the write; trying again')).toBe('another step')
})

test('nothing before an attempt is an hour old; then the younger attempts of the step count too', () => {
  expect(startFaultFindings([attempt(1, { since: ago(59) })], NOW, 'host')).toEqual([])
  const [found] = startFaultFindings([attempt(1), attempt(2, { repo: 'web', since: ago(3) })], NOW, 'host')
  expect(found?.repo).toBe('host')
  expect(found?.context.join('\n')).toContain('2 Issues waiting to start, in app (1), web (1)')
})

test('each failing step is its own finding, and the evidence stays the same while more Issues wait', () => {
  const terminal = attempt(3, { detail: 'the terminal host: hc terminal.run: timed out without a reply' })
  const found = startFaultFindings([attempt(1), terminal], NOW, 'host')
  expect(found.map((finding) => finding.subject)).toEqual(['git fetch origin', 'the terminal host'])
  expect(found[1]?.reproduce).toBe('hc ls')
  const [more] = startFaultFindings([attempt(1), attempt(2, { repo: 'web' })], NOW, 'host')
  expect(evidenceHash(one(more))).toBe(evidenceHash(one(found[0])))
})

test('a work repo is neither named nor quoted, and alone it files nothing', () => {
  const secret = attempt(1, { repo: 'work-repo-1', open: false, at: ago(0), detail: `${FETCH} work-words` })
  expect(startFaultFindings([secret, { ...secret, issue: 'issue_2' }], NOW, 'host')).toEqual([])

  const [mixed] = startFaultFindings([secret, attempt(2)], NOW, 'host')
  const mixedText = signalText(one(mixed), 'host')
  expect(mixedText).toContain('in app (1), work repos (1)')
  expect(mixedText).not.toMatch(/work-repo-1|work-words/)

  // two work repos and no other: the host's fault, in the factory's own words
  const [withheld] = startFaultFindings([secret, { ...secret, repo: 'work-repo-2' }], NOW, 'host')
  const text = signalText(one(withheld), 'host')
  expect(text).toContain('Last failure: git fetch origin (exit 128); its error text')
  expect(text).not.toMatch(/work-repo-\d|work-words|example\.com/)
})

// ---- the pass, over the real outbox, start_lead and tables ------------------------------------------------------------------

let w: World

beforeAll(async () => {
  w = await startWorld()
  await w.db.sql`TRUNCATE factory.planning_projects`
  for (const name of ['app', 'web', 'work-repo-1']) {
    const project = { apiVersion: 'factory/v2', name, ...(name.startsWith('work-repo-') ? { work: true } : {}) }
    await w.db
      .sql`INSERT INTO factory.planning_projects (name, repo, source, project) VALUES (${name}, ${`/src/${name}`}, 'file', ${project})`
  }
})
afterAll(async () => {
  await w.db.stop()
})
beforeEach(async () => {
  await w.reset()
})

const unused: EffectPorts = {
  start_lead: async () => ok(undefined),
  note_lead: async () => ok(undefined),
  start_watch: async () => ok(undefined),
  finalize: async () => ok(undefined),
}

const outbox = async () => {
  const ports: EffectPorts = { ...unused, start_lead: (claimed) => startLead(w.deps, claimed) }
  expect((await runOutbox({ uow: w.deps.uow, clock: w.deps.clock, ports })).ok).toBe(true)
}

/** Admits one Issue per repo named and fails each start's fetch, then lets the minutes pass and tries again. */
async function failFor(minutes: number, repos: string[]) {
  w.worktrees.createError = portError('gone', FETCH)
  for (const repo of repos) {
    const issue = await w.admitted()
    await w.db.sql`UPDATE factory.issues SET repo = ${repo} WHERE id = ${issue}`
  }
  await outbox()
  w.clock.advance(minutes * MINUTE)
  await outbox()
}

function selfwatch() {
  const filed: { body: SignalRequest; finding: LoopFinding }[] = []
  const deps: SelfwatchDeps = {
    uow: composeUow(w.db.sql),
    clock: w.clock,
    repo: 'software-factory',
    graceMs: 10 * MINUTE,
    idleLeadMs: 20 * MINUTE,
    idleBackgroundMs: 90 * MINUTE,
    slots: async () => ok([]),
    ciLive: { running: async () => ok(false) },
    mergeLine: { waiting: async () => ok(false) },
    migrations: { read: async () => ok({ base: [], refs: [], unchecked: [] }) },
    sharedNumbers: new Set(),
    processCap: 2500,
    memoryCeilings: { swapoutMbPer300s: 1, swapUsedPct: 100 },
    serverPid: 1,
    hostProject: 'dotfiles',
    heartbeat: async () => ({ ok: true, reason: null, tickAt: null, queueMovedAt: null }),
    health: async () => ({ lines: [], loops: [], cleanCheckouts: [] }),
    file: async (body, finding) => {
      filed.push({ body, finding })
      // the ledger keeps a finding on the Issue its signal reached
      return ok({
        outcome: 'filed',
        detail: 'new',
        issue: `issue_${900 + filed.length}` as IssueId,
        signal: null,
        reason: null,
      })
    },
  }
  const loop = selfwatchLoop({ intervalMs: 0, said: () => {} }, deps)
  return {
    filed,
    pass: async () => {
      const ran = await loop.run()
      if (!ran.ok) throw new Error(ran.error.detail)
      return ran.value
    },
  }
}

test('eight attempts on one failing fetch for 61 minutes file once on the host, and a start that works clears it', async () => {
  const watch = selfwatch()
  await failFor(59, ['app', 'app', 'app', 'app', 'web', 'web', 'web', 'web'])
  await watch.pass()
  expect(watch.filed).toEqual([])

  w.clock.advance(2 * MINUTE)
  await watch.pass()
  expect(watch.filed).toHaveLength(1)
  const [first] = watch.filed
  // a standing condition: a fault that comes back after its Issue closed is a new Issue, never a dropped repeat
  expect(first?.finding).toEqual({
    loop: 'selfwatch',
    class: 'start_fault',
    subject: 'git fetch origin',
    repeatWindowMs: 0,
  })
  expect(first?.body).toMatchObject({ repo: 'dotfiles', from: 'agent:dotfiles' })
  expect(first?.body.text).toContain(`Last failure: ${FETCH}`)
  expect(first?.body.text).toContain(
    'Failing since 2026-11-07T10:00:00.000Z: 8 Issues waiting to start, in app (4), web (4)',
  )
  expect(first?.body.text).toContain('This Issue starts only once the fault has passed')
  expect(first?.body.text).toMatch(/Reproduce: git -C <the checkout of (app|web)> fetch -q origin/)

  await watch.pass()
  expect(watch.filed).toHaveLength(1)

  w.worktrees.createError = null
  w.clock.advance(5 * MINUTE)
  await outbox()
  await watch.pass()
  expect(watch.filed).toHaveLength(1)
  const rows: { cleared_at: Date | null }[] = await w.db
    .sql`SELECT cleared_at FROM factory.loop_findings WHERE loop = 'selfwatch'`
  expect(rows.map((row) => row.cleared_at !== null)).toEqual([true])
})

test('attempts of one repo alone file on that repo', async () => {
  const watch = selfwatch()
  await failFor(61, ['app', 'app'])
  await watch.pass()
  expect(watch.filed.map((f) => f.body.repo)).toEqual(['app'])
})

test('a single work repo, or one that is no project, files nothing', async () => {
  const watch = selfwatch()
  await failFor(61, ['work-repo-1', 'work-repo-1'])
  await watch.pass()
  await w.db.sql`UPDATE factory.issues SET repo = 'unknown'`
  await watch.pass()
  expect(watch.filed).toEqual([])
})
