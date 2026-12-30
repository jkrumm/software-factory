import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../../src/adapters/git/worktrees.ts'
import { passIssueRows } from '../../src/adapters/postgres/issue-rows.ts'
import { postgresWorkStore } from '../../src/adapters/postgres/work-store.ts'
import { finalizeLead } from '../../src/app/leads-finalize.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { toMiniIssue } from '../../src/app/leads-verbs.ts'
import { finalize, startLead as startLeadEffect } from '../../src/domains/work/effects.ts'
import { replay } from '../../src/domains/work/machine.ts'
import type { Issue } from '../../src/domains/work/issue.ts'
import { type IssueId, issueNumber } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { startWorld, type World } from './world.ts'

// An ended attempt goes on: the next one starts at the old branch's tip with the saved work uncommitted on top.

let w: World
let root: string
let repo: string
let kept: World['deps']

beforeAll(async () => {
  w = await startWorld()
  kept = w.deps
})
afterAll(async () => {
  await w.db.stop()
})
beforeEach(async () => {
  await w.reset()
  if (root) rmSync(root, { recursive: true, force: true })
  root = mkdtempSync(join(tmpdir(), 'factory-go-on-'))
  repo = await repoWithOrigin(root)
  w.deps = { ...kept, worktrees: gitWorktrees({ wtp: null }), repos: { locate: async () => ok(repo) } }
})

