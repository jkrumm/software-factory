import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { PageList } from '@software-factory/contract'
import { type TestCluster } from '@software-factory/tests/pg'
import { fakeAgw } from './support/agw.ts'
import { resetMigrated, startMigratedCluster } from './support/migrated-cluster.ts'
import { fileBlobStore } from '../src/adapters/blobs/filesystem.ts'
import { postgresCheckpointStore } from '../src/adapters/postgres/checkpoint-store.ts'
import { postgresErrandStore } from '../src/adapters/postgres/errand-store.ts'
import { postgresLaterStore } from '../src/adapters/postgres/later-store.ts'
import { postgresUnitOfWork } from '../src/adapters/postgres/unit-of-work.ts'
import { postgresWorkStore } from '../src/adapters/postgres/work-store.ts'
import { type AwayLetterDeps, type AwayLetterSources, readAwayLetter } from '../src/app/away-letter.ts'
import { askDecision, raiseErrand } from '../src/app/checkpoints.ts'
import { type CheckpointLoopDeps } from '../src/app/checkpoints-loop.ts'
import { type PageDeps, runCheckpointPass, sendDuePages } from '../src/app/checkpoints-pages.ts'
import { fileIssue, recordIssueEvent } from '../src/app/issues.ts'
import { type LetterDeps, letterPass } from '../src/app/loops/letter.ts'
import type { Away } from '../src/domains/capacity/away.ts'
import { type AwayLetterFacts, awayLetterOf, type LetterParked } from '../src/domains/capacity/away-letter.ts'
import type { AnyIssueEvent } from '../src/domains/work/events.ts'
import { type FixedClock, fixedClock } from '../src/kernel/clock.ts'
import { type IssueId, issueNumber, sequentialIds } from '../src/kernel/ids.ts'
import { key } from '../src/kernel/keys.ts'
import { err, ok, portError, type Result } from '../src/kernel/result.ts'

/**
 * The away letter (plan row pg-away-letter): one text each morning, at most ten lines, built in code from the facts and sent
 * through the page queue while the owner's record is active. Real Postgres, the test clock, the real page queue.
 */
const HOUR = 3_600_000
const DAY = 24 * HOUR
const at = (iso: string): Date => new Date(iso)

const facts = (patch: Partial<AwayLetterFacts> = {}): AwayLetterFacts => ({
  now: at('2026-12-10T07:30:00Z'),
  shipped: { last24h: 4, medianDay: 3, ready: 2, queued: 5 },
  parked: [],
  defaults: [],
  errands: [],
  logins: [],
  incidents: [],
  credit: null,
  drains: [],
  ...patch,
})

