import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  admissionPass,
  type CapacityDeps,
  type LeadHostAnswer,
  moveWalled,
  releaseClaim,
  resumeClaim,
} from '../../src/app/capacity-admit.ts'
import { seatRolesOf } from '../../src/app/capacity-seats.ts'
import { setLending } from '../../src/app/queue-places.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { type LeadHost, type Placing, placementRefusal } from '../../src/domains/capacity/placement.ts'
import type { RemoteReading } from '../../src/domains/capacity/remote.ts'
import type { HostLeads } from '../../src/kernel/step-hosts.ts'
import { LEAD_PACE_WINDOW_MS } from '../../src/domains/capacity/admission.ts'
import { issueNumber } from '../../src/kernel/ids.ts'
import { account, closedAccount, startWorld, value, type World } from '../planning/support.ts'

const NOW = new Date('2026-11-07T12:00:00Z')
const GIB = 1024 ** 3

const reading = (extra: Partial<RemoteReading> = {}): RemoteReading => ({
  at: NOW,
  cores: 8,
  load1: 1,
  ramMib: 32 * 1024,
  availableMib: 20 * 1024,
  diskSizeBytes: 200 * GIB,
  diskUsedBytes: 50 * GIB,
  memoryPressure: 0,
  ioPressure: 0,
  ...extra,
})

const LEADS: HostLeads = { atMost: 2, projects: ['app'], accounts: ['me'], seats: null, silenceMinutes: 20 }
const HOST: LeadHost = {
  name: 'vps',
  leads: LEADS,
  linkUp: true,
  check: { ok: true, failed: null },
  reading: reading(),
  pressure: { memory: 1, io: 1, from: 'default' },
}
const CANDIDATE: Placing = {
  project: { name: 'app', source: 'file', project: {} },
  role: 'lead',
  lane: null,
  staysOnMini: false,
}
const IDLE = { leads: 0, unsampled: 0 }

describe('the rule, one filter and one room rule at a time', () => {
  const refusal = (host: Partial<LeadHost>, candidate: Partial<Placing> = {}, on = IDLE) =>
    placementRefusal({ ...HOST, ...host }, { ...CANDIDATE, ...candidate }, on, NOW)
  const leads = (extra: Partial<HostLeads>) => ({ leads: { ...LEADS, ...extra } })

  test('a host that takes the project and has room takes the lead', () => {
    expect(refusal({})).toBeNull()
  })

  test('the filters', () => {
    expect(refusal(leads({ atMost: 0 }))).toContain('takes no new lead')
    expect(refusal({ linkUp: false })).toContain('link')
    const work = { name: 'app', source: 'file', project: { work: true } }
    expect(refusal({}, { project: work })).toContain('work project')
    expect(refusal({}, { project: { name: 'app', source: 'defaults', project: {} } })).toContain('work project')
    expect(refusal(leads({ projects: ['other'] }))).toContain('does not take app')
    expect(refusal(leads({ seats: ['light'] }))).toContain('lead seat')
    expect(refusal(leads({ seats: ['light'] }), { role: null })).toContain('unknown seat')
    expect(refusal(leads({ seats: ['light'] }), { role: 'light' })).toBeNull()
    const listed = { name: 'app', source: 'file', project: { accounts: ['third'] } }
    expect(refusal({}, { project: listed })).toContain('no account')
    expect(refusal({}, { lane: 'apple' })).toContain('apple')
    expect(refusal({}, { staysOnMini: true })).toContain('on the mini')
  })

  test('the room', () => {
    expect(refusal({}, {}, { leads: 2, unsampled: 0 })).toContain('2 of 2')
    expect(refusal({ reading: null })).toContain('no reading')
    expect(refusal({ reading: reading({ at: new Date(NOW.getTime() - 61_000) }) })).toContain('no reading')
    expect(refusal({ reading: reading({ memoryPressure: 5 }) })).toContain('stalled on memory')
    expect(refusal({ reading: reading({ memoryPressure: null }) })).toContain('not readable')
    expect(refusal({ reading: reading({ availableMib: 6 * 1024 - 1 }) })).toContain('memory')
    // a lead started since the reading keeps its room back
    const twelve = reading({ availableMib: 12 * 1024 - 1 })
    expect(refusal({ reading: twelve })).toBeNull()
    expect(refusal({ reading: twelve }, {}, { leads: 1, unsampled: 1 })).toContain('memory')
    expect(refusal({ reading: reading({ diskUsedBytes: 157 * GIB }) })).toContain('78 %')
    expect(refusal({ reading: reading({ diskSizeBytes: 40 * GIB, diskUsedBytes: 31 * GIB }) })).toContain('10 GiB')
    const offer = { serving: false, offered: 0, why: 'lid closed' }
    expect(refusal({ offer })).toContain('lid closed')
  })
})

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

const PROJECT = (name: string, extra: object = {}) => ({
  state: 'text' as const,
  sha: `sha-${name}`,
  value: { apiVersion: 'factory/v2', name, leads: 4, lanes: {}, ...extra },
})

