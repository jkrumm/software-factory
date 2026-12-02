import { expect, test } from 'bun:test'
import type { ScreenAnswer } from '@software-factory/contract'
import { screenKey, screenPass, screenSummary, type ScreenPass } from '../../src/app/loops/screen.ts'
import type { IntakeStore, SignalRow } from '../../src/domains/intake/ports.ts'
import {
  checkScreen,
  NOT_SCREENED,
  OUTSIDE_STEER,
  screenBackoffMs,
  screenRequest,
} from '../../src/domains/intake/screen.ts'
import { err, ok, type Result } from '../../src/kernel/result.ts'
import { fakeAgw } from '../support/agw.ts'

const answer = (over: Partial<ScreenAnswer>): ScreenAnswer => ({
  verdict: 'leave',
  reason: 'because',
  repo: null,
  duplicateOf: null,
  recommendation: null,
  ...over,
})
const shown = { signalRepo: 'app', openIssues: [{ id: 'issue_1' }], repoKnown: true }

test('promote: the signal’s own repo or the one named; an unknown or missing repo is dismissed with the reason', () => {
  expect(checkScreen(shown, answer({ verdict: 'promote' }))).toEqual({ action: 'promote', repo: 'app' })
  expect(checkScreen({ ...shown, signalRepo: null }, answer({ verdict: 'promote', repo: 'shop' }))).toEqual({
    action: 'promote',
    repo: 'shop',
  })
  expect(
    checkScreen({ ...shown, signalRepo: null, repoKnown: false }, answer({ verdict: 'promote', repo: 'moon' })),
  ).toMatchObject({ action: 'dismiss', reason: expect.stringContaining('screen named an unknown repo') })
  expect(checkScreen({ ...shown, signalRepo: null }, answer({ verdict: 'promote' }))).toMatchObject({
    action: 'dismiss',
    reason: expect.stringContaining('no repo'),
  })
})

test('dismiss: a duplicate of a shown open Issue joins it; one it was not shown, or no reason, is looked into by a lead', () => {
  expect(checkScreen(shown, answer({ verdict: 'dismiss', reason: 'spam' }))).toEqual({
    action: 'dismiss',
    reason: 'spam',
  })
  expect(checkScreen(shown, answer({ verdict: 'dismiss', reason: 'same', duplicateOf: 'issue_1' }))).toEqual({
    action: 'join',
    issue: 'issue_1',
    reason: 'same',
  })
  expect(checkScreen(shown, answer({ verdict: 'dismiss', reason: 'same', duplicateOf: 'issue_9' }))).toMatchObject({
    action: 'promote',
    repo: 'app',
    steer: expect.stringContaining('issue_9'),
  })
  expect(checkScreen(shown, answer({ verdict: 'dismiss', reason: '   ' }))).toMatchObject({
    action: 'promote',
    steer: expect.stringContaining('without a reason'),
  })
})

test('leave decides at the first look: a known project files it with the recommendation as the steer, none dismisses with the reason', () => {
  const left = checkScreen(shown, answer({ reason: 'unclear', recommendation: 'ask them' }))
  expect(left).toEqual({ action: 'promote', repo: 'app', steer: expect.stringContaining('ask them') })
  expect(left).toMatchObject({ steer: expect.stringContaining(OUTSIDE_STEER) })
  expect(checkScreen(shown, answer({ reason: 'unclear' }))).toMatchObject({
    action: 'promote',
    steer: expect.stringContaining('unclear'),
  })
  expect(checkScreen({ ...shown, repoKnown: false }, answer({ reason: 'unclear' }))).toEqual({
    action: 'dismiss',
    reason: 'no known project to file it in; the screen said: unclear',
  })
  expect(checkScreen({ ...shown, signalRepo: null }, answer({ reason: 'unclear' }))).toMatchObject({
    action: 'dismiss',
  })
})

test('a failed call waits 10 minutes, doubling, at most 6 hours', () => {
  const minutes = [0, 1, 2, 3, 4, 5, 6].map((n) => screenBackoffMs(n) / 60_000)
  expect(minutes).toEqual([10, 20, 40, 80, 160, 320, 360])
})