describe('the letter text', () => {
  test('all sections empty gives the first line only', () => {
    expect(awayLetterOf(facts())).toBe('Shipped 4 in 24 h, median day 3; 2 ready, 5 queued')
    expect(awayLetterOf(facts({ shipped: null }))).toBe('Shipped: could not be read')
  })

  test('every section is its facts, in the fixed order', () => {
    const parked: LetterParked[] = [
      { class: 'Errand', issue: 3, ageMinutes: 90 },
      { class: 'Decision', issue: 1, ageMinutes: 3 * 24 * 60 },
      { class: 'gate', issue: 2, ageMinutes: 300 },
      { class: 'gate', issue: 4, ageMinutes: 20 },
    ]
    const text = awayLetterOf(
      facts({
        parked,
        defaults: [{ issue: 9, decision: 'decision_9', answer: 'compact', ageMinutes: 120 }],
        errands: [{ issue: 3, summary: 'Release it', ageMinutes: 90 }],
        logins: [
          { id: 'acct-late', endsAt: at('2027-01-30T00:00:00Z') },
          { id: 'acct-soon', endsAt: at('2026-12-16T07:30:00Z') },
          { id: 'acct-gone', endsAt: at('2026-12-01T00:00:00Z') },
        ],
        incidents: [{ issue: 77, repo: 'example', ended: 'closed healed' }],
        credit: { capUsd: 50, spentUsd: 12.5 },
        drains: [
          { project: 'software-factory', reason: 'away until 2026-12-23' },
          { project: 'work-repo', reason: 'away until 2026-12-23' },
        ],
      }),
    )
    expect(text.split('\n')).toEqual([
      'Shipped 4 in 24 h, median day 3; 2 ready, 5 queued',
      'Parked since yesterday: 0 Decisions, 2 gates, 1 Errand; oldest: Issue 1 Decision 3 d, Issue 2 gate 5 h, Issue 3 Errand 1 h',
      'Default taken: Issue 9, 2 h ago. Change: factory decision change decision_9 "<option>". Holds "compact"',
      'Errands for your hands: Issue 3 (1 h): Release it',
      'Logins ending within 14 days: acct-gone expired, acct-soon in 6 d',
      'Incident: Issue 77 (example), closed healed',
      'Credit: $12.50 of $50 used',
      'Drains held: software-factory, work-repo (away until 2026-12-23)',
    ])
  })

  test('is never more than ten lines of 160 characters', () => {
    const defaults = Array.from({ length: 8 }, (_, n) => ({
      issue: n + 1,
      decision: `decision_${n + 1}`,
      answer: 'x'.repeat(300),
      ageMinutes: 5,
    }))
    const incidents = Array.from({ length: 6 }, (_, n) => ({ issue: 100 + n, repo: 'r', ended: 'still open' }))
    const text = awayLetterOf(
      facts({
        defaults,
        incidents,
        parked: [{ class: 'Decision', issue: 1, ageMinutes: 10 }],
        errands: [{ issue: 1, summary: 'y'.repeat(300), ageMinutes: 5 }],
        logins: [{ id: 'a', endsAt: at('2026-12-11T00:00:00Z') }],
        credit: { capUsd: 5, spentUsd: null },
        drains: [{ project: 'p', reason: null }],
      }),
    )
    const lines = text.split('\n')
    expect(lines).toHaveLength(10)
    expect(lines.every((line) => line.length <= 160)).toBe(true)
    expect(lines.at(-1)).toMatch(/^\+\d+ more lines/)
  })
})

let db: TestCluster
let blobDir: string

beforeAll(async () => {
  db = await startMigratedCluster()
  blobDir = await mkdtemp('/tmp/factory-blobs-')
})
afterAll(async () => {
  await db.stop()
  await rm(blobDir, { recursive: true, force: true })
})

const clock: FixedClock = fixedClock('2026-12-09T06:00:00Z')
let deps: CheckpointLoopDeps & PageDeps & AwayLetterDeps
let record: Away | null
let sent: { key: string; kind: string; body: string; title: string }[]
let failSends: number
let seed: Required<Pick<AwayLetterFacts, 'shipped' | 'logins' | 'incidents' | 'credit' | 'drains'>>

const awayFrom = (from: Date, days: number, patch: Partial<Away> = {}): Away => ({
  from,
  until: new Date(from.getTime() + days * DAY),
  reach: 'letter',
  workRepos: 'park',
  freeze: [],
  creditCapUsd: null,
  creditBaselineUsd: null,
  signed: [],
  letterTz: 'UTC',
  setBy: 'owner',
  setAt: from,
  reason: null,
  endedAt: null,
  endedBy: null,
  ...patch,
})

const sources: AwayLetterSources = {
  shipped: async () => {
    if (seed.shipped === null) throw new Error('unread')
    return seed.shipped
  },
  logins: async () => seed.logins,
  incidents: async () => seed.incidents,
  credit: async () => seed.credit,
  drains: async () => seed.drains,
}

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock.set(at('2026-12-09T06:00:00Z'))
  record = awayFrom(at('2026-12-09T05:00:00Z'), 14)
  sent = []
  failSends = 0
  seed = {
    shipped: { last24h: 4, medianDay: 3, ready: 2, queued: 5 },
    logins: [{ id: 'acct-a', endsAt: at('2026-12-16T07:30:00Z') }],
    incidents: [{ issue: 77, repo: 'example', ended: 'closed healed' }],
    credit: { capUsd: 50, spentUsd: 12.5 },
    drains: [{ project: 'software-factory', reason: 'away until 2026-12-23' }],
  }
  const uow = postgresUnitOfWork(db.sql, (tx) => ({
    work: postgresWorkStore(tx),
    checkpoints: postgresCheckpointStore(tx),
    errands: postgresErrandStore(tx),
    later: postgresLaterStore(tx),
  }))
  deps = {
    uow,
    clock,
    ids: sequentialIds(),
    blobs: fileBlobStore(blobDir),
    consoleUrl: 'https://console.example.test',
    checks: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    commands: { run: async () => ({ exit: 0, timedOut: false, output: '' }) },
    agw: fakeAgw({ errandScreen: () => Promise.resolve(ok({ verdict: 'pass', reason: 'a person must approve it' })) }),
    recheckAfterMs: 0,
    notifier: {
      send: (page) => {
        if (failSends > 0) {
          failSends--
          return Promise.resolve(err(portError('gone', 'ntfy is down')))
        }
        sent.push({ key: page.key, kind: page.kind, body: page.body, title: page.title })
        return Promise.resolve(ok(undefined))
      },
    },
    awayRead: async () => record,
    letter: sources,
  }
})

