import { expect, test } from 'bun:test'
import {
  type Admission,
  type AdmissionRules,
  gatesPassedFindings,
  LOAD_OVER_SAMPLES,
  LOAD_WINDOW_MINUTES,
  loadOverCeilingFindings,
  OVERLOAD_KINDS,
  overloadEvidence,
  cpuAccountingLine,
  priorityLine,
  SLOT_EMPTY_MINUTES,
  SLOT_WAIT_MINUTES,
  SLOT_WAITERS,
  slotLineFindings,
} from '../../src/domains/improve/overload.ts'
import { sustainedSwapoutMb } from '../../src/domains/capacity/host.ts'
import { type SlotHold, slotHoldLines } from '../../src/domains/capacity/slots.ts'
import { MAX_TEXT_CHARS } from '@software-factory/contract'
import { evidenceHash, signalText } from '../../src/domains/improve/selfwatch.ts'
import { parsePs } from '../../src/adapters/selfwatch/overload.ts'
import type { CapacityMinute, Finding, SlotMinute } from '../../src/domains/improve/selfwatch-model.ts'

const NOW = new Date('2026-11-14T20:00:00Z')
const ago = (n: number) => new Date(NOW.getTime() - n * 60_000)
const RULES: AdmissionRules = {
  overLoad: (load, ceiling) => load > ceiling,
  sustainedLoad: { samples: 5, spanMs: 6 * 60_000, liveAfterMs: 30_000 },
  overMemory: (reading) => reading.swapoutMbPer300s > 2048 || reading.swapUsedPct > 75,
  sustainedSwapoutMb,
}
const overCeiling = (minutes: CapacityMinute[], now: Date) => loadOverCeilingFindings(minutes, RULES, now)

const minute = (over: Partial<CapacityMinute> & { at: Date }): CapacityMinute => ({
  load: 10,
  loadCeiling: 60,
  leads: 3,
  memoryUsedPct: 50,
  swapUsedPct: 10,
  swapoutMbPer300s: 0,
  compressorMib: 1000,
  pressureLevel: 1,
  ...over,
})

/** `loads[i]` is the load `loads.length - 1 - i` minutes ago: the last entry is the newest sample. */
const loads = (values: (number | null)[], ceiling: number | null = 60): CapacityMinute[] =>
  values.map((load, i) => minute({ at: ago(values.length - 1 - i), load, loadCeiling: ceiling }))

// ---- load_over_ceiling ------------------------------------------------------------------------------------------------------

const sustained = (load = 200): number[] => Array(LOAD_WINDOW_MINUTES).fill(load)

test('load_over_ceiling: a load over the ceiling for most of an hour files once, dips included', () => {
  const found = overCeiling(loads(sustained()), NOW)
  expect(found).toHaveLength(1)
  expect(found[0]?.kind).toBe('load_over_ceiling')
  expect(found[0]?.subject).toBe('host')
  expect(found[0]?.context.join('\n')).toContain('60 samples over in the last 60 minutes')
  expect(found[0]?.runSince).toEqual(ago(LOAD_WINDOW_MINUTES - 1))
  // dips, the newest sample among them, clear nothing while enough of the window is over: the same evidence
  const dipped = sustained(150).map((load, i) => (i % 6 === 5 ? 20 : load))
  const later = overCeiling(loads(dipped), NOW)
  expect(evidenceHash(later[0] as Finding)).toBe(evidenceHash(found[0] as Finding))
})

test('load_over_ceiling: a day of bursts that fall back within minutes files nothing, at any minute of it', () => {
  // the longest burst of 2026-12-23 was 13 samples; more than half of the hour over still is no overload
  const day = loads(
    Array.from({ length: 600 }, (_, i) => (i % 22 < 13 ? 55 : 25)),
    36,
  )
  for (let i = 0; i < day.length; i++) {
    const at = day[i]?.at as Date
    expect(overCeiling(day.slice(0, i + 1), at)).toEqual([])
  }
})

