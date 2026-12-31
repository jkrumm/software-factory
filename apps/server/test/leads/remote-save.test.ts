import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { saveHookMain } from '../../../cli/src/hook-save.ts'
import { fileTranscriptTails } from '../../src/adapters/leads/transcripts.ts'
import { collectLead, leadCollector } from '../../src/app/lead-saves.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import { type IssueId, issueNumber } from '../../src/kernel/ids.ts'
import { LEAD_CONTAINER_PATHS } from '../../src/kernel/lead-layout.ts'
import { ok } from '../../src/kernel/result.ts'
import {
  base,
  bootRemoteWorld,
  deps,
  host,
  onHost,
  placed,
  repo,
  resetRemoteWorld,
  setDown,
  sh,
  start,
  stopRemoteWorld,
  w,
} from './remote-world.ts'

// What a lead on a lead host leaves on the mini at a turn end.

beforeAll(bootRemoteWorld)
afterAll(stopRemoteWorld)
beforeEach(resetRemoteWorld)

const LAST = 'The migration is written; the test is next.'
const SESSION_FILE = 'projects/-factory-work/session.jsonl'

/** An Issue with a lead on the host, whose clone holds one staged, one unstaged, one untracked and one ignored file. */
async function working() {
  const issue = await placed()
  expect(await start(issue)).toEqual(ok(undefined))
  const key = `${issueNumber(issue)}-1`
  const clone = onHost(`work/${key}`)
  writeFileSync(join(clone, 'staged.txt'), 'staged\n')
  sh(clone, 'git', 'add', 'staged.txt')
  writeFileSync(join(clone, '.gitignore'), '.claude/\nignored.txt\n')
  writeFileSync(join(clone, 'untracked.txt'), 'untracked\n')
  writeFileSync(join(clone, 'ignored.txt'), 'ignored\n')
  const transcript = onHost(SESSION_FILE)
  mkdirSync(join(transcript, '..'), { recursive: true })
  const said = (text: string) =>
    `${JSON.stringify({ type: 'assistant', timestamp: w.clock.now().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`
  const asked = `${JSON.stringify({ type: 'user', timestamp: w.clock.now().toISOString(), message: { role: 'user', content: 'go on' } })}\n`
  writeFileSync(transcript, asked + said(LAST))
  return { issue, key, clone }
}

/** The turn end, as the second Stop entry runs it in the container. */
async function turnEnd(issue: IssueId, clone: string): Promise<void> {
  const env = {
    ...process.env,
    HOME: host,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Owner Name',
    GIT_AUTHOR_EMAIL: 'owner@example.com',
    GIT_COMMITTER_NAME: 'Owner Name',
    GIT_COMMITTER_EMAIL: 'owner@example.com',
    FACTORY_SESSION: leadKey(issue, 1),
    FACTORY_LEAD_ACCOUNT: 'work',
    FACTORY_SPOOL_DIR: onHost(`spool/${issueNumber(issue)}-1`),
    FACTORY_SOCKET: join(base, 'no.sock'),
    CLAUDE_PROJECT_DIR: clone,
  }
  const input = { cwd: clone, transcript_path: `${LEAD_CONTAINER_PATHS.projects}/-factory-work/session.jsonl` }
  expect(await saveHookMain(env, async () => JSON.stringify(input))).toBe(0)
}

const mirrorTails = () => fileTranscriptTails({ projectsDirs: async () => [join(base, 'mirror')] })

const attemptOf = (issue: IssueId) => ({
  issueId: issue,
  attempt: 1,
  host: 'vps',
  repo: 'example',
  branch: `factory/${issueNumber(issue)}-1`,
})
const savedFacts = async (issue: IssueId) => {
  const facts = await w.deps.uow.run(async ({ leads }) => ok(await leads.hookFacts(leadKey(issue, 1))))
  if (!facts.ok) throw new Error(facts.error.detail)
  return facts.value.filter((fact) => fact.kind === 'saved')
}

