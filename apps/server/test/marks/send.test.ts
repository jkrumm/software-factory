import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import type { TestCluster } from '@software-factory/tests/pg'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { HcTerminals } from '../../src/adapters/hc/terminals.ts'
import { claudeCode } from '../../src/adapters/programs/claude-code.ts'
import type { Terminals } from '../../src/domains/leads/ports.ts'
import { statePathOf, readState, withState } from '../../../../tests/scenarios/fakes/hc-state.ts'
import { marksSend } from '../../src/app/marks-send.ts'
import type { NewIssueInput } from '../../src/app/issue-new.ts'
import { composeUow } from '../../src/compose-store.ts'
import { postgresMarkStore } from '../../src/adapters/postgres/mark-store.ts'
import { markKey, stateOf } from '../../src/domains/marks/mark.ts'
import type { MarkStore, NewMark } from '../../src/domains/marks/ports.ts'
import { type FixedClock, fixedClock } from '../../src/kernel/clock.ts'
import { type IssueId, issueId, sequentialIds } from '../../src/kernel/ids.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../support/migrated-cluster.ts'

const REPO = 'software-factory'
const ORIGIN = 'https://example.com'
const T0 = new Date('2026-12-19T10:00:00Z')
const VIEWPORT = { width: 1800, height: 1200, dpr: 2 }
const MINUTE = 60_000

let db: TestCluster
let store: MarkStore
let clock: FixedClock
let filed: NewIssueInput[]
let typed: { terminal: string; text: string; force: boolean }[]
let typing: () => Result<'typed' | 'busy'>
/** set by a test that types through the real adapter */
let deliver: Terminals['type'] | undefined
let send: ReturnType<typeof marksSend>
let refusing: boolean

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error('expected a value')
  return value
}

beforeAll(async () => {
  db = await startMigratedCluster()
  store = postgresMarkStore(db.sql)
})
afterAll(async () => {
  await db.stop()
})

beforeEach(async () => {
  await resetMigrated(db.sql)
  clock = fixedClock(T0)
  filed = []
  typed = []
  typing = () => ok('typed')
  refusing = false
  deliver = undefined
  const issues = new Map<string, IssueId>()
  send = marksSend({
    uow: composeUow(db.sql),
    clock,
    ids: sequentialIds(),
    // the recording filer: a repeated key answers its Issue, as the real filing does
    file: async (input) => {
      if (refusing) return err({ kind: 'repo_outside_roots' })
      const before = issues.get(String(input.key))
      if (before) return ok({ issue: { id: before }, filed: false })
      const id = `issue_${issues.size + 1}` as IssueId
      await db.sql`INSERT INTO factory.issues (id, repo, state, version) VALUES (${id}, ${REPO}, 'queued', 1)`
      issues.set(String(input.key), id)
      filed.push(input)
      return ok({ issue: { id }, filed: true })
    },
    type: async (input) => {
      typed.push({ terminal: input.terminal, text: input.text, force: input.force })
      return deliver ? deliver(input) : typing()
    },
  })
})

const openSession = (pathname = '/') =>
  store.session({
    id: `marksession_${pathname}`,
    repo: REPO,
    origin: ORIGIN,
    pathname,
    url: `${ORIGIN}${pathname}`,
    at: T0,
  })

function draft(sessionId: string, comment: string, over: Partial<NewMark> = {}): NewMark {
  const elementPath = over.elementPath ?? `main > ${comment.replaceAll(' ', '-')}`
  return {
    key: markKey({ sessionId, clientAt: 1, elementPath, comment }),
    sessionId,
    comment,
    element: 'h1',
    elementPath,
    fullPath: null,
    reactComponents: ['Page'],
    sourceFile: null,
    sourceLoc: null,
    boundingBox: null,
    payload: {},
    reopens: null,
    at: T0,
    ...over,
  }
}

const submit = (pathname = '/') =>
  send.submit({ repo: REPO, url: `${ORIGIN}${pathname}`, origin: ORIGIN, pathname, viewport: VIEWPORT, author: 'host' })