test('load_over_ceiling: too few samples over, missing readings or a stale host do not fire (and a calm load clears)', () => {
  expect(overCeiling(loads(Array(LOAD_OVER_SAMPLES - 1).fill(200)), NOW)).toEqual([])
  expect(overCeiling(loads(Array(LOAD_OVER_SAMPLES).fill(200)), NOW)).toHaveLength(1)
  // the ceiling is a strict bound: a load equal to it is not over it
  expect(overCeiling(loads(sustained(60)), NOW)).toEqual([])
  expect(overCeiling(loads(Array(LOAD_WINDOW_MINUTES).fill(null)), NOW)).toEqual([])
  expect(overCeiling(loads(sustained(), null), NOW)).toEqual([])
  // samples from before the window do not count
  const old = loads(sustained()).map((m, i) => (i < 30 ? { ...m, at: new Date(m.at.getTime() - 3_600_000) } : m))
  expect(overCeiling(old, NOW)).toEqual([])
  // the host loop stopped: the newest sample is not now
  expect(overCeiling(loads(sustained()), new Date(NOW.getTime() + 600_000))).toEqual([])
  // cleared: enough of the window is back under the ceiling
  expect(overCeiling(loads([...sustained(), ...Array(13).fill(30)]), NOW)).toEqual([])
})

// ---- slot_line --------------------------------------------------------------------------------------------------------------

const slots = (n: number, over: Partial<SlotMinute> = {}): SlotMinute[] =>
  Array.from({ length: n }, (_, i) => ({
    at: ago(n - 1 - i),
    liveSlots: 2,
    aimSlots: 2,
    holders: 2,
    waiters: 0,
    classWaiters: 0,
    loadTripped: false,
    ...over,
  }))

test('slot_line: more callers than eight waiting for fifteen minutes fires, and clears the minute the line shortens', () => {
  const found = slotLineFindings(slots(SLOT_WAIT_MINUTES, { waiters: SLOT_WAITERS + 1 }), NOW)
  expect(found.map((f) => f.subject)).toEqual(['waiting'])
  expect(found[0]?.title).toContain('more than eight callers')
  // the line of exactly eight, fourteen minutes of nine, or a break in it do not fire
  expect(slotLineFindings(slots(SLOT_WAIT_MINUTES, { waiters: SLOT_WAITERS }), NOW)).toEqual([])
  expect(slotLineFindings(slots(SLOT_WAIT_MINUTES - 1, { waiters: 20 }), NOW)).toEqual([])
  const broken = slots(20, { waiters: 20 })
  broken[10] = { ...(broken[10] as SlotMinute), waiters: 0 }
  expect(slotLineFindings(broken, NOW)).toEqual([])
  // cleared: the newest minute has a short line
  const clearing = slots(20, { waiters: 20 })
  clearing[19] = { ...(clearing[19] as SlotMinute), waiters: 1, holders: 2 }
  expect(slotLineFindings(clearing, NOW)).toEqual([])
  // and a slot minute from before the host loop stopped says nothing about now
  expect(slotLineFindings(slots(SLOT_WAIT_MINUTES, { waiters: 20 }), new Date(NOW.getTime() + 600_000))).toEqual([])
})

test('slot_line: a base slot empty while callers wait fires after five minutes, once per condition, and clears when the slot is taken', () => {
  const empty = slots(SLOT_EMPTY_MINUTES, { holders: 1, waiters: 2 })
  const found = slotLineFindings(empty, NOW)
  expect(found.map((f) => f.subject)).toEqual(['base_empty'])
  expect(found[0]?.title).toBe('Self-watch: a base test slot sits empty while callers wait')
  // both conditions at once are two subjects, each with its own title
  const both = slotLineFindings(slots(SLOT_WAIT_MINUTES, { holders: 1, waiters: 12 }), NOW)
  expect(both.map((f) => f.subject).sort()).toEqual(['base_empty', 'waiting'])
  // four minutes, nobody waiting, or every base slot held: no finding
  expect(slotLineFindings(slots(SLOT_EMPTY_MINUTES - 1, { holders: 1, waiters: 2 }), NOW)).toEqual([])
  expect(slotLineFindings(slots(10, { holders: 1, waiters: 0 }), NOW)).toEqual([])
  expect(slotLineFindings(slots(10, { holders: 2, waiters: 5 }), NOW)).toEqual([])
  // a tripped load tripwire holds the second step by design: those minutes are no finding
  expect(slotLineFindings(slots(10, { holders: 1, waiters: 2, loadTripped: true }), NOW)).toEqual([])
  // callers only an exclusive group holds back (an Apple step beside one) wait for the group, not for a slot
  expect(slotLineFindings(slots(10, { holders: 1, waiters: 2, classWaiters: 2 }), NOW)).toEqual([])
  // one more caller beyond them waits for a slot
  expect(slotLineFindings(slots(10, { holders: 1, waiters: 3, classWaiters: 2 }), NOW).map((f) => f.subject)).toEqual([
    'base_empty',
  ])
  // cleared: the slot was granted in the newest minute
  const granted = slots(10, { holders: 1, waiters: 2 })
  granted[9] = { ...(granted[9] as SlotMinute), holders: 2 }
  expect(slotLineFindings(granted, NOW)).toEqual([])
})