beforeEach(async () => {
  await world.reset()
  world.source.add('app', { project: PROJECT('app') })
  world.source.add('unlisted', { project: PROJECT('unlisted') })
  world.source.add('job', { project: PROJECT('job', { work: true }) })
  value(await syncProjects(world.deps, { fetch: false }))
  await checked(true)
})

/** What `check-room` found on the host for the kit and image its reading names. */
const checked = async (ok: boolean) =>
  value(
    await world.deps.uow.run(async ({ capacity }) => ({
      ok: true as const,
      value: await capacity.recordLeadCheck({
        host: 'vps',
        kit: 'kit',
        image: 'image',
        ok,
        failed: ok ? null : 'tool git: exit 127',
        probes: [],
        checkedAt: world.clock.now(),
      }),
    })),
  )

interface Vps {
  leads?: Partial<HostLeads>
  linkUp?: boolean
  reading?: Partial<RemoteReading>
}

/** The world with one lead host, its reading taken at the clock's time. */
const withHost = (vps: Vps = {}): CapacityDeps => ({
  ...world.deps,
  leadHosts: async (): Promise<LeadHostAnswer[]> => [
    {
      name: 'vps',
      leads: { ...LEADS, projects: ['app', 'job'], ...vps.leads },
      linkUp: vps.linkUp ?? true,
      answer: { reading: reading({ at: world.clock.now(), leadKit: 'kit', leadImage: 'image', ...vps.reading }) },
    },
  ],
  seatRoles: (issues) => seatRolesOf({ uow: world.leadsUow }, issues),
})

const admit = async (deps: CapacityDeps) => value(await admissionPass(deps)).admitted
const placedOn = async (issue: string) => {
  const [row] = await world.db.sql`
    SELECT c.host AS claim, a.host AS assignment FROM factory.capacity_claims c
    JOIN factory.capacity_assignments a ON a.issue_id = c.issue_id
    WHERE c.issue_id = ${issue}`
  return row
}
const busyMini = () => {
  world.host.loadValue = { ok: true, value: 500 }
}