const value = <T, E>(result: Result<T, E>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

async function workingIssue(): Promise<IssueId> {
  const filed = value(
    await fileIssue(deps, {
      key: key('filed', deps.ids.next('signal')),
      event: {
        kind: 'filed',
        payload: { repo: 'example', title: 'the probe fails', kind: 'bug', origin: 'you' },
        actor: 'factory',
      },
    }),
  )
  const id = filed.issue.id
  const step = async (name: string, event: AnyIssueEvent) =>
    value(await recordIssueEvent(deps, { issueId: id, key: key('test', id, name), event }))
  await step('settled', { kind: 'settled', payload: {}, actor: 'factory' })
  await step('admitted', { kind: 'admitted', payload: {}, actor: 'factory' })
  await step('lead_started', { kind: 'lead_started', payload: { attempt: 1, terminal: 't1' }, actor: 'factory' })
  return id
}

const FORM = {
  class: 'look',
  whyYours: 'What he sees on the page is his taste.',
  question: 'Which header does the page get?',
  recommendation: 'compact',
  checked: 'Built both and looked at them.',
  options: [
    { label: 'compact', leadsTo: 'one line header', reversible: true, cost: 'a day to change' },
    { label: 'wide', leadsTo: 'two line header', reversible: true, cost: 'a day to change' },
  ],
  noAnswer: { consequence: 'The lead keeps the old header.' },
}

const ask = async (issueId: IssueId, patch: Record<string, unknown> = {}) => {
  // a look can no longer be asked: seed one as a spend Decision, then store it as the look an earlier lead raised
  const { class: wanted = 'look', ...rest } = patch
  const asked = value(
    await askDecision(deps, {
      issueId,
      attempt: 1,
      hold: 'held',
      form: { ...FORM, ...rest, class: wanted === 'look' ? 'spend' : wanted },
    }),
  )
  if (asked.decision === null) throw new Error(`expected a Decision, got: ${asked.say}`)
  if (wanted === 'look') await db.sql`UPDATE factory.decisions SET class = 'look' WHERE id = ${asked.decision.id}`
  return asked.decision
}

const letterPages = async () =>
  (await db.sql`SELECT key, kind, issue_id, sent_at FROM factory.checkpoint_pages WHERE kind = 'letter' ORDER BY key`) as {
    key: string
    kind: string
    issue_id: string | null
    sent_at: Date | null
  }[]

/** What waits on the morning of 10 December: a look Decision he did not answer for a day, a spend Decision and an Errand. */
async function seedWaits() {
  const look = await workingIssue()
  const lookDecision = await ask(look)
  clock.set(at('2026-12-10T04:00:00Z'))
  const spend = await workingIssue()
  await ask(spend, { class: 'spend' })
  clock.set(at('2026-12-10T05:00:00Z'))
  const errand = await workingIssue()
  value(
    await raiseErrand(deps, {
      issueId: errand,
      attempt: 1,
      raw: {
        summary: 'Release it',
        need: 'hands',
        tried: 'looked for a route: none',
        cmd: 'make -C ~/gate deploy-release SHA=1',
      },
    }),
  )
  value(await runCheckpointPass(deps))
  return {
    look: issueNumber(look),
    lookDecision: lookDecision.id,
    spend: issueNumber(spend),
    errand: issueNumber(errand),
  }
}

describe('the letter through the page queue', () => {
  test('is one letter a morning for three mornings, each section equal to the seeded state', async () => {
    const issues = await seedWaits()

    // before 07:00 in the record's zone nothing is planned
    clock.set(at('2026-12-10T06:00:00Z'))
    value(await runCheckpointPass(deps))
    expect(sent).toEqual([])

    clock.set(at('2026-12-10T07:30:00Z'))
    const first = value(await runCheckpointPass(deps))
    expect(first.pages.sent).toEqual(['page:letter:2026-12-10'])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ kind: 'letter', title: 'Factory away 2026-12-10' })
    expect(sent[0]?.body.split('\n')).toEqual([
      'Shipped 4 in 24 h, median day 3; 2 ready, 5 queued',
      `Parked since yesterday: 1 Decision, 0 gates, 1 Errand; oldest: Issue ${issues.spend} Decision 3 h, Issue ${issues.errand} Errand 2 h`,
      `Default taken: Issue ${issues.look}, 1 h ago. Change: factory decision change ${issues.lookDecision} "<option>". Holds "compact"`,
      `Errands for your hands: Issue ${issues.errand} (2 h): Release it`,
      'Logins ending within 14 days: acct-a in 6 d',
      'Incident: Issue 77 (example), closed healed',
      'Credit: $12.50 of $50 used',
      'Drains held: software-factory (away until 2026-12-23)',
    ])

    // the same morning again: never twice
    clock.set(at('2026-12-10T09:00:00Z'))
    value(await runCheckpointPass(deps))
    expect(sent).toHaveLength(1)

    // the second morning: the default is a day old, nothing else changed; empty seeded sections are left out
    seed = {
      ...seed,
      logins: [],
      incidents: [],
      credit: null,
      drains: [],
      shipped: { last24h: 0, medianDay: 2, ready: 0, queued: 1 },
    }
    clock.set(at('2026-12-11T07:30:00Z'))
    value(await runCheckpointPass(deps))
    expect(sent).toHaveLength(2)
    expect(sent[1]?.body.split('\n')).toEqual([
      'Shipped 0 in 24 h, median day 2; 0 ready, 1 queued',
      `Parked since yesterday: 0 Decisions, 0 gates, 0 Errands; oldest: Issue ${issues.spend} Decision 1 d, Issue ${issues.errand} Errand 1 d`,
      `Errands for your hands: Issue ${issues.errand} (1 d): Release it`,
    ])

    // the third morning: a source that cannot be read costs its section, not the letter
    seed = { ...seed, shipped: null }
    clock.set(at('2026-12-12T07:30:00Z'))
    value(await runCheckpointPass(deps))
    expect(sent).toHaveLength(3)
    expect(sent[2]?.body.split('\n')[0]).toBe('Shipped: could not be read')
    expect(sent.map((letter) => letter.key)).toEqual([
      'page:letter:2026-12-10',
      'page:letter:2026-12-11',
      'page:letter:2026-12-12',
    ])
    expect((await letterPages()).every((page) => page.issue_id === null && page.sent_at !== null)).toBe(true)
  })

  test('with reach none sends nothing and plans nothing', async () => {
    record = awayFrom(at('2026-12-09T05:00:00Z'), 14, { reach: 'none' })
    clock.set(at('2026-12-10T07:30:00Z'))
    value(await runCheckpointPass(deps))
    expect(sent).toEqual([])
    expect(await letterPages()).toEqual([])
  })

  test('sends nothing when he is not away', async () => {
    record = null
    clock.set(at('2026-12-10T07:30:00Z'))
    value(await runCheckpointPass(deps))
    record = awayFrom(at('2026-12-20T05:00:00Z'), 5)
    value(await runCheckpointPass(deps))
    expect(sent).toEqual([])
    expect(await letterPages()).toEqual([])
  })

  test('a failed send is retried with the same words and never doubled', async () => {
    clock.set(at('2026-12-10T07:30:00Z'))
    failSends = 1
    const failed = value(await sendDuePages(deps))
    expect(failed.sent).toEqual([])
    expect(failed.failed).toEqual([{ key: 'page:letter:2026-12-10', error: 'gone: ntfy is down' }])
    expect((await letterPages()).map((page) => page.sent_at)).toEqual([null])

    // inside the backoff nothing goes; after it the page goes once
    seed = { ...seed, credit: { capUsd: 50, spentUsd: 40 } }
    clock.advance(10_000)
    expect(value(await sendDuePages(deps)).sent).toEqual([])
    clock.advance(60_000)
    expect(value(await sendDuePages(deps)).sent).toEqual(['page:letter:2026-12-10'])
    expect(sent).toHaveLength(1)
    // the words are the ones built at 07:30, not the later seed
    expect(sent[0]?.body).toContain('Credit: $12.50 of $50 used')
    clock.advance(HOUR)
    expect(value(await sendDuePages(deps)).sent).toEqual([])
    expect(sent).toHaveLength(1)
  })

  test('a shipped read that fails costs its line, not the letter', async () => {
    deps = { ...deps, letter: { ...sources, shipped: async () => Promise.reject(new Error('x')) } }
    clock.set(at('2026-12-10T07:30:00Z'))
    // the shipped read failing costs its line, the letter still goes
    expect(value(await sendDuePages(deps)).sent).toEqual(['page:letter:2026-12-10'])
    expect(sent[0]?.body.split('\n')[0]).toBe('Shipped: could not be read')
  })
})