const row = (over: Partial<SignalRow> = {}): SignalRow => ({
  id: 'signal_1',
  key: null,
  received: {
    signal: {
      source: 'feedback:app',
      kind: 'feedback',
      origin: 'feedback',
      trust: 'outside',
      repo: 'app',
      fingerprint: 'fp',
      title: 'Title token=abcdef123456',
      text: 'text',
      link: null,
      madeBy: null,
      probe: false,
    },
    alert: null,
  },
  receivedAt: new Date('2026-11-08T10:00:00Z'),
  state: 'held',
  issueId: null,
  dismissal: null,
  screening: NOT_SCREENED,
  ...over,
})

test('the request scrubs the words and bounds what the workflow is shown', () => {
  const request = screenRequest(row(), [], ['app'], (t) => t.replace(/token=\S+/, 'token=[redacted]'))
  expect(request.signal.title).toBe('Title token=[redacted]')
  expect(request.signal).not.toHaveProperty('fingerprint')
  expect(request.openIssues).toEqual([])
  expect(request.projects).toEqual(['app'])
})

test('a signal the owner dismissed meanwhile is counted, not an error', async () => {
  const store = { heldFromAgents: async () => [], screenable: async () => [row()], setScreening: async () => false }
  const pass = await screenPass({
    uow: { run: async (fn) => fn({ intake: store as unknown as IntakeStore }), inTransaction: () => false },
    clock: { now: () => new Date('2026-11-08T11:00:00Z') },
    agw: fakeAgw({ screen: async () => ok(answer({ verdict: 'dismiss', reason: 'noise' })) }),
    openIssues: { inRepo: async () => ok([]), closedSince: async () => ok([]) },
    projects: { find: async () => ok(null), names: async () => ok(['app']) },
    promote: async () => err({ kind: 'not_held', detail: 'x' }),
    dismiss: async () => err({ kind: 'not_held', detail: 'signal_1 is dismissed' }),
    join: async () => err({ kind: 'not_held', detail: 'x' }),
  })
  expect(pass).toMatchObject({ ok: true, value: { looked: 1, notHeld: 1, dismissed: 0, problems: [] } })
})

test('a lead finding held for a work repo is released first, oldest first, and no workflow reads it', async () => {
  const promoted: unknown[] = []
  const held = [
    row({
      id: 'signal_old',
      received: {
        signal: { ...row().received.signal, source: 'agent:vps', trust: 'agent', origin: 'factory', repo: 'chat' },
        alert: null,
      },
    }),
    row({
      id: 'signal_w',
      received: {
        signal: { ...row().received.signal, source: 'agent:vps', trust: 'agent', origin: 'factory', repo: 'chat' },
        alert: null,
      },
    }),
  ]
  const store = { heldFromAgents: async () => held, screenable: async () => [], setScreening: async () => true }
  const pass = await screenPass({
    uow: { run: async (fn) => fn({ intake: store as unknown as IntakeStore }), inTransaction: () => false },
    clock: { now: () => new Date('2026-11-12T11:00:00Z') },
    agw: fakeAgw({
      screen: async () => {
        throw new Error('a released finding goes to no workflow')
      },
    }),
    openIssues: { inRepo: async () => ok([]), closedSince: async () => ok([]) },
    projects: { find: async () => ok({ work: true }), names: async () => ok(['app']) },
    promote: async (...args: unknown[]) => {
      promoted.push(args)
      return ok({ outcome: 'filed', detail: 'promoted', issue: 'issue_9', signal: 'x', reason: null } as never)
    },
    dismiss: async () => err({ kind: 'not_held', detail: 'x' }),
    join: async () => err({ kind: 'not_held', detail: 'x' }),
  })
  // which rows are a lead's finding is the store's: its own test reads them over Postgres
  expect(promoted).toEqual([
    ['signal_old', { repo: 'chat' }, 'screen'],
    ['signal_w', { repo: 'chat' }, 'screen'],
  ])
  expect(pass).toMatchObject({ ok: true, value: { looked: 0, promoted: 2, failed: 0, problems: [] } })
  expect(screenSummary((pass as { value: ScreenPass }).value)).toContain('released 2')
})

