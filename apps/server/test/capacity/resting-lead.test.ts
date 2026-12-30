import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { slotAimPass } from '../../src/app/capacity-aim.ts'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import { LEAD_PACE_WINDOW_MS } from '../../src/domains/capacity/admission.ts'
import { LANDING_LIMIT_MS } from '../../src/domains/capacity/claims.ts'
import type { SlotRow } from '../../src/domains/capacity/slots.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { pressureThreshold } from '../../src/kernel/remote-pressure.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { account, startWorld, value, type World } from '../planning/support.ts'

// A lead that ended its turn, or whose land waits for CI, the merge line or the window, with no step of its own running,
// takes no place of the lead aim (NL106). Six leads run against an aim of six; the seventh Issue asks for a place.

let world: World

beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

const LEADS = { app: 2, solo: 1, lab: 2, listed: 2 }

beforeEach(async () => {
  await world.reset()
  for (const [name, leads] of Object.entries(LEADS)) {
    world.source.add(name, {
      project: {
        state: 'text' as const,
        sha: `sha-${name}`,
        value: { apiVersion: 'factory/v2', name, leads, lanes: {} },
      },
    })
  }
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a'), account('b'), account('c')]
})

const aim = async (target: number) => {
  await world.db.sql`DELETE FROM factory.slot_aim`
  await world.db.sql`
    INSERT INTO factory.slot_aim (id, target, quiet_since, changed_at, lead_target)
    VALUES (1, 2, NULL, ${world.clock.now()}, ${target})`
}

/** Six working leads, one of each place but the last of `listed`; the first is the one that rests. */
const sixLeads = async (): Promise<IssueId> => {
  const issues: IssueId[] = []
  for (const repo of ['app', 'app', 'solo', 'lab', 'lab', 'listed']) issues.push(await world.queued({ repo }))
  await aim(40)
  for (let n = 0; n < issues.length; n++) {
    value(await admissionPass(world.deps))
    world.clock.advance(LEAD_PACE_WINDOW_MS + 1_000)
  }
  for (const issue of issues) {
    await world.send(issue, 'lead_started', 'lead_started', { attempt: 1, terminal: 't' })
    await world.db.sql`
      INSERT INTO factory.lead_attempts (issue_id, attempt, branch, worktree_path, first_try_at)
      VALUES (${issue}, 1, 'b', ${`/w/${issue}`}, ${world.clock.now()})
      ON CONFLICT (issue_id, attempt) DO UPDATE SET worktree_path = EXCLUDED.worktree_path`
  }
  await aim(6)
  const [first] = issues
  if (!first) throw new Error('no lead')
  return first
}

const turn = async (issue: IssueId, kind: 'turn_started' | 'turn_ended', agoMs: number) => {
  const at = new Date(world.clock.now().getTime() - agoMs)
  await world.db.sql`
    INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at)
    VALUES (${`${issue}:${kind}:${agoMs}`}, ${`lead-${issue}`}, ${issue}, 1, ${kind}, ${at}, ${at})`
}

const slot = async (issue: IssueId, held: boolean) => {
  const now = world.clock.now()
  const row = {
    id: 'slot-1',
    name: 'unit',
    requestedAt: now,
    seenAt: now,
    slot: held ? 1 : null,
    leasedUntil: held ? new Date(now.getTime() + 60_000) : null,
    grantedAt: held ? now : null,
    runMs: null,
    rssMib: null,
    peakRssMib: null,
    why: null,
    cwd: `/w/${issue}/apps/server`,
    passedAt: null,
    passedBy: null,
    whyKind: null,
    waitSplit: {},
  } satisfies SlotRow
  value(await world.deps.uow.run(async ({ capacity }) => ok(await capacity.saveSlots([row], now))))
}

/** The kind that keeps a new `listed` Issue out, or null when it is admitted. */
const newIssue = async (repo = 'listed', over: Partial<typeof world.deps> = {}): Promise<string | null> => {
  const issue = await world.queued({ repo })
  const result = value(await admissionPass({ ...world.deps, ...over }))
  if (result.admitted.some((a) => a.issue === issue)) return null
  return result.queue.find((e) => e.issue === issue)?.reason?.kind ?? 'unknown'
}

