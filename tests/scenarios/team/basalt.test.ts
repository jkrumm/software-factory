import { afterAll, beforeAll, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { TestCluster } from '@software-factory/tests/pg'
import { loadPageTrialConfig } from '../../../apps/server/src/adapters/basalt/trial-config.ts'
import { HcTerminals } from '../../../apps/server/src/adapters/hc/terminals.ts'
import { memberFolder } from '../../../apps/server/src/adapters/leads/member-folder.ts'
import { fileRoles } from '../../../apps/server/src/adapters/leads/roles.ts'
import { claudeCode } from '../../../apps/server/src/adapters/programs/claude-code.ts'
import {
  basaltDriftPass,
  type BasaltDriftWiring,
  driftDepsOf,
} from '../../../apps/server/src/app/loops/basalt-drift.ts'
import { teamShifts } from '../../../apps/server/src/app/team-shifts.ts'
import { teamWakes } from '../../../apps/server/src/app/team-wakes.ts'
import { teamUses } from '../../../apps/server/src/app/team.ts'
import { packetReader, shiftPacket } from '../../../apps/server/src/compose-packet.ts'
import { composeUow } from '../../../apps/server/src/compose-store.ts'
import type { ConsumerRead } from '../../../apps/server/src/domains/basalt/ports.ts'
import { fixedClock } from '../../../apps/server/src/kernel/clock.ts'
import { sequentialIds } from '../../../apps/server/src/kernel/ids.ts'
import { memberToken } from '../../../apps/server/src/kernel/member-token.ts'
import { ok } from '../../../apps/server/src/kernel/result.ts'
import { resetMigrated, startMigratedCluster } from '../../../apps/server/test/support/migrated-cluster.ts'
import { type FakeTerminal, readState, statePathOf, withState } from '../fakes/hc-state.ts'

/**
 * The Basalt Maintainer switched on (row tm-bm-live): the drift job's real record queues its wakes, the shift runner takes
 * them through the fake herdr-core with the real packet. Replayed on basalt-ui 3.13.0: a consumer's waiver commit wakes one
 * shift whose packet names one explorer, the tab is closed after the line, and a quiet day writes no shift.
 */

const MEMBER = 'basalt-maintainer'
const KEY = `team-${MEMBER}`
const ROLES = resolve(import.meta.dir, '../../../config/roles.json')
const LIBRARIES = ['basalt-ui', 'basalt-server', 'basalt-config']

let db: TestCluster
let dir: string
let statePath: string

beforeAll(async () => {
  db = await startMigratedCluster()
  await resetMigrated(db.sql)
  for (const name of [...LIBRARIES, 'argo', 'iris']) {
    await db.sql`INSERT INTO factory.planning_projects (name, repo, source, project)
      VALUES (${name}, ${`/src/${name}`}, 'file',
        ${JSON.stringify({ apiVersion: 'factory/v2', name })}::text::jsonb)`
  }
  dir = mkdtempSync(join(tmpdir(), 'team-basalt-'))
  statePath = statePathOf(join(dir, 'calls.jsonl'))
  mkdirSync(join(dir, 'team'))
  writeFileSync(join(dir, 'team', `${MEMBER}.md`), '# Basalt Maintainer\n')
  const fake = resolve(import.meta.dir, '../fakes/hc.ts')
  writeFileSync(
    join(dir, 'hc'),
    `#!/bin/sh\nFACTORY_FAKE_LOG='${join(dir, 'calls.jsonl')}' exec '${process.execPath}' '${fake}' "$@"\n`,
  )
  chmodSync(join(dir, 'hc'), 0o755)
}, 60_000)

afterAll(async () => {
  await db.stop()
  rmSync(dir, { recursive: true, force: true })
})

const tabs = (): FakeTerminal[] =>
  Object.values(readState(statePath).terminals).filter((t) => t.labels['factory.key'] === KEY)
const live = (): FakeTerminal[] => tabs().filter((t) => t.state === 'live')

test('a waiver commit wakes one shift with one explorer, its tab is closed after the line, a quiet day costs nothing', async () => {
  const clock = fixedClock(new Date(2026, 11, 5, 8))
  const uow = composeUow(db.sql)

  const consumers: Record<string, ConsumerRead> = Object.fromEntries(
    ['argo', 'iris'].map((name, n) => [
      name,
      { pins: { 'basalt-ui': '3.13.0' }, basaltHead: String(n).repeat(40), waivers: { total: 30, withUpstream: 2 } },
    ]),
  )
  const sources: BasaltDriftWiring['sources'] = {
    newest: async (library) => ok(library === 'basalt-ui' ? '3.13.0' : '1.7.0'),
    consumer: async (repo) =>
      ok(
        consumers[repo.split('/').at(-1) ?? ''] ?? {
          pins: {},
          basaltHead: null,
          waivers: { total: 0, withUpstream: 0 },
        },
      ),
    library: async () => ok({ tag: 'v3.13.0', commitsPast: 0, fragments: 0 }),
    release: async () => ok({ areas: [], notes: '' }),
    profiles: async () => ok([]),
    asked: async () => ok({ tag: 'v3.13.0', fragments: [] }),
  }
  // every consumer is on the newest version: no bump is filed, so the filing path is never entered
  const filing = {} as BasaltDriftWiring['filing']
  // before the trials' first week, so no page trial is filed either
  const trialConfig = () => loadPageTrialConfig()
  const drift = driftDepsOf({ uow, clock, wakesPerDay: 12, sources, filing, trialConfig })
  const night = async () => {
    const pass = await basaltDriftPass(drift)
    if (!pass.ok) throw new Error(pass.error.detail)
    return pass.value
  }

  const uses = teamUses({ uow, clock, ids: sequentialIds(), wakesPerDay: 12 })
  const shifts = teamShifts({
    clock,
    wakes: teamWakes({ uow, clock, wakesPerDay: 12 }),
    log: uses.log,
    terminals: new HcTerminals({
      bin: join(dir, 'hc'),
      programs: [claudeCode({ accountsFile: join(dir, 'no-accounts.json'), home: dir })],
      deliverWaitMs: 50,
      pollMs: 10,
    }),
    role: (name) => fileRoles(ROLES, ['claude-code']).role(name),
    home: async () => ok(dir),
    folder: memberFolder(join(dir, 'data')),
    account: async () => ok('default'),
    token: (member) => memberToken('owner-token-for-the-scenario', member),
    uow,
    clearAboveTokens: 175_000,
    packet: shiftPacket(packetReader({ sql: db.sql, now: () => clock.now(), cap: 12 })),
  })
  const pass = async () => {
    const out = await shifts.pass(MEMBER)
    if (!out.ok) throw new Error(out.error.detail)
    return out.value
  }

  // the baseline: stored, wakes nobody, no tab
  expect(await night()).toMatchObject({ first: true, reasons: 0 })
  expect(await pass()).toEqual({ did: 'idle' })
  expect(tabs()).toHaveLength(0)

  // the waiver commit of one consumer, read the next morning
  clock.advance(24 * 3_600_000)
  consumers.argo = {
    ...(consumers.argo as ConsumerRead),
    basaltHead: 'a'.repeat(40),
    waivers: { total: 31, withUpstream: 2 },
  }
  expect(await night()).toMatchObject({ changed: true, reasons: 1 })
  expect(await pass()).toMatchObject({ did: 'sent', shift: '1' })

  const [tab] = live()
  if (!tab) throw new Error('no tab')
  expect(tab.argv).toContain('sonnet')
  expect(tab.labels['factory.tab_name']).toBe('Basalt Maintainer')
  const [line = ''] = tab.sent
  expect(line).toStartWith('Shift 1. Wake: argo changed its basalt paths (0000000 -> aaaaaaa). Packet: ')
  const packet = readFileSync(/Packet: (.+shift-1\.md)/.exec(line)?.[1] as string, 'utf8')
  expect(packet).toContain('one Explore subagent on Haiku')
  expect(packet.split('\n').filter((row) => row.endsWith('; explore'))).toEqual([
    expect.stringMatching(/^- argo: head 0000000 -> aaaaaaa;/),
  ])

  // the line is written while the turn still runs: the tab stays until the turn has ended
  const logged = await uses.log({ member: MEMBER, shift: '1', endState: 'nothing', line: 'quiet', issues: [] })
  expect(logged.ok).toBe(true)
  await withState(statePath, (state) => {
    Object.assign(state.terminals[tab.address] as FakeTerminal, { status: { state: 'working' } })
  })
  expect(await pass()).toEqual({ did: 'idle' })
  expect(live()).toHaveLength(1)
  // text the owner typed and has not sent keeps the tab
  const box = (text: string) => `${'─'.repeat(20)}\n❯ ${text}\n${'─'.repeat(20)}`
  await withState(statePath, (state) => {
    Object.assign(state.terminals[tab.address] as FakeTerminal, { status: { state: 'done' }, screen: box('wait') })
  })
  expect(await pass()).toEqual({ did: 'idle' })
  expect(live()).toHaveLength(1)
  await withState(statePath, (state) => {
    Object.assign(state.terminals[tab.address] as FakeTerminal, { screen: box('') })
  })
  expect(await pass()).toEqual({ did: 'closed' })
  expect(live()).toHaveLength(0)

  // a quiet day: the same picture writes no wake and no shift
  clock.advance(24 * 3_600_000)
  expect(await night()).toMatchObject({ changed: false, reasons: 0 })
  expect(await pass()).toEqual({ did: 'idle' })
  expect(live()).toHaveLength(0)
  const rows: { kind: string }[] = await db.sql`SELECT kind FROM factory.team_events WHERE kind LIKE 'shift_%'`
  expect(rows.map((row) => row.kind).sort()).toEqual(['shift_logged', 'shift_started'])
}, 60_000)