test('a held lead finding for a project that is not a work repo is left to the screen', async () => {
  const promoted: unknown[] = []
  const store = {
    heldFromAgents: async () => [
      row({
        id: 'signal_w',
        received: {
          signal: { ...row().received.signal, source: 'agent:vps', trust: 'agent', origin: 'factory', repo: 'chat' },
          alert: null,
        },
      }),
    ],
    screenable: async () => [],
    setScreening: async () => true,
  }
  const pass = await screenPass({
    uow: { run: async (fn) => fn({ intake: store as unknown as IntakeStore }), inTransaction: () => false },
    clock: { now: () => new Date('2026-11-12T11:00:00Z') },
    agw: fakeAgw({}),
    openIssues: { inRepo: async () => ok([]), closedSince: async () => ok([]) },
    projects: { find: async () => ok({ work: false }), names: async () => ok(['app']) },
    promote: async (...args: unknown[]) => {
      promoted.push(args)
      return err({ kind: 'not_held', detail: 'x' })
    },
    dismiss: async () => err({ kind: 'not_held', detail: 'x' }),
    join: async () => err({ kind: 'not_held', detail: 'x' }),
  })
  expect(promoted).toEqual([])
  expect(pass).toMatchObject({ ok: true, value: { looked: 0, promoted: 0 } })
})

test('a promote the factory refuses at act time records the attempt with a backoff, so it is not asked again at once', async () => {
  const recorded: unknown[] = []
  const store = {
    heldFromAgents: async () => [],
    screenable: async () => [row()],
    setScreening: async (_id: string, screening: unknown) => {
      recorded.push(screening)
      return true
    },
  }
  const pass = await screenPass({
    uow: { run: async (fn) => fn({ intake: store as unknown as IntakeStore }), inTransaction: () => false },
    clock: { now: () => new Date('2026-11-08T11:00:00Z') },
    agw: fakeAgw({ screen: async () => ok(answer({ verdict: 'promote' })) }),
    openIssues: { inRepo: async () => ok([]), closedSince: async () => ok([]) },
    projects: { find: async () => ok({ work: false }), names: async () => ok(['app']) },
    promote: async () => err({ kind: 'unknown_project', detail: 'app is gone' }),
    dismiss: async () => err({ kind: 'not_held', detail: 'x' }),
    join: async () => err({ kind: 'not_held', detail: 'x' }),
  })
  expect(pass).toMatchObject({ ok: true, value: { looked: 1, promoted: 0, failed: 1, actFailed: 1 } })
  // the decision is stamped on the signal, then the refused act records the attempt with its backoff
  expect(recorded).toEqual([
    expect.objectContaining({ at: new Date('2026-11-08T11:00:00Z'), note: 'because', retryAt: null }),
    // a refused act keeps the stamp
    expect.objectContaining({
      note: 'because',
      at: new Date('2026-11-08T11:00:00Z'),
      attempts: 1,
      retryAt: new Date('2026-11-08T11:10:00Z'),
    }),
  ])
  expect(screenSummary((pass as { value: ScreenPass }).value)).toStartWith('acting failed')
})

// ---- every screening decides ------------------------------------------------------------------------------------------

const base = (over: object) => ({
  uow: undefined as never,
  clock: { now: () => new Date('2026-11-13T08:00:00Z') },
  openIssues: { inRepo: async () => ok([]), closedSince: async () => ok([]) },
  projects: { find: async () => ok({ work: false }), names: async () => ok(['app']) },
  promote: async () => err({ kind: 'not_held' as const, detail: 'x' }),
  dismiss: async () => err({ kind: 'not_held' as const, detail: 'x' }),
  join: async () => err({ kind: 'not_held' as const, detail: 'x' }),
  ...over,
})
const uowOf = (store: object) => ({
  run: async <T, E>(fn: (s: { intake: IntakeStore }) => Promise<Result<T, E>>) =>
    fn({ intake: { heldFromAgents: async () => [], ...store } as unknown as IntakeStore }),
  inTransaction: () => false as const,
})

test('a first screening that answers leave files an Issue in a known project, with the recommendation as the steer', async () => {
  const promoted: unknown[] = []
  const stamped: unknown[] = []
  const store = {
    screenable: async () => [row()],
    setScreening: async (_id: string, screening: unknown) => {
      stamped.push(screening)
      return true
    },
  }
  const pass = await screenPass(
    base({
      uow: uowOf(store),
      agw: fakeAgw({
        screen: async () =>
          ok(answer({ verdict: 'leave', reason: 'a stranger asks', recommendation: 'check the log' })),
      }),
      promote: async (id: string, body: unknown, by: string, steer: string) => {
        promoted.push({ id, body, by, steer })
        return ok({} as never)
      },
    }) as never,
  )
  expect(pass).toMatchObject({ ok: true, value: { looked: 1, promoted: 1, problems: [] } })
  expect(promoted).toEqual([
    { id: 'signal_1', body: { repo: 'app' }, by: 'screen', steer: expect.stringContaining('check the log') },
  ])
  // the decision is kept on the signal for the case file's screen history
  expect(stamped).toEqual([expect.objectContaining({ note: 'check the log', at: new Date('2026-11-13T08:00:00Z') })])
})