async function draftsOn(pathname: string, ...comments: string[]) {
  const session = await openSession(pathname)
  return Promise.all(comments.map((comment) => store.add(draft(session.id, comment))))
}

const value = <T>(result: Result<T, unknown>): T => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result.error)}`)
  return result.value
}

describe('a Send with no hold', () => {
  test('three marks become one Issue with his words, the lead seat and the factory as its actor', async () => {
    const [one, two, three] = await draftsOn('/', 'make it smaller', 'make it bluer', 'move it left')
    const answer = value(await submit())
    expect(answer).toMatchObject({ marks: 3, routed: 'issue', issue: 1 })
    expect(filed).toHaveLength(1)
    const [input] = filed
    expect(input?.title.startsWith('Marks on /')).toBe(true)
    expect(input?.title.endsWith(' and 2 more')).toBe(true)
    expect(input).toMatchObject({ repo: REPO, seat: { role: 'lead' }, source: 'request', after: [], actor: 'factory' })
    expect(input?.facts?.why).toContain('make it bluer')
    for (const mark of [one, two, three]) {
      const stored = must(await store.get(must(mark).n))
      expect(stored).toMatchObject({ issueId: 'issue_1', holder: null, batch: answer.batch })
      expect(stateOf(stored)).toBe('sent')
      expect(stored.viewport).toEqual(VIEWPORT)
    }
  })

  test('the same submit twice files one Issue and answers the earlier batch', async () => {
    await draftsOn('/', 'make it smaller')
    const first = value(await submit())
    const again = value(await submit())
    expect(filed).toHaveLength(1)
    expect(again).toEqual({ batch: first.batch, marks: 0, routed: 'issue', issue: 1 })
  })

  test('a Send whose Issue was refused is routed again by the next Send', async () => {
    refusing = true
    const [mark] = await draftsOn('/', 'make it smaller')
    expect((await submit()).ok).toBe(false)
    expect(must(await store.get(must(mark).n))).toMatchObject({ issueId: null, holder: null })
    refusing = false
    // a repeat inside the first Send's own routing window waits: that Send may still be typing or filing
    expect(value(await submit())).toMatchObject({ marks: 0, routed: 'none' })
    clock.advance(2 * MINUTE)
    expect(value(await submit())).toMatchObject({ marks: 0, routed: 'issue', issue: 1 })
    expect(filed).toHaveLength(1)
    expect(must(await store.get(must(mark).n)).issueId).toBe(issueId(1))
  })

  test('a page with no sent mark answers no batch', async () => {
    expect(value(await submit('/empty'))).toEqual({ batch: null, marks: 0, routed: 'none', issue: null })
  })

  test('a probe is never routed', async () => {
    const [probe] = await draftsOn('/', '[probe] does the path work')
    const answer = value(await submit())
    expect(answer).toMatchObject({ marks: 1, routed: 'none', issue: null })
    expect(filed).toEqual([])
    expect(typed).toEqual([])
    expect(must(await store.get(must(probe).n))).toMatchObject({ issueId: null, holder: null })
  })

  test('a mark that reopens another quotes its old words and answer in the Issue', async () => {
    const [old] = await draftsOn('/', 'too tight')
    value(await submit())
    await store.dispose(must(old).n, { disposition: 'declined', note: 'the grid needs it', at: T0 })
    await store.close(must(old).n, T0)
    const session = await openSession('/')
    await store.add(draft(session.id, 'still too tight', { elementPath: 'main > again', reopens: must(old).n }))
    value(await submit())
    expect(filed[1]?.facts?.what).toContain(
      `reopens mark_${must(old).n}: he said "too tight"; answered declined: "the grid needs it"`,
    )
  })
})

describe('a Send with a hold', () => {
  test('one note is typed with force and no Issue is filed', async () => {
    await store.hold({ repo: REPO, terminal: 'terminal-1', at: T0 })
    const [one, two] = await draftsOn('/issues', 'make it smaller', 'make it bluer')
    const answer = value(await submit('/issues'))
    expect(answer).toMatchObject({ marks: 2, routed: 'holder', issue: null })
    expect(typed).toHaveLength(1)
    expect(typed[0]).toMatchObject({ terminal: 'terminal-1', force: true })
    expect(typed[0]?.text).toBe(
      `The owner sent 2 marks on /issues (batch ${answer.batch}). Read them: factory mark list --batch ${answer.batch}`,
    )
    expect(filed).toEqual([])
    for (const mark of [one, two])
      expect(must(await store.get(must(mark).n))).toMatchObject({ holder: 'terminal-1', issueId: null })
  })

  test('a session the owner started in a shell holds: the mark has a holder and no Issue', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'held-shell-'))
    try {
      const calls = join(dir, 'calls.jsonl')
      const fake = resolve(import.meta.dir, '../../../../tests/scenarios/fakes/hc.ts')
      writeFileSync(
        join(dir, 'hc'),
        `#!/bin/sh\nFACTORY_FAKE_LOG='${calls}' exec '${process.execPath}' '${fake}' "$@"\n`,
      )
      chmodSync(join(dir, 'hc'), 0o755)
      await withState(statePathOf(calls), (state) => {
        state.terminals.t14 = {
          address: 't14',
          labels: {},
          state: 'live',
          status: { state: 'idle', app: 'claude-code' },
          reported: true,
          turn: 1,
          exit_code: null,
          argv: ['/bin/zsh', '-l'],
          cwd: dir,
          env: {},
          name: 'plan',
          screen: '',
          sent: [],
        }
      })
      const hc = new HcTerminals({
        bin: join(dir, 'hc'),
        programs: [claudeCode({ accountsFile: join(dir, 'none.json'), home: dir })],
      })
      deliver = (input) => hc.type(input)
      await store.hold({ repo: REPO, terminal: 't14', at: T0 })
      const [mark] = await draftsOn('/imprint', 'make it smaller')
      expect(value(await submit('/imprint'))).toMatchObject({ routed: 'holder', issue: null })
      expect(must(await store.get(must(mark).n))).toMatchObject({ holder: 't14', issueId: null })
      expect(filed).toEqual([])
      expect(readState(statePathOf(calls)).terminals.t14?.sent).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('a terminal that is gone ends the hold and the Issue is filed', async () => {
    await store.hold({ repo: REPO, terminal: 'terminal-1', at: T0 })
    typing = () => err(portError('gone', 'terminal-1 has finished'))
    await draftsOn('/', 'make it smaller')
    expect(value(await submit())).toMatchObject({ routed: 'issue', issue: 1 })
    expect(await store.liveHold(REPO, T0)).toBeNull()
  })

  test('a failed call to the core answers gone too, and does not end a hold that lives', async () => {
    await store.hold({ repo: REPO, terminal: 'terminal-1', at: T0 })
    typing = () => err(portError('gone', 'hc did not answer'))
    await draftsOn('/', 'make it smaller')
    expect(value(await submit())).toMatchObject({ routed: 'issue', issue: 1 })
    expect(await store.liveHold(REPO, T0)).not.toBeNull()
  })

  test('a typing that fails files the Issue and keeps the hold', async () => {
    await store.hold({ repo: REPO, terminal: 'terminal-1', at: T0 })
    typing = () => err(portError('timeout', 'the core did not answer'))
    await draftsOn('/', 'make it smaller')
    expect(value(await submit())).toMatchObject({ routed: 'issue', issue: 1 })
    expect(await store.liveHold(REPO, T0)).not.toBeNull()
  })

  test('a busy terminal files the Issue', async () => {
    await store.hold({ repo: REPO, terminal: 'terminal-1', at: T0 })
    typing = () => ok('busy')
    await draftsOn('/', 'make it smaller')
    expect(value(await submit())).toMatchObject({ routed: 'issue', issue: 1 })
  })
})