describe('a turn end of a remote lead', () => {
  test('leaves the worktree on the mini, without the ignored file, and the clone as it was', async () => {
    const { issue, key, clone } = await working()
    const before = [sh(clone, 'git', 'status', '--porcelain'), sh(clone, 'git', 'rev-parse', 'HEAD')]
    await turnEnd(issue, clone)
    expect([sh(clone, 'git', 'status', '--porcelain'), sh(clone, 'git', 'rev-parse', 'HEAD')]).toEqual(before)

    const collector = leadCollector(() => deps, mirrorTails())
    await collector.saved(leadKey(issue, 1))
    expect(collector.lineOf(leadKey(issue, 1))).toEqual({ at: w.clock.now(), copiedAt: w.clock.now(), callOpen: false })
    const ref = `refs/factory/saves/${key}`
    expect(sh(repo, 'git', 'show', `${ref}:staged.txt`)).toBe('staged')
    expect(sh(repo, 'git', 'show', `${ref}:.gitignore`)).toBe('.claude/\nignored.txt')
    expect(sh(repo, 'git', 'show', `${ref}:untracked.txt`)).toBe('untracked')
    expect(sh(repo, 'git', 'ls-tree', '--name-only', ref).split('\n')).not.toContain('ignored.txt')

    const [fact] = await savedFacts(issue)
    const mirrored = join(base, 'mirror', key, '-factory-work', 'session.jsonl')
    expect(fact?.payload).toMatchObject({ transcriptPath: mirrored, sha: sh(repo, 'git', 'rev-parse', ref) })
    expect(await mirrorTails().lastWords(mirrored, 500)).toEqual(ok(LAST))
  })

  test('with the link down, the line and the ref arrive after it returns, once', async () => {
    const { issue, key, clone } = await working()
    setDown(true)
    await turnEnd(issue, clone)
    expect((await collectLead(deps, attemptOf(issue))).ok).toBe(false)
    expect(await savedFacts(issue)).toEqual([])
    // a line another session left in this spool is not this attempt's
    const spool = onHost(`spool/${key}/${leadKey(issue, 1)}.jsonl`)
    const other = { key: 'other', session: 'lead-999-1', kind: 'session_ended', at: w.clock.now().toISOString() }
    appendFileSync(spool, `${JSON.stringify(other)}\n`)
    // a link a lead planted among its transcripts is never followed
    symlinkSync(join(host, 'accounts/work/.credentials.json'), onHost('projects/-factory-work/planted.jsonl'))

    setDown(false)
    expect((await collectLead(deps, attemptOf(issue))).ok).toBe(true)
    expect((await collectLead(deps, attemptOf(issue))).ok).toBe(true)
    expect(await savedFacts(issue)).toHaveLength(1)
    const stored = await w.deps.uow.run(async ({ leads }) => ok(await leads.hookKeys(['lead-999-1'])))
    expect(stored.ok && stored.value.size).toBe(0)
    expect(sh(repo, 'git', 'show', `refs/factory/saves/${key}:untracked.txt`)).toBe('untracked')
    expect(existsSync(join(base, 'mirror', key, '-factory-work', 'planted.jsonl'))).toBe(false)
  })

  test('a checkout with a commit nobody pushed is kept, though the save sits on it', async () => {
    const { issue, clone } = await working()
    sh(clone, 'git', 'add', '-A')
    sh(clone, 'git', '-c', 'user.name=lead', '-c', 'user.email=lead@example.com', 'commit', '-qm', 'unpushed')
    await turnEnd(issue, clone)
    const removed = await deps.checkouts?.remove({ ...attemptOf(issue), repo, issue: issueNumber(issue) })
    expect(removed?.ok && removed.value).toMatchObject({ kept: expect.stringContaining('commit') })
    expect(existsSync(clone)).toBe(true)
  })

  test('a next attempt on a lead host starts with the save applied, uncommitted', async () => {
    const { issue, key, clone } = await working()
    await turnEnd(issue, clone)
    expect((await collectLead(deps, attemptOf(issue))).ok).toBe(true)
    const saved = await deps.worktrees.savedWork({
      repo,
      issue: issueNumber(issue),
      attempts: [
        { attempt: 1, branch: `factory/${issueNumber(issue)}-1`, baseSha: sh(repo, 'git', 'rev-parse', 'origin/main') },
      ],
      shipped: [],
    })
    if (!saved.ok || !saved.value?.save) throw new Error('no save')
    const next = { host: 'vps', repo, issue: issueNumber(issue), attempt: 2, branch: `factory/${issueNumber(issue)}-2` }
    const opened = await deps.checkouts?.open({ ...next, start: saved.value.tip, save: saved.value.save })
    expect(opened?.ok).toBe(true)
    const again = onHost(`work/${issueNumber(issue)}-2`)
    expect(readFileSync(join(again, 'staged.txt'), 'utf8')).toBe('staged\n')
    expect(readFileSync(join(again, 'untracked.txt'), 'utf8')).toBe('untracked\n')
    expect(sh(again, 'git', 'rev-parse', 'HEAD')).toBe(saved.value.tip)
    expect(sh(again, 'git', 'status', '--porcelain')).toContain('untracked.txt')

    // the save in the out repo is no work of its own that would keep the first clone
    sh(clone, 'git', 'reset', '-q', '--hard')
    sh(clone, 'git', 'clean', '-qfdx')
    const first = { ...next, attempt: 1, branch: `factory/${issueNumber(issue)}-1` }
    const removed = await deps.checkouts?.remove(first)
    expect(removed?.ok && removed.value).toMatchObject({ removed: true })
    expect(existsSync(clone)).toBe(false)
    expect(key).toBe(`${issueNumber(issue)}-1`)
  })
})