test('slot_line: the base is the aim, so one holder of an aim of 1 is no empty slot (issue 1556)', () => {
  // the aim lowered the base to 1: callers were told "all 1 slots are busy", which is the rule working
  const aimed = slots(10, { holders: 1, waiters: 13, aimSlots: 1 })
  expect(slotLineFindings(aimed, NOW)).toEqual([])
  // an aim of 1 with nobody holding is still an empty base slot, and the context names the base callers had
  const idle = slotLineFindings(slots(SLOT_EMPTY_MINUTES, { holders: 0, waiters: 3, aimSlots: 1 }), NOW)
  expect(idle.map((f) => f.subject)).toEqual(['base_empty'])
  expect(idle[0]?.context.join(' ')).toContain('0 of 1 base slots held')
  // an aim above FACTORY_SLOTS never raises the base the memory rule judges
  expect(slotLineFindings(slots(10, { holders: 2, waiters: 5, aimSlots: 4 }), NOW)).toEqual([])
})

test('slot_line: callers an exclusive group holds back do not count toward the line, and the finding names how many wait for it', () => {
  // 14 waiting, 6 of them for a group: 8 wait for a slot, which is not more than eight
  expect(slotLineFindings(slots(SLOT_WAIT_MINUTES, { waiters: 14, classWaiters: 6 }), NOW)).toEqual([])
  // 15 waiting, 6 of them for a group: 9 wait for a slot and the line fires
  const found = slotLineFindings(slots(SLOT_WAIT_MINUTES, { waiters: 15, classWaiters: 6 }), NOW)
  expect(found.map((f) => f.subject)).toEqual(['waiting'])
  expect(found[0]?.context.join(' ')).toContain('9 waiting for a slot now (6 more wait for an exclusive group)')
  // no reproduce line names the verb that does not exist
  expect(
    found.every((f) => !f.reproduce?.includes('capacity state') && f.reproduce?.includes('factory capacity get')),
  ).toBe(true)
  const empty = slotLineFindings(slots(SLOT_EMPTY_MINUTES, { holders: 1, waiters: 3, classWaiters: 1 }), NOW)
  expect(empty.every((f) => !f.reproduce?.includes('capacity state'))).toBe(true)
})

// ---- gates_passed -----------------------------------------------------------------------------------------------------------

const admit = (minutesAgo: number, issue = 'issue_1'): Admission => ({
  at: new Date(ago(minutesAgo).getTime() + 30_000),
  issue,
})

test('gates_passed: a lead admitted between two samples that both read the load over the ceiling passed the load rule', () => {
  const rows = [
    minute({ at: ago(3), load: 180, leads: 4 }),
    minute({ at: ago(2), load: 190, leads: 5 }),
    minute({ at: ago(1), load: 200, leads: 5 }),
    minute({ at: ago(0), load: 200, leads: 5 }),
  ]
  const found = gatesPassedFindings(rows, [admit(3)], RULES, NOW)
  expect(found).toHaveLength(1)
  expect(found[0]?.facts).toEqual(['a lead was admitted while the load was over its ceiling'])
  expect(found[0]?.context.join('\n')).toContain('issue_1 admitted at')
  // a load under the ceiling in the sample before: the rule had room, it let the lead in
  const under = rows.map((m, i) => (i === 0 ? { ...m, load: 10 } : m))
  expect(gatesPassedFindings(under, [admit(3)], RULES, NOW)).toEqual([])
  // no admission, no finding: leads that rose with no `admitted` event are a lead resuming from a wait, which asks no gate
  expect(gatesPassedFindings(rows, [], RULES, NOW)).toEqual([])
  // an admission with no sample on either side within a minute and a half cannot be judged
  expect(
    gatesPassedFindings(
      rows,
      [admit(3)].map((a) => ({ ...a, at: ago(40) })),
      RULES,
      NOW,
    ),
  ).toEqual([])
})