async function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  const proc = Bun.spawn(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, stderr, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`)
  return out.trim()
}

async function repoWithOrigin(at: string): Promise<string> {
  const origin = join(at, 'origin.git')
  const work = join(at, 'work')
  mkdirSync(origin)
  mkdirSync(work)
  await git(origin, ['init', '-q', '--bare', '-b', 'master'])
  await git(work, ['init', '-q', '-b', 'master'])
  writeFileSync(join(work, 'a.txt'), 'a\n')
  await git(work, ['add', '.'])
  await git(work, ['commit', '-q', '-m', 'init'])
  await git(work, ['remote', 'add', 'origin', origin])
  await git(work, ['push', '-q', 'origin', 'master'])
  return work
}

const effect = (issue: IssueId, attempt: number) => {
  const e = startLeadEffect(issue, attempt)
  if (e.kind !== 'start_lead') throw new Error('not a start_lead')
  return { ...e, issueId: issue }
}

const tree = async (issue: IssueId, attempt: number): Promise<string> => {
  const [row] = await w.db
    .sql`SELECT worktree_path FROM factory.lead_attempts WHERE issue_id = ${issue} AND attempt = ${attempt}`
  return String(row?.worktree_path)
}

const load = async (issue: IssueId): Promise<Issue> =>
  replay(issue, (await postgresWorkStore(w.db.sql).history(issue)) ?? [])

/** Attempt 1 starts, commits, then leaves one changed and one untracked file; `save` puts them on the save ref. */
async function worked(issue: IssueId, save: boolean): Promise<string> {
  expect((await startLead(w.deps, effect(issue, 1))).ok).toBe(true)
  const path = await tree(issue, 1)
  writeFileSync(join(path, 'b.txt'), 'committed\n')
  await git(path, ['add', '.'])
  await git(path, ['commit', '-q', '-m', 'work'])
  const tip = await git(path, ['rev-parse', 'HEAD'])
  if (!save) return tip
  writeFileSync(join(path, 'a.txt'), 'changed\n')
  writeFileSync(join(path, 'untracked.txt'), 'scratch\n')
  const index = { GIT_INDEX_FILE: join(root, 'save-index') }
  await git(path, ['read-tree', 'HEAD'], index)
  await git(path, ['add', '-A'], index)
  const written = await git(path, ['write-tree'], index)
  const commit = await git(path, ['commit-tree', written, '-p', tip, '-m', 'save'])
  await git(repo, ['update-ref', `refs/factory/saves/${issueNumber(issue)}-1`, commit])
  return tip
}

/** The attempt is over: its finalize, a new admission and the next lead's start. */
async function goOn(issue: IssueId): Promise<string> {
  const e = finalize(issue, 1)
  if (e.kind !== 'finalize') throw new Error('not a finalize')
  expect((await finalizeLead(w.deps, { ...e, issueId: issue })).ok).toBe(true)
  await w.event(issue, 'admitted:2', { kind: 'admitted', payload: {}, actor: 'factory' })
  expect((await startLead(w.deps, effect(issue, 2))).ok).toBe(true)
  return tree(issue, 2)
}

async function expectSavedWork(issue: IssueId, path: string, tip: string): Promise<void> {
  expect(await git(path, ['rev-parse', 'HEAD'])).toBe(tip)
  expect(await git(path, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(`factory/${issueNumber(issue)}-2`)
  expect(
    (await git(path, ['status', '--porcelain']))
      .split('\n')
      .map((line) => line.trim())
      .toSorted(),
  ).toEqual(['?? untracked.txt', 'M a.txt'])
  expect(readFileSync(join(path, 'untracked.txt'), 'utf8')).toBe('scratch\n')
}

const toMini = async (issue: IssueId, call = 'c1') => {
  // as a lead on a lead host: the verb refuses one that runs on the mini
  await w.db.sql`UPDATE factory.lead_attempts SET host = 'vps' WHERE issue_id = ${issue}`
  const out = await toMiniIssue(w.deps, issue, { attempt: 1, reason: 'needs docker', call })
  await w.db.sql`UPDATE factory.lead_attempts SET host = NULL WHERE issue_id = ${issue}`
  return out
}

describe('an ended attempt goes on from its saved work', () => {
  test('to-mini queues the Issue pinned to the mini without a restart, and the next lead gets the work', async () => {
    const issue = await w.admitted()
    const tip = await worked(issue, true)
    expect((await toMini(issue)).ok).toBe(true)
    expect(await load(issue)).toMatchObject({ state: 'queued', pinned: 'mini', restarts: 0 })

    const path = await goOn(issue)
    await expectSavedWork(issue, path, tip)
    const brief = w.terminals.started.at(-1)?.prompt ?? ''
    expect(brief).toContain('## Where you go on from')
    expect(brief).toContain('needs docker')
    expect(brief).toContain(`refs/factory/saves/${issueNumber(issue)}-1`)
  })

  test('the same after a lost lead', async () => {
    const issue = await w.admitted()
    const tip = await worked(issue, true)
    await w.event(issue, 'gone', { kind: 'lead_gone', payload: { attempt: 1, detail: 'ended' }, actor: 'factory' })
    expect((await load(issue)).restarts).toBe(1)
    await expectSavedWork(issue, await goOn(issue), tip)
  })

  test('the same after a move-up', async () => {
    const issue = await w.admitted([], { role: 'lead', tier: 'sonnet', effort: 'high', moveUp: true })
    const tip = await worked(issue, true)
    await w.event(issue, 'moved', { kind: 'moved_up', payload: { attempt: 1, why: 'stalled' }, actor: 'factory' })
    await expectSavedWork(issue, await goOn(issue), tip)
  })

  test('with no save it starts at the tip, clean', async () => {
    const issue = await w.admitted()
    const tip = await worked(issue, false)
    await w.event(issue, 'gone', { kind: 'lead_gone', payload: { attempt: 1, detail: 'ended' }, actor: 'factory' })
    const path = await goOn(issue)
    expect(await git(path, ['rev-parse', 'HEAD'])).toBe(tip)
    expect(await git(path, ['status', '--porcelain'])).toBe('')
    expect(existsSync(join(path, 'b.txt'))).toBe(true)
  })

  test('work that landed by squash is not picked up again; a save on it goes on from the base', async () => {
    const lost = async (save: boolean) => {
      const issue = await w.admitted()
      const tip = await worked(issue, save)
      // the same change on the default branch under another sha, then more work there
      await git(repo, ['merge', '-q', '--squash', tip])
      await git(repo, ['commit', '-q', '-m', 'landed'])
      writeFileSync(join(repo, 'b.txt'), 'committed\nlater\n')
      await git(repo, ['commit', '-qam', 'later'])
      await git(repo, ['push', '-q', 'origin', 'master'])
      await w.event(issue, 'gone', { kind: 'lead_gone', payload: { attempt: 1, detail: 'ended' }, actor: 'factory' })
      const path = await goOn(issue)
      expect(await git(path, ['rev-parse', 'HEAD'])).toBe(await git(repo, ['rev-parse', 'origin/master']))
      return git(path, ['status', '--porcelain'])
    }
    expect(await lost(false)).toBe('')
    await w.reset()
    rmSync(root, { recursive: true, force: true })
    root = mkdtempSync(join(tmpdir(), 'factory-go-on-'))
    repo = await repoWithOrigin(root)
    expect(await lost(true)).toContain('untracked.txt')
  })

  test('a save that adds nothing to a landed tip leaves nothing to go on from', async () => {
    const issue = await w.admitted()
    const tip = await worked(issue, false)
    const same = await git(repo, ['commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'save'])
    await git(repo, ['update-ref', `refs/factory/saves/${issueNumber(issue)}-1`, same])
    await git(repo, ['merge', '-q', '--squash', tip])
    await git(repo, ['commit', '-q', '-m', 'landed'])
    await git(repo, ['push', '-q', 'origin', 'master'])
    const found = await w.deps.worktrees.savedWork({
      repo,
      issue: issueNumber(issue),
      attempts: [{ attempt: 1, branch: `factory/${issueNumber(issue)}-1`, baseSha: null }],
      shipped: [],
    })
    expect(found).toEqual(ok(null))
  })

  test('a replay rebuilds the pinned column', async () => {
    const issue = await w.admitted()
    await worked(issue, false)
    await toMini(issue)
    await w.db.sql`UPDATE factory.issues SET pinned = NULL WHERE id = ${issue}`
    const pass = await passIssueRows(w.db.sql, { repair: true, kept: true })
    expect(pass.mismatches).toEqual([{ id: issue, columns: ['pinned'] }])
    const [row] = await w.db.sql`SELECT pinned FROM factory.issues WHERE id = ${issue}`
    expect(row?.pinned).toBe('mini')
  })

  test('a lead on the mini has nowhere to move, and the third lost host pins the Issue', async () => {
    const issue = await w.admitted()
    await worked(issue, false)
    const refused = await toMiniIssue(w.deps, issue, { attempt: 1, reason: 'docker', call: 'c2' })
    expect(refused).toMatchObject({ ok: false, error: { kind: 'filing_refused' } })

    for (const attempt of [1, 2, 3]) {
      if (attempt > 1) {
        await w.event(issue, `admitted:${attempt}`, { kind: 'admitted', payload: {}, actor: 'factory' })
      }
      await w.event(issue, `lost:${attempt}`, {
        kind: 'moved_host',
        payload: { attempt, why: 'host_lost', detail: 'silent' },
        actor: 'factory',
      })
      expect((await load(issue)).pinned).toBe(attempt === 3 ? 'mini' : undefined)
    }
    expect((await load(issue)).restarts).toBe(0)
  })
})