describe('a resting lead and the lead aim', () => {
  test('a turn ended two minutes ago with no slot: a new Issue is admitted', async () => {
    await turn(await sixLeads(), 'turn_ended', 120_000)
    expect(await newIssue()).toBeNull()
  })

  test('no hook event: the lead counts', async () => {
    await sixLeads()
    expect(await newIssue()).toBe('aim')
  })

  test('a held slot: the lead counts', async () => {
    const lead = await sixLeads()
    await turn(lead, 'turn_ended', 120_000)
    await slot(lead, true)
    expect(await newIssue()).toBe('aim')
  })

  test('a waiting slot: the lead counts', async () => {
    const lead = await sixLeads()
    await turn(lead, 'turn_ended', 120_000)
    await slot(lead, false)
    expect(await newIssue()).toBe('aim')
  })

  test('an open turn: the lead counts', async () => {
    const lead = await sixLeads()
    await turn(lead, 'turn_ended', 180_000)
    await turn(lead, 'turn_started', 120_000)
    expect(await newIssue()).toBe('aim')
  })

  const land = (lead: IssueId, marks: { askedAt?: number; heldSince?: number; ciSince?: number }) => {
    const at = (agoMs: number | undefined) =>
      agoMs === undefined ? null : new Date(world.clock.now().getTime() - agoMs)
    return {
      standings: {
        standings: async (worktrees: readonly string[]) =>
          ok(
            new Map(
              worktrees.map((worktree) => {
                const own = worktree === `/w/${lead}` ? marks : {}
                const found = { askedAt: at(own.askedAt), heldSince: at(own.heldSince), ciSince: at(own.ciSince) }
                return [worktree, { ...found, deployingSince: null }]
              }),
            ),
          ),
      },
    } satisfies Partial<typeof world.deps>
  }
  const inOpenTurn = async () => {
    const lead = await sixLeads()
    await turn(lead, 'turn_started', 120_000)
    return lead
  }

  for (const mark of ['askedAt', 'heldSince', 'ciSince'] as const)
    test(`an open turn whose land waits (${mark}): a new Issue is admitted`, async () => {
      expect(await newIssue('listed', land(await inOpenTurn(), { [mark]: 10 * 60_000 }))).toBeNull()
    })

  test('a mark older than the limit: the lead counts', async () => {
    expect(await newIssue('listed', land(await inOpenTurn(), { ciSince: LANDING_LIMIT_MS + 1_000 }))).toBe('aim')
  })

  test('a waiting land whose step holds a slot: the lead counts', async () => {
    const lead = await inOpenTurn()
    await slot(lead, true)
    expect(await newIssue('listed', land(lead, { heldSince: 60_000 }))).toBe('aim')
  })

  test('a host that does not answer: the lead counts', async () => {
    await inOpenTurn()
    const standings = { standings: async () => err(portError('timeout', 'ps did not answer')) }
    expect(await newIssue('listed', { standings })).toBe('aim')
  })

  test('a finished land counts again at once', async () => {
    const lead = await inOpenTurn()
    const stored = async (marks: Parameters<typeof land>[1]) => {
      value(await slotAimPass({ ...world.deps, ...land(lead, marks), slots: 4, loadCeiling: 36 }))
      const [row] = await world.db.sql`SELECT leads_running FROM factory.slot_shadow ORDER BY at DESC LIMIT 1`
      world.clock.advance(60_000)
      return row?.leads_running
    }
    expect(await stored({ ciSince: 60_000 })).toBe(5)
    expect(await stored({})).toBe(6)
  })

  test('a turn ended 30 seconds ago: the lead counts', async () => {
    await turn(await sixLeads(), 'turn_ended', 30_000)
    expect(await newIssue()).toBe('aim')
  })

  test('memory over its ceiling keeps the Issue out all the same', async () => {
    await turn(await sixLeads(), 'turn_ended', 120_000)
    const limits = { ...world.deps.limits, memoryCeilings: { swapoutMbPer300s: -1, swapUsedPct: -1 } }
    expect(await newIssue('listed', { limits })).toBe('memory')
  })

  test("the repo's own places still count the resting lead", async () => {
    // the first lead is one of app's two
    await turn(await sixLeads(), 'turn_ended', 120_000)
    expect(await newIssue('app')).toBe('claim')
  })

  test('a resting lead whose tests run elsewhere is not counted out twice', async () => {
    // app's two leads run away and one of them rests: five are counted, one of them away
    await turn(await sixLeads(), 'turn_ended', 120_000)
    await aim(4)
    const reading = { at: world.clock.now(), cores: 16, load1: 1, ramMib: 32_768, availableMib: 20_000 }
    const elsewhere: Partial<typeof world.deps> = {
      runsAway: async (_store, probed) => ({
        shares: new Map([['/src/app', 0.7]]),
        hosts: probed.map((host) => ({ ...host, holding: 0, pressure: pressureThreshold(null) })),
      }),
      stepHosts: () => [
        {
          name: 'vps',
          projects: ['app'],
          answer: {
            reading: { ...reading, diskSizeBytes: 100, diskUsedBytes: 10, memoryPressure: 0, ioPressure: 0 },
          },
        },
      ],
    }
    expect(await newIssue('listed', elsewhere)).toBe('aim')
    await aim(5)
    // one more on the aim and the same Issue starts: the refusal above was the count's
    await aim(5)
    expect(value(await admissionPass({ ...world.deps, ...elsewhere })).admitted).toHaveLength(1)
  })

  test('the minute pass of the aim stores the same count', async () => {
    await turn(await sixLeads(), 'turn_ended', 120_000)
    value(await slotAimPass({ ...world.deps, slots: 4, loadCeiling: 36 }))
    const [row] = await world.db.sql`SELECT leads_running FROM factory.slot_shadow ORDER BY at DESC LIMIT 1`
    expect(row?.leads_running).toBe(5)
  })
})