describe('routeUnrouted', () => {
  test('a batch nothing took within 60 seconds is routed; a younger one waits', async () => {
    const [mark] = await draftsOn('/', 'make it smaller')
    const session = await openSession('/')
    await store.send(session.id, { batch: 'batch_lost', viewport: VIEWPORT, at: T0 })
    expect(value(await send.routeUnrouted())).toEqual({ batches: 0, failed: 0 })
    clock.advance(2 * MINUTE)
    expect(value(await send.routeUnrouted())).toEqual({ batches: 1, failed: 0 })
    expect(must(await store.get(must(mark).n)).issueId).toBe(issueId(1))
    expect(value(await send.routeUnrouted())).toEqual({ batches: 0, failed: 0 })
    expect(filed).toHaveLength(1)
  })

  test('a held mark whose hold was released unanswered is filed as an Issue', async () => {
    await store.hold({ repo: REPO, terminal: 'terminal-1', at: T0 })
    const [held, answered] = await draftsOn('/', 'make it smaller', 'make it bluer')
    const batch = must(value(await submit()).batch)
    await store.dispose(must(answered).n, { disposition: 'applied', note: 'Done', at: T0 })
    // the hold lives: nothing to do
    expect(value(await send.routeUnrouted())).toEqual({ batches: 0, failed: 0 })
    await store.release(REPO, clock.now())
    expect(value(await send.routeUnrouted())).toEqual({ batches: 1, failed: 0 })
    expect(filed).toHaveLength(1)
    expect(filed[0]?.facts?.why).toContain('make it smaller')
    expect(filed[0]?.facts?.why).not.toContain('make it bluer')
    expect(must(await store.get(must(held).n))).toMatchObject({ issueId: 'issue_1', holder: null, batch })
    expect(must(await store.get(must(answered).n))).toMatchObject({ issueId: null, holder: 'terminal-1' })
  })

  test('a hold that expired counts as ended', async () => {
    await store.hold({ repo: REPO, terminal: 'terminal-1', at: T0 })
    const [held] = await draftsOn('/', 'make it smaller')
    value(await submit())
    clock.advance(13 * 60 * MINUTE)
    expect(value(await send.routeUnrouted())).toEqual({ batches: 1, failed: 0 })
    expect(must(await store.get(must(held).n)).issueId).toBe(issueId(1))
  })
})

