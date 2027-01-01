import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type LeadsWorld, startLeadsWorld } from './support.ts'

let w: LeadsWorld

beforeAll(async () => {
  w = await startLeadsWorld()
})

afterAll(async () => {
  await w.stop()
})

const state = async (issue: string) => {
  const [row] = await w.world.db.sql`SELECT state, wait_reason FROM factory.issues WHERE id = ${issue}`
  return row
}

/** Admits an Issue, starts its lead and opens its first turn, as Claude Code does with the brief. */
async function working(): Promise<{ issue: string; session: string; n: number }> {
  const issue = await w.admitted()
  await w.tick()
  const n = Number(issue.replace('issue_', ''))
  const session = `lead-${n}-1`
  await w.hook('session-start', session, { source: 'startup', session_id: `c-${n}` })
  await w.hook('user-prompt-submit', session, { session_id: `c-${n}` })
  return { issue, session, n }
}

test('a stop with nothing reported is sent back once; the next is let through and stalls nothing', async () => {
  const { issue, session } = await working()

  const first = await w.hook('stop', session, { stop_hook_active: false })
  expect(first.code).toBe(2)
  expect(first.out).toBe('')
  expect(first.err).toContain('you stopped with nothing reported')

  // The stop that was sent back is no end: the session still reads working.
  expect(JSON.parse((await w.cli(['read', 'sessions', '--issue', issue])).out)).toMatchObject({
    sessions: [{ state: 'working' }],
  })
  expect(await state(issue)).toEqual({ state: 'working', wait_reason: null })

  const second = await w.hook('stop', session, { stop_hook_active: true })
  expect(second).toEqual({ code: 0, out: '', err: '' })
  // A finished background task can start the lead's next turn right after this stop: no stall is recorded, the steward's
  // idle path owns a lead that stays quiet.
  expect(await state(issue)).toEqual({ state: 'working', wait_reason: null })
  await w.hook('stop', session, { stop_hook_active: true })
  const stalled = await w.world.db
    .sql`SELECT 1 FROM factory.issue_events WHERE issue_id = ${issue} AND kind = 'stalled'`
  expect(stalled).toHaveLength(0)
})

test('a stop after a report, with background work, or in a turn the owner started is let through', async () => {
  const reported = await working()
  await w.cli([
    'issue',
    'defer',
    reported.issue,
    '--body',
    JSON.stringify({ attempt: 1, until: new Date(Date.now() + 3_600_000).toISOString() }),
  ])
  expect((await w.hook('stop', reported.session, { stop_hook_active: false })).code).toBe(0)

  const background = await working()
  const withTask = await w.hook('stop', background.session, {
    stop_hook_active: false,
    background_tasks: [{ status: 'running' }],
  })
  expect(withTask.code).toBe(0)
  expect(await state(background.issue)).toEqual({ state: 'working', wait_reason: null })

  // The owner types into the pane: that turn follows the factory's first one and no note was typed before it.
  const owner = await working()
  await w.hook('stop', owner.session, { stop_hook_active: false }) // sent back once for turn 1
  await w.hook('stop', owner.session, { stop_hook_active: true }) // let through
  await w.hook('user-prompt-submit', owner.session, { session_id: 'owner' }) // turn 2: the owner's
  expect((await w.hook('stop', owner.session, { stop_hook_active: false })).code).toBe(0)
  expect(await state(owner.issue)).toEqual({ state: 'working', wait_reason: null })
})