test("gates_passed: the mini's rules hold no lead on a lead host, and not the load rule a queued landing", () => {
  const rows = [3, 2, 1, 0].map((minutes) => minute({ at: ago(minutes), load: 200, swapUsedPct: 80 }))
  const facts = (exempt: 'lead_host' | 'landing') =>
    gatesPassedFindings(rows, [{ ...admit(1), exempt }], RULES, NOW)[0]?.facts
  expect(facts('lead_host')).toBeUndefined()
  expect(facts('landing')).toEqual(['a lead was admitted while swap was over its ceiling'])
})

test('gates_passed: the load rule is the tripwire: a lead admitted under a short peak was let in by the rule, only a sustained overshoot is a passed gate', () => {
  // the load over the ceiling for the sample before and the one after, but not five in a row: the tripwire (five in a row) is not tripped, the rule admits (issue 2208)
  const peak = loads([10, 10, 10, 10, 10, 51.6, 51.6, 51.6], 36)
  expect(gatesPassedFindings(peak, [admit(2)], RULES, NOW)).toEqual([])
  // five samples in a row over at the admission, and over in the sample after: the rule refused and the lead came in anyway
  const sustained = loads([10, 50, 50, 50, 50, 50, 51.6, 51.6], 36)
  const found = gatesPassedFindings(sustained, [admit(2)], RULES, NOW)
  expect(found).toHaveLength(1)
  expect(found[0]?.facts).toEqual(['a lead was admitted while the load was over its ceiling'])
  // the load fell under the ceiling by the sample after: a lead the rule let in
  expect(gatesPassedFindings(loads([50, 50, 50, 50, 50, 50, 10, 10], 36), [admit(2)], RULES, NOW)).toEqual([])
  // a gap in the minute samples is no reading of five in a row: the instant decides, as admission does
  const gap = [minute({ at: ago(30), load: 50, loadCeiling: 36 }), ...loads([50, 50, 50], 36)]
  expect(gatesPassedFindings(gap, [admit(2)], RULES, NOW)).toHaveLength(1)
})

test('gates_passed: the reading admission recorded decides: a lead admitted under the ceiling passed no gate (issue 2626)', () => {
  // five samples over the ceiling in a row, and 49.2 in the sample after: by the samples alone the rule refused
  const sustained = loads([10, 50, 50, 50, 50, 50, 49.2, 49.2], 36)
  expect(gatesPassedFindings(sustained, [admit(2)], RULES, NOW)).toHaveLength(1)
  // admission read 35.1 live (the sample before was 36.1): it was admitted under the ceiling, and the load of the next minute is not its reading
  expect(gatesPassedFindings(sustained, [{ ...admit(2), load: 35.1 }], RULES, NOW)).toEqual([])
  // admission read the load over the ceiling and let the lead in: a passed gate
  const read = gatesPassedFindings(sustained, [{ ...admit(2), load: 49 }], RULES, NOW)
  expect(read).toHaveLength(1)
  expect(read[0]?.context.join('\n')).toContain('load 49.0 at admission')
  // no reading recorded (null): the sample after stands in
  expect(gatesPassedFindings(sustained, [{ ...admit(2), load: null }], RULES, NOW)).toHaveLength(1)
  // the tripwire not tripped (a short peak): the rule admits whatever the reading
  expect(
    gatesPassedFindings(loads([10, 10, 10, 10, 10, 51.6, 51.6, 51.6], 36), [{ ...admit(2), load: 51 }], RULES, NOW),
  ).toEqual([])
})

test('gates_passed: the reading admission took is the fifth sample when the newest recorded one is a minute old (issue 8013)', () => {
  // four samples over the ceiling, then the next sample is not yet written: admission read 36.3 live, the fifth minute over
  const rows = [
    minute({ at: ago(5), load: 10, loadCeiling: 36 }),
    ...[122, 150, 113, 62].map((load, i) => minute({ at: ago(4 - i), load, loadCeiling: 36 })),
    minute({ at: ago(0), load: 36.3, loadCeiling: 36 }),
  ]
  const admitted = { at: new Date(ago(0).getTime() - 500), issue: 'issue_7956', load: 36.3 }
  expect(gatesPassedFindings(rows, [admitted], RULES, NOW)).toHaveLength(1)
  // under the ceiling live: the rule let the lead in
  expect(gatesPassedFindings(rows, [{ ...admitted, load: 35 }], RULES, NOW)).toEqual([])
})