describe('refileMarks', () => {
  test('a mark of an Issue that ended unanswered is filed again once, then lost', async () => {
    const [mark] = await draftsOn('/', 'make it smaller')
    value(await submit())
    const n = must(mark).n

    expect(value(await send.refileMarks('issue_1' as IssueId))).toEqual({ refiled: 1, lost: 0 })
    expect(filed).toHaveLength(2)
    expect(filed[1]?.key).toContain('refile')
    expect(must(await store.get(n))).toMatchObject({ issueId: 'issue_2', refiled: 1, lostAt: null })

    // the second Issue ended unanswered too
    expect(value(await send.refileMarks('issue_2' as IssueId))).toEqual({ refiled: 0, lost: 1 })
    expect(filed).toHaveLength(2)
    expect(must(await store.get(n)).lostAt).not.toBeNull()

    // lost, it is not asked again
    expect(value(await send.refileMarks('issue_2' as IssueId))).toEqual({ refiled: 0, lost: 0 })
  })

  test('an applied mark comes back as sent; a deferred or closed one stays', async () => {
    const [applied, deferred, closed] = await draftsOn('/', 'one', 'two', 'three')
    value(await submit())
    await store.dispose(must(applied).n, { disposition: 'applied', note: 'Done', at: T0 })
    await store.dispose(must(deferred).n, { disposition: 'deferred', note: 'for the next sitting', at: T0 })
    await store.dispose(must(closed).n, { disposition: 'applied', note: 'Done', at: T0 })
    await store.close(must(closed).n, T0)
    expect(value(await send.refileMarks('issue_1' as IssueId))).toEqual({ refiled: 1, lost: 0 })
    expect(stateOf(must(await store.get(must(applied).n)))).toBe('sent')
    expect(must(await store.get(must(applied).n)).issueId).toBe(issueId(2))
    expect(must(await store.get(must(deferred).n))).toMatchObject({ disposition: 'deferred', issueId: 'issue_1' })
    expect(must(await store.get(must(closed).n)).issueId).toBe(issueId(1))
  })
})