describe('the preview and the log', () => {
  test('the preview sends nothing and plans nothing, a kept letter reads from the log', async () => {
    clock.set(at('2026-12-10T07:30:00Z'))
    const preview = value(await readAwayLetter(deps, { date: undefined }))
    expect(preview).toMatchObject({ day: '2026-12-10', source: 'preview', status: 'preview', sentAt: null })
    expect(preview?.text.split('\n')[0]).toBe('Shipped 4 in 24 h, median day 3; 2 ready, 5 queued')
    expect(sent).toEqual([])
    expect(await letterPages()).toEqual([])

    value(await sendDuePages(deps))
    clock.set(at('2026-12-11T09:00:00Z'))
    const log = value(await readAwayLetter(deps, { date: '2026-12-10' }))
    expect(log).toMatchObject({ day: '2026-12-10', source: 'log', status: 'sent', text: sent[0]?.body })
    expect(log?.sentAt).toEqual(at('2026-12-10T07:30:00Z'))
    // another past day has none, a bad date is refused
    expect(value(await readAwayLetter(deps, { date: '2026-12-09' }))).toBeNull()
    const bad = await readAwayLetter(deps, { date: 'yesterday' })
    expect(bad).toMatchObject({ ok: false, error: { kind: 'refused' } })
  })
})