test('gates_passed: the memory rule is its own fact of the one signal, and it clears when the window passes', () => {
  const swap = [
    minute({ at: ago(2), swapUsedPct: 80, leads: 2 }),
    minute({ at: ago(1), swapUsedPct: 82, leads: 3 }),
    minute({ at: ago(0), swapUsedPct: 82, leads: 3 }),
  ]
  expect(gatesPassedFindings(swap, [admit(2)], RULES, NOW)[0]?.facts).toEqual([
    'a lead was admitted while swap was over its ceiling',
  ])
  const swapouts = [6, 5, 4, 3, 2, 1, 0].map((n) => minute({ at: ago(n), swapoutMbPer300s: 5000 }))
  expect(gatesPassedFindings(swapouts, [admit(2)], RULES, NOW)).toHaveLength(1)

  // every gate together keeps one signal; the facts are stable, no clock in them
  const all = [
    minute({ at: ago(2), load: 100, swapUsedPct: 90, leads: 3 }),
    minute({ at: ago(1), load: 100, swapUsedPct: 90, leads: 9 }),
    minute({ at: ago(0), load: 100, swapUsedPct: 90, leads: 9 }),
  ]
  const both = gatesPassedFindings(all, [admit(2), admit(1, 'issue_2')], RULES, NOW)
  expect(both).toHaveLength(1)
  expect(both[0]?.facts).toHaveLength(2)

  // cleared: the admission is older than the ten-minute window of the newest sample
  const old = [
    minute({ at: ago(30), load: 100, leads: 3 }),
    minute({ at: ago(29), load: 100, leads: 9 }),
    minute({ at: ago(0), load: 5, leads: 9 }),
  ]
  expect(gatesPassedFindings(old, [admit(30)], RULES, NOW)).toEqual([])
  // under every ceiling: nothing, and a stale host says nothing
  expect(gatesPassedFindings([minute({ at: ago(1) }), minute({ at: ago(0) })], [admit(1)], RULES, NOW)).toEqual([])
  expect(gatesPassedFindings(all, [admit(1)], RULES, new Date(NOW.getTime() + 600_000))).toEqual([])
  expect(gatesPassedFindings([], [admit(1)], RULES, NOW)).toEqual([])
})

test('gates_passed: a swapout burst the gate window averages away is no passed gate, and the recorded reading decides (issue 3967)', () => {
  // the samples of 2026-12-01: quiet, then two minutes of 3236 and 2689; the five-minute figure stays under 2048
  const burst = [0, 0, 0, 0, 3236, 2689, 0].map((swapoutMbPer300s, i) => minute({ at: ago(6 - i), swapoutMbPer300s }))
  const admitted = admit(2)
  expect(gatesPassedFindings(burst, [admitted], RULES, NOW)).toEqual([])
  const under = { swapoutMbPer300s: 647, swapUsedPct: 20.1 }
  expect(gatesPassedFindings(burst, [{ ...admitted, memory: under }], RULES, NOW)).toEqual([])
  // admission read it over the ceiling and let the lead in, whatever the samples say
  const found = gatesPassedFindings(burst, [{ ...admitted, memory: { ...under, swapoutMbPer300s: 3000 } }], RULES, NOW)
  expect(found[0]?.context.join('\n')).toContain('swapouts 3000 MiB/300s at admission')
})

// ---- the evidence block ----------------------------------------------------------------------------------------------------

const PS = [
  '    1  31  0.0   9000 /sbin/launchd',
  '  411  31 45.2 420000 /opt/homebrew/opt/postgresql@17/bin/postgres -D /opt/homebrew/var/postgresql@17',
  '  412  20  1.0  80000 postgres: factory factory 127.0.0.1(5) idle',
  '  900  31 12.5 300000 bun /Users/x/.software-factory/releases/abc/apps/door/src/main.ts',
  '  777  31 60.0 700000 bun run apps/server/src/main.ts',
  ' 5001  46 80.0 900000 /Users/x/.local/share/claude/versions/2.1/claude --dangerously-skip-permissions',
  ' 5002  46  2.0  50000 git status --porcelain',
  'junk line that is no process',
].join('\n')

