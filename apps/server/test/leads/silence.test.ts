import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { saveHookMain } from '../../../cli/src/hook-save.ts'
import { collectLead } from '../../src/app/lead-saves.ts'
import type { LeadDeps } from '../../src/app/leads.ts'
import { finalizeLead } from '../../src/app/leads-finalize.ts'
import { followLeads } from '../../src/app/leads-follow.ts'
import { collectOutlived, endSilentHosts, hostSilence } from '../../src/app/leads-silence.ts'
import { loadIssue } from '../../src/app/leads.ts'
import { leadKey } from '../../src/domains/leads/names.ts'
import { finalize } from '../../src/domains/work/effects.ts'
import { postgresLeadStore } from '../../src/adapters/leads/store.ts'
import { readMachines } from '../../src/read/machines.ts'
import { type IssueId, issueNumber } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import {
  base,
  bootRemoteWorld,
  container,
  deps,
  host,
  links,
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

// A cut link is not a lost lead until its host has been silent past its allowance.

beforeAll(bootRemoteWorld)
afterAll(stopRemoteWorld)

let online: boolean | null = true
let landing = false
let closes: string[] = []
let silent: LeadDeps

beforeEach(async () => {
  await resetRemoteWorld()
  online = true
  landing = false
  closes = []
  const terminals = Object.create(deps.terminals) as LeadDeps['terminals']
  terminals.close = (key, on) => {
    return deps.terminals.close(key, on).then((done) => {
      if (on) closes.push(key)
      return done
    })
  }
  silent = {
    ...deps,
    terminals,
    silence: hostSilence({
      links,
      silenceMinutesOf: () => 20,
      online: async () => online,
      requestRuns: async () => landing,
    }),
  }
})

/** A clone on the host with one new file, and the turn end that saves it in the host's out repo. */
async function save(issue: IssueId, file: string): Promise<void> {
  const key = `${issueNumber(issue)}-1`
  const clone = onHost(`work/${key}`)
  writeFileSync(join(clone, file), `${file}\n`)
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
    FACTORY_SPOOL_DIR: onHost(`spool/${key}`),
    FACTORY_SOCKET: join(base, 'no.sock'),
    CLAUDE_PROJECT_DIR: clone,
  }
  expect(await saveHookMain(env, async () => JSON.stringify({ cwd: clone }))).toBe(0)
}

/** An Issue at work on the host, its first save on the mini and its container running. */
async function working(): Promise<{ issue: IssueId; key: string }> {
  const issue = await placed()
  expect(await start(issue)).toEqual(ok(undefined))
  const key = `${issueNumber(issue)}-1`
  mkdirSync(join(host, 'containers'), { recursive: true })
  writeFileSync(container(key), '')
  await save(issue, 'first.txt')
  const collected = await collectLead(deps, {
    issueId: issue,
    attempt: 1,
    host: 'vps',
    repo: 'example',
    branch: `factory/${key}`,
  })
  expect(collected.ok).toBe(true)
  return { issue, key }
}

const issueOf = async (issue: IssueId) => {
  const loaded = await w.deps.uow.run(async ({ work }) => ok(await loadIssue(work, issue)))
  if (!loaded.ok || !loaded.value) throw new Error('no issue')
  return loaded.value
}
const notes = async (issue: IssueId) =>
  (await issueOf(issue)).history.filter(
    (record) => record.kind === 'noted' && JSON.stringify(record.payload).includes('refs/factory/late/'),
  )
const minutes = (count: number) => w.clock.advance(count * 60_000)
const hcCalls = () => readFileSync(join(base, 'calls.jsonl'), 'utf8')
const finalizeFirst = (issue: IssueId) => {
  const effect = finalize(issue, 1)
  if (effect.kind !== 'finalize') throw new Error('not a finalize')
  return finalizeLead(silent, { ...effect, issueId: issue })
}
/** The seats the host's machine and the program's lead count hold, as the machines read and a new start read them. */
async function seats() {
  const takes = { atMost: 2, projects: [], accounts: [], seats: null, silenceMinutes: 20 }
  const vps = { name: 'vps', kind: 'server' as const, answer: null, memoryPressureLine: 5, leads: takes, link: null }
  const { machines } = await readMachines(w.db.sql, {
    now: w.clock.now(),
    mini: { load: 1, loadCeiling: 12, slots: 3 },
    hosts: [vps],
  })
  const counted = await w.db.sql.begin((tx) =>
    postgresLeadStore(tx).runningOn('claude', { issue: 'issue_0' as never, attempt: 0 }),
  )
  return { host: machines[1]?.leadSeats?.running, issues: machines[1]?.leads?.issues, counted }
}
const outOf = (key: string) => onHost(`out/${key}.git`)

describe('a silent lead host', () => {
  test('changes nothing before the allowance, then queues the Issue and collects what comes back', async () => {
    const { issue, key } = await working()
    const saved = sh(repo, 'git', 'rev-parse', `refs/factory/saves/${key}`)
    setDown(true)

    const before = await issueOf(issue)
    const calls = hcCalls()
    minutes(19)
    expect(await endSilentHosts(silent)).toBe(0)
    expect(await followLeads(silent)).toBe(0)
    expect((await issueOf(issue)).issue).toEqual(before.issue)
    // nothing was asked about the lead: no call names it or its terminal on the host
    const since = hcCalls().slice(calls.length)
    expect(since).not.toContain('vps/')
    expect(since).not.toContain(key)

    await w.db.sql`UPDATE factory.lead_attempts SET program = 'claude' WHERE issue_id = ${issue}`
    expect(await seats()).toEqual({ host: 1, issues: [issue], counted: 1 })
    minutes(2)
    expect(await endSilentHosts(silent)).toBe(1)
    const moved = (await issueOf(issue)).issue
    expect([moved.state, moved.restarts]).toEqual(['queued', 0])
    // queued, its attempt not finalized yet: it holds no seat of the host it left
    expect(await seats()).toEqual({ host: 0, issues: [], counted: 0 })
    expect(await finalizeFirst(issue)).toEqual(ok(undefined))
    expect(await endSilentHosts(silent)).toBe(0)

    // the host was up all along for itself: its lead saved more
    await save(issue, 'second.txt')
    await collectOutlived(silent)
    expect(closes).toEqual([])

    setDown(false)
    await collectOutlived(silent)
    const late = sh(repo, 'git', 'rev-parse', `refs/factory/late/${key}`)
    expect(late).toBe(sh(outOf(key), 'git', 'rev-parse', `refs/factory/saves/${key}`))
    expect(late).not.toBe(saved)
    expect(sh(repo, 'git', 'rev-parse', `refs/factory/saves/${key}`)).toBe(saved)
    expect(await notes(issue)).toHaveLength(1)
    expect(existsSync(container(key))).toBe(false)

    const after = await issueOf(issue)
    await collectOutlived(silent)
    expect((await issueOf(issue)).history).toHaveLength(after.history.length)
    expect(closes).toEqual([leadKey(issue, 1)])
  })

  test('the clock does not run while the mini is offline, and a running land holds the attempt', async () => {
    const { issue } = await working()
    setDown(true)
    online = false
    expect(await endSilentHosts(silent)).toBe(0)
    minutes(60)
    expect(await endSilentHosts(silent)).toBe(0)
    online = true
    minutes(19)
    expect(await endSilentHosts(silent)).toBe(0)
    landing = true
    minutes(2)
    expect(await endSilentHosts(silent)).toBe(0)
    expect((await issueOf(issue)).issue.state).toBe('working')
    landing = false
    expect(await endSilentHosts(silent)).toBe(1)
  })
})