describe('the page list', () => {
  test('holds a letter page: GET /v1/pages parses it', async () => {
    clock.set(at('2026-12-10T07:30:00Z'))
    value(await sendDuePages(deps))
    const pages = value(await deps.uow.run(async ({ checkpoints }) => ok(await checkpoints.pages(50))))
    const view = pages.map((page) => ({
      key: page.key,
      kind: page.kind,
      checkpoint: page.checkpoint,
      issueId: page.issueId,
      title: page.title,
      body: page.body,
      link: page.link,
      plannedAt: page.plannedAt.toISOString(),
      attempts: page.attempts,
      sentAt: page.sentAt?.toISOString() ?? null,
      error: page.error,
      status: page.status,
    }))
    expect(PageList.parse({ pages: view }).pages).toMatchObject([{ kind: 'letter', issueId: '', status: 'sent' }])
  })
})

describe('the daily letter while he is away', () => {
  test('is not sent: the away letter is the only text', async () => {
    const calls: string[] = []
    const base = {
      clock: fixedClock(new Date(2026, 11, 10, 12, 0)),
      awayActive: async () => true,
      notifier: {
        send: () => {
          calls.push('sent')
          return Promise.resolve(ok(undefined))
        },
      },
    } as unknown as LetterDeps
    expect(value(await letterPass(base))).toEqual({ outcome: 'away' })
    expect(calls).toEqual([])
  })
})