test('a leave in no known project is dismissed with a reason', async () => {
  const dismissed: unknown[] = []
  const store = { screenable: async () => [row()], setScreening: async () => true }
  const pass = await screenPass(
    base({
      uow: uowOf(store),
      projects: { find: async () => ok(null), names: async () => ok(['app']) },
      agw: fakeAgw({ screen: async () => ok(answer({ verdict: 'leave', reason: 'unclear' })) }),
      dismiss: async (id: string, body: unknown, by: string) => {
        dismissed.push({ id, body, by })
        return ok({} as never)
      },
    }) as never,
  )
  expect(pass).toMatchObject({ ok: true, value: { looked: 1, dismissed: 1, promoted: 0 } })
  expect(dismissed).toEqual([{ id: 'signal_1', body: { reason: expect.stringContaining('unclear') }, by: 'screen' }])
})

test('a duplicate of an open Issue it was shown joins that Issue as a note', async () => {
  const joined: unknown[] = []
  const store = { screenable: async () => [row()], setScreening: async () => true }
  const pass = await screenPass(
    base({
      uow: uowOf(store),
      openIssues: {
        inRepo: async () => ok([{ id: 'issue_7', title: 'same ask', kind: 'bug', state: 'working' }]),
        closedSince: async () => ok([]),
      },
      agw: fakeAgw({
        screen: async () => ok(answer({ verdict: 'dismiss', reason: 'same ask', duplicateOf: 'issue_7' })),
      }),
      join: async (id: string, body: unknown, by: string) => {
        joined.push({ id, body, by })
        return ok({ outcome: 'amended' } as never)
      },
    }) as never,
  )
  expect(pass).toMatchObject({ ok: true, value: { looked: 1, joined: 1, dismissed: 0 } })
  expect(joined).toEqual([{ id: 'signal_1', body: { issue: 'issue_7', reason: 'same ask' }, by: 'screen' }])
})

test('a screen that cannot be reached is tried again with the backoff, whatever the attempt count', async () => {
  const recorded: unknown[] = []
  const store = {
    screenable: async () => [row({ screening: { ...NOT_SCREENED, attempts: 40 } })],
    setScreening: async (_id: string, screening: unknown) => {
      recorded.push(screening)
      return true
    },
  }
  const pass = await screenPass(
    base({
      uow: uowOf(store),
      agw: fakeAgw({ screen: async () => err({ kind: 'gone', detail: 'agw is down' }) }),
    }) as never,
  )
  expect(pass).toMatchObject({ ok: true, value: { looked: 1, failed: 1 } })
  expect(recorded).toEqual([expect.objectContaining({ attempts: 41, retryAt: new Date('2026-11-13T14:00:00Z') })])
  expect(screenKey('signal_1', 41)).toBe('screen:signal_1:41' as never)
})

test('a work repo’s finding that its release refused is not screened: it waits for the next pass', async () => {
  const recorded: unknown[] = []
  const held = row({
    received: {
      signal: { ...row().received.signal, source: 'agent:vps', trust: 'agent', origin: 'factory', repo: 'chat' },
      alert: null,
    },
  })
  const store = {
    heldFromAgents: async () => [],
    screenable: async () => [held],
    setScreening: async (_id: string, screening: unknown) => {
      recorded.push(screening)
      return true
    },
  }
  const pass = await screenPass({
    uow: uowOf(store),
    clock: { now: () => new Date('2026-11-13T08:00:00Z') },
    agw: fakeAgw({
      screen: async () => {
        throw new Error('a work repo’s words go to no workflow')
      },
    }),
    openIssues: { inRepo: async () => ok([]), closedSince: async () => ok([]) },
    projects: { find: async () => ok({ work: true }), names: async () => ok(['app']) },
    promote: async () => err({ kind: 'not_held', detail: 'x' }),
    dismiss: async () => err({ kind: 'not_held', detail: 'x' }),
    join: async () => err({ kind: 'not_held', detail: 'x' }),
  })
  expect(pass).toMatchObject({ ok: true, value: { looked: 1, promoted: 0, dismissed: 0, failed: 0, problems: [] } })
  expect(recorded).toEqual([expect.objectContaining({ retryAt: new Date('2026-11-13T08:10:00Z') })])
})