describe('admission', () => {
  test('a free host is taken when the mini is over its load ceiling, and the attempt stores it', async () => {
    busyMini()
    const one = await world.queued({ repo: 'app' })
    expect(await admit(withHost())).toMatchObject([{ issue: one, host: 'vps', account: 'me' }])
    expect(await placedOn(one)).toEqual({ claim: 'vps', assignment: 'vps' })
    // the self-watch reads it: no rule of the mini held this lead
    const [event] = await world.db.sql`
      SELECT payload->>'exempt' AS exempt FROM factory.issue_events WHERE issue_id = ${one} AND kind = 'admitted'`
    expect(event).toEqual({ exempt: 'lead_host' })
  })

  test('a red or unchecked host gets no new lead, and the lead it runs stays', async () => {
    const running = await world.queued({ repo: 'app' })
    expect(await admit(withHost())).toMatchObject([{ issue: running, host: 'vps' }])
    busyMini()
    const next = await world.queued({ repo: 'app' })
    world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
    await world.calm()
    await checked(false)
    expect(await admit(withHost())).toEqual([])
    expect(await admit(withHost({ reading: { leadKit: 'newer' } }))).toEqual([])
    expect(await placedOn(running)).toEqual({ claim: 'vps', assignment: 'vps' })
    await checked(true)
    expect(await admit(withHost())).toMatchObject([{ issue: next, host: 'vps' }])
  })

  test('a free host is taken before an idle mini', async () => {
    const one = await world.queued({ repo: 'app' })
    expect(await admit(withHost())).toMatchObject([{ issue: one, host: 'vps' }])
  })

  test('a lead on a host does not count toward the lead aim of the mini', async () => {
    await world.db.sql`UPDATE factory.slot_aim SET lead_target = 1`
    await world.queued({ repo: 'app' })
    await admit(withHost())
    world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
    await world.calm()
    const local = await world.queued({ repo: 'unlisted' })
    expect(await admit(withHost())).toMatchObject([{ issue: local }])
    expect(await placedOn(local)).toEqual({ claim: null, assignment: null })
  })

  test('a work project, an unlisted project, a down link, a full disk and a full host stay local or wait', async () => {
    const cases: [string, Vps][] = [
      ['job', {}],
      ['unlisted', {}],
      ['app', { linkUp: false }],
      ['app', { reading: { diskUsedBytes: 190 * GIB } }],
      ['app', { leads: { atMost: 0 } }],
    ]
    for (const [repo, vps] of cases) {
      await world.reset()
      world.source.add(repo, { project: PROJECT(repo, repo === 'job' ? { work: true } : {}) })
      value(await syncProjects(world.deps, { fetch: false }))
      busyMini()
      const issue = await world.queued({ repo })
      const waits = value(await admissionPass(withHost(vps)))
      expect(waits.admitted).toEqual([])
      expect(waits.queue.find((e) => e.issue === issue)?.reason?.kind).toBe('load')
      world.host.loadValue = { ok: true, value: 1 }
      world.clock.advance(5 * 60_000)
      await world.calm()
      const [local] = await admit(withHost(vps))
      expect(local?.issue).toBe(issue)
      expect(local?.host).toBeUndefined()
    }
  })

  test('the host takes its atMost leads, then the mini decides', async () => {
    const vps = { leads: { atMost: 1 } }
    const first = await world.queued({ repo: 'app' })
    const second = await world.queued({ repo: 'app' })
    const admitted = await admit(withHost(vps))
    expect(admitted.map((a) => [a.issue, a.host])).toEqual([
      [first, 'vps'],
      [second, undefined],
    ])
  })

  test('a lent place can be on a host', async () => {
    world.source.add('duo', { project: PROJECT('duo', { leads: 2 }) })
    value(await syncProjects(world.deps, { fetch: false }))
    value(await setLending(world.deps, { project: null, on: true, why: null, by: 'owner' }))
    const vps = { leads: { atMost: 10, projects: ['duo'] } }
    for (let i = 0; i < 2; i++) await world.queued({ repo: 'duo' })
    expect(await admit(withHost(vps))).toHaveLength(2)
    const third = await world.queued({ repo: 'duo' })
    world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
    await world.calm()
    expect(await admit(withHost(vps))).toMatchObject([{ issue: third, host: 'vps' }])
  })

  test('with no host entry that takes leads the queue answers as before', async () => {
    busyMini()
    const one = await world.queued({ repo: 'app' })
    const none: CapacityDeps = { ...world.deps, leadHosts: async () => [] }
    const before = value(await admissionPass(world.deps))
    const after = value(await admissionPass(none))
    expect(after.queue).toEqual(before.queue)
    expect(after.queue.find((e) => e.issue === one)?.reason?.kind).toBe('load')
  })

  test('a host that lists seats takes the Issues whose lead starts on one of them', async () => {
    busyMini()
    await world.queued({ repo: 'app' })
    expect(await admit(withHost({ leads: { seats: ['light'] } }))).toEqual([])
    expect(await admit(withHost({ leads: { seats: ['lead'] } }))).toMatchObject([{ host: 'vps' }])
  })

  test.each([null, 'vps'])('an Issue whose last attempt (host: %p) left work kept stays on the mini', async (ran) => {
    const one = await world.queued({ repo: 'app' })
    await world.db.sql`
      INSERT INTO factory.lead_attempts (issue_id, attempt, branch, first_try_at, host)
      VALUES (${one}, 1, ${`factory/${issueNumber(one)}-1`}, ${world.clock.now()}, ${ran})`
    await world.db.sql`
      INSERT INTO factory.lead_finalizations (issue_id, attempt, worktree_kept) VALUES (${one}, 1, 'unlanded commits')`
    const [local] = await admit(withHost())
    expect(local?.issue).toBe(one)
    expect(local?.host).toBeUndefined()
  })

  test('a woken lead on a host takes its claim back without the mini aim, and keeps its host', async () => {
    const one = await world.queued({ repo: 'app' })
    await admit(withHost())
    value(await releaseClaim(world.deps, one))
    await world.db.sql`UPDATE factory.issues SET state = 'working' WHERE id = ${one}`
    // the mini is full by its aim: one lead of its own against a count of one
    world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
    await world.calm()
    await world.queued({ repo: 'unlisted' })
    expect(await admit(withHost())).toHaveLength(1)
    await world.db.sql`UPDATE factory.slot_aim SET lead_target = 1`
    expect(value(await resumeClaim(world.deps, one))).toEqual({ result: 'taken' })
    expect(await placedOn(one)).toEqual({ claim: 'vps', assignment: 'vps' })
  })

  test('a walled lead on a host moves only to an account signed in there, else it has to leave the host', async () => {
    world.accounts.rows = [account('me'), account('other')]
    const one = await world.queued({ repo: 'app' })
    await admit(withHost({ leads: { accounts: ['me'] } }))
    await world.db.sql`UPDATE factory.issues SET state = 'waiting', wait_reason = 'wall' WHERE id = ${one}`
    world.accounts.rows = [closedAccount('me'), account('other')]
    world.clock.advance(61_000)
    await admit(world.deps)
    const move = (accounts: string[]) =>
      moveWalled({ ...world.deps, leadHostAccounts: () => accounts }, { issue: one, attempt: 1 })
    expect(value(await move(['me']))).toEqual({ leaveHost: 'vps' })
    expect(value(await move(['me', 'other']))).toEqual({ from: 'me', to: 'other' })
    // nothing is open anywhere: it waits for the window where it is
    world.accounts.rows = [closedAccount('me'), closedAccount('other')]
    world.clock.advance(61_000)
    await admit(world.deps)
    expect(value(await move(['me', 'other']))).toBeNull()
  })
})