test('parsePs reads the priority, the CPU share and the size, and skips what is no process line', () => {
  const rows = parsePs(PS)
  expect(rows).toHaveLength(7)
  expect(rows[1]).toEqual({
    pid: 411,
    pri: 31,
    pcpu: 45.2,
    rssMib: Math.round(420000 / 1024),
    command: '/opt/homebrew/opt/postgresql@17/bin/postgres -D /opt/homebrew/var/postgresql@17',
  })
})

test('priorityLine sets the server, the door and Postgres against a lead, and says what it did not find', () => {
  const line = priorityLine(parsePs(PS), 777)
  expect(line).toContain('the server: 31')
  expect(line).toContain('the door: 31')
  expect(line).toContain('postgres: 20/31 (2 processes)')
  expect(line).toContain("a lead's claude: 46")
  expect(priorityLine(parsePs(PS), 12345)).toContain('the server: not found')
  expect(priorityLine([], 1)).toContain('the door: not found')
})

test('overloadEvidence: slot lines with reasons, queue by reason, host memory, the busiest processes, priorities, deploys', () => {
  const lines = overloadEvidence({
    now: NOW,
    slotLines: [
      'test slot wait "make check": waiting for memory: needs 6.0 GiB',
      'test slot 1 held by "make e2e" for 20 min, limit 30 min',
    ],
    queue: [
      { kind: 'memory', count: 3, since: ago(40) },
      { kind: 'load', count: 2, since: ago(5) },
    ],
    cpu: {
      minutes: 10,
      rows: [
        { class: 'step', repo: 'shutterflow', cpuMs: 600_000 },
        { class: 'lead', repo: 'shutterflow', cpuMs: 3_000_000 },
        { class: 'system', repo: null, cpuMs: 1_200_000 },
      ],
      host: { samples: 10, idlePct: 5, userPct: 80, sysPct: 15 },
    },
    cores: 12,
    host: minute({
      at: ago(1),
      load: 187.5,
      memoryUsedPct: 91,
      compressorMib: 9120,
      swapUsedPct: 62,
      swapoutMbPer300s: 3100,
    }),
    ps: { rows: parsePs(PS) },
    serverPid: 777,
    deployLines: {
      lines: ['2026-11-14T19:00:00Z start pid=1', '2026-11-14T19:03:00Z end pid=1 rc=0 unreachable_s=40'],
    },
  })
  const text = lines.join('\n')
  expect(text).toContain('Test slot lines (2):')
  expect(text).toContain('waiting for memory: needs 6.0 GiB')
  expect(text).toContain('Queue by reason: memory 3 (oldest 40 min), load 2 (oldest 5 min)')
  expect(text).toContain('load 187.5 (ceiling 60)')
  expect(text).toContain('memory used 91%')
  expect(text).toContain('compressor 9120 MiB')
  expect(text).toContain('swap 62%')
  // the groups ranked by CPU, as cores over the window: 3 000 000 ms over 10 minutes is 5 cores
  expect(text).toContain('over the last 10 host minutes')
  expect(text).toContain('lead shutterflow 5 cores, system 2 cores, step shutterflow 1 cores')
  // busy 95 % of 12 cores is 11.4; the groups account for 8 (4 800 000 ms over 10 minutes); the 3.4 left are unattributed
  expect(text).toContain(
    'CPU accounting: host 95% busy (user 80%, system 15%, idle 5%) over 10 host minutes = 11.4 of 12 cores; the sampled processes account for 8 cores, 3.4 cores (30%) are unattributed',
  )
  expect(text).toContain('The 7 busiest processes of 7')
  expect(text).toContain('Scheduling priority (ps -o pri')
  expect(text).toContain('unreachable_s=40')
  // the busiest first: the lead's claude (80 %) before postgres (45 %)
  expect(text.indexOf('pid=5001 pri=46 cpu=80%')).toBeLessThan(text.indexOf('pid=411 pri=31 cpu=45.2%'))
  // never more than fifteen processes, and a ps that failed is said, not hidden
  const many = Array.from({ length: 40 }, (_, i) => `${100 + i} 31 ${i}.0 1024 proc${i}`).join('\n')
  const capped = overloadEvidence({
    now: NOW,
    slotLines: [],
    queue: [],
    cpu: null,
    host: null,
    ps: { rows: parsePs(many) },
    serverPid: 1,
    deployLines: { lines: [] },
  })
  expect(capped.filter((line) => line.startsWith('- process pid='))).toHaveLength(15)
  const failed = overloadEvidence({
    now: NOW,
    slotLines: [],
    queue: [],
    cpu: null,
    host: null,
    ps: { failure: 'ps took longer than 20 s' },
    serverPid: 1,
    deployLines: { lines: [] },
  })
  expect(failed.join('\n')).toContain('Processes: not read: ps took longer than 20 s')
  expect(failed.join('\n')).toContain('Queue by reason: nothing queued')
  expect(failed.join('\n')).toContain('Host: no sample')
  expect(failed.join('\n')).toContain('CPU by class and repo: no host minutes read')
  expect(failed.join('\n')).toContain('CPU accounting: no host CPU split read')
  // a deploy log that cannot be read is said, not shown as no deploy lines
  const unread = overloadEvidence({
    now: NOW,
    slotLines: [],
    queue: [],
    cpu: null,
    host: null,
    ps: { rows: [] },
    serverPid: 1,
    deployLines: { failure: 'EISDIR: illegal operation on a directory' },
  })
  expect(unread.join('\n')).toContain('Last deploy lines: not read: EISDIR')
  expect(unread.join('\n')).not.toContain('none read')
})

test('cpuAccountingLine: the remainder never goes negative, and an unknown core count is said', () => {
  const window = {
    minutes: 2,
    rows: [{ class: 'lead', repo: 'app', cpuMs: 600_000 }],
    host: { samples: 2, idlePct: 90, userPct: 8, sysPct: 2 },
  }
  // 10 % of 4 cores is 0.4 busy against 5 attributed: 0 unattributed
  expect(cpuAccountingLine(window, 4)).toContain('0 cores (0%) are unattributed')
  expect(cpuAccountingLine(window, undefined)).toContain('the core count is unknown')
  expect(cpuAccountingLine({ ...window, host: null }, 4)).toBe('- CPU accounting: no host CPU split read')
  // no class minute in the window: nothing to net the host's busy CPU against, never "everything unattributed"
  expect(cpuAccountingLine({ ...window, minutes: 0, rows: [] }, 4)).toBe('- CPU accounting: no host CPU split read')
  // class minutes whose rows carry no CPU (the first snapshot after a restart): the same
  expect(cpuAccountingLine({ ...window, minutes: 1, rows: [] }, 4)).toBe('- CPU accounting: no host CPU split read')
})

test('a signal carries the evidence block after the eight lines, which never move the evidence hash', () => {
  const [found] = overCeiling(loads(Array(LOAD_WINDOW_MINUTES).fill(200)), NOW)
  const finding = found as Finding
  const withEvidence: Finding = { ...finding, evidence: ['Evidence at the time of filing:', '  a line'] }
  expect(evidenceHash(withEvidence)).toBe(evidenceHash(finding))
  const text = signalText(withEvidence, 'software-factory')
  expect(text).toContain('Evidence at the time of filing:')
  expect(text.indexOf('Reproduce:')).toBeLessThan(text.indexOf('Evidence at the time of filing:'))
  expect(signalText(finding, 'software-factory')).not.toContain('Evidence at the time')
  expect(OVERLOAD_KINDS.has(finding.kind)).toBe(true)
  expect([...OVERLOAD_KINDS].sort()).toEqual(['gates_passed', 'load_over_ceiling', 'slot_line'])
})

const heldFor = (name: string, from: number, to: number | null, over: Partial<SlotHold> = {}): SlotHold => ({
  name,
  cwd: null,
  host: null,
  grantedAt: ago(from),
  leasedUntil: ago((to ?? 0) - 0.5),
  releasedAt: to === null ? null : ago(to),
  ...over,
})

test('slotHoldLines: every hold that overlapped the window, with its grant and release; a lapsed lease is said', () => {
  const lines = slotHoldLines(
    [
      heldFor('before', 30, 11),
      heldFor('over the start', 14, 8),
      heldFor('short', 6, 5.5, { cwd: '/src/app/', host: 'vps' }),
      heldFor('still', 3, null),
      heldFor('lapsed unclosed', 9, null, { leasedUntil: ago(7) }),
      heldFor('after', -1, -2),
      heldFor('the day before', 24 * 60, 9),
    ],
    ago(10),
    NOW,
  )
  expect(lines).toEqual([
    'Test slot holds from 2026-11-14T19:50:00.000Z to 2026-11-14T20:00:00.000Z (grant-release, UTC): 5',
    'held "the day before" at 2026-11-13T20:00:00Z-19:51:00',
    'held "over the start" at 19:46:00-19:52:00',
    'held "lapsed unclosed" at 19:51:00-19:53:00 (lease ended)',
    'held "short" in app on the VPS at 19:54:00-19:54:30',
    'held "still" at 19:57:00-still held',
  ])
  expect(slotHoldLines([], ago(10), NOW)[0]).toEndWith('(grant-release, UTC): none')
})

test('the holds of a busy run all reach the signal text, which stays under its limit; past the bound the rest is counted', () => {
  const busy = Array.from({ length: 200 }, (_, i) => heldFor(`make step-${i % 12}`, 10 - i / 40, 9 - i / 40))
  const finding = overCeiling(loads(Array(LOAD_WINDOW_MINUTES).fill(200)), NOW)[0] as Finding
  const text = (holdLines: string[]) =>
    signalText(
      {
        ...finding,
        evidence: overloadEvidence({
          now: NOW,
          slotLines: [],
          holdLines,
          queue: [],
          cpu: null,
          host: null,
          ps: { rows: parsePs(PS) },
          serverPid: 777,
          deployLines: { lines: [] },
        }),
      },
      'software-factory',
    )
  const all = text(slotHoldLines(busy, ago(10), NOW))
  expect(all.match(/\d\d:\d\d:\d\d-\d\d:\d\d:\d\d/g)).toHaveLength(200)
  expect(all.length).toBeLessThan(MAX_TEXT_CHARS)
  const cut = slotHoldLines(busy, ago(10), NOW, 500)
  const listed = cut.join('\n').match(/\d\d:\d\d:\d\d-\d\d:\d\d:\d\d/g)?.length ?? 0
  expect(cut.at(-1)).toBe(`${200 - listed} more holds not listed here (factory.slot_holds has them all)`)
})

test('a hold in a directory or under a name that reads like a secret keeps its times; a real credential is still redacted', () => {
  const lines = overloadEvidence({
    now: NOW,
    slotLines: [],
    holdLines: slotHoldLines(
      [
        heldFor('bun test', 6, 5, { cwd: '/src/oauth-gateway' }),
        heldFor('token', 4, 3),
        heldFor('curl --token=hunter2hunter2', 2, 1),
      ],
      ago(10),
      NOW,
    ),
    queue: [],
    cpu: null,
    host: null,
    ps: { rows: [] },
    serverPid: 1,
    deployLines: { lines: [] },
  })
  expect(lines).toContain('- held "bun test" in oauth-gateway at 19:54:00-19:55:00')
  expect(lines).toContain('- held "token" at 19:56:00-19:57:00')
  expect(lines.join('\n')).not.toContain('hunter2hunter2')
  expect(lines.join('\n')).toContain('19:58:00-19:59:00')
})

test('overloadEvidence: a credential in a command line or a log line never reaches the signal text', () => {
  const text = overloadEvidence({
    now: NOW,
    slotLines: [],
    queue: [],
    cpu: null,
    host: null,
    ps: {
      rows: parsePs(
        ' 900 31 5.0 1024 curl -H Authorization: Bearer abcdef0123456789abcdef --token=hunter2hunter2 https://u:pw@example.com',
      ),
    },
    serverPid: 1,
    deployLines: { lines: ['2026-11-14T19:00:00Z start pid=1 API_KEY=sk-abcdefghijklmnop'] },
  }).join('\n')
  expect(text).toContain('pid=900')
  expect(text).not.toContain('abcdef0123456789abcdef')
  expect(text).not.toContain('hunter2hunter2')
  expect(text).not.toContain('u:pw@')
  expect(text).not.toContain('sk-abcdefghijklmnop')
})
