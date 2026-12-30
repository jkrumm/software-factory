import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { bearer } from '../harness.ts'
import { type Lab, startLab } from '../planning/lab.ts'

/** The cost ledger of `factory slot run` and the grant rule that follows free memory: two base slots, never more. */
let lab: Lab

beforeAll(async () => {
  lab = await startLab({
    repos: { app: { project: 'apiVersion: factory/v2\nname: app\nslots: { run: 1m }\n' } },
    env: { FACTORY_SLOTS: '2' },
    slotAim: 2,
  })
  await lab.cli(['project', 'sync'])
  // a host sample exists: the fake host shows about 11 GiB in use of 32 GiB
  expect((await lab.cli(['loop', 'run', 'host'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const env = { FACTORY_SLOT_POLL_MS: '50', FACTORY_SLOT_ACTIVE: '' }
const sql = () => lab.world.db.sql
const granted = async (): Promise<number> => {
  const [row] = await sql()`SELECT count(*)::int AS n FROM factory.capacity_slots WHERE slot IS NOT NULL`
  return row.n
}
const learn = async (name: string, peak: number) => {
  await sql()`
    INSERT INTO factory.step_costs (at, name, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code)
    VALUES (now(), ${name}, ${peak}, 1, 1000, 0, 0)`
}

/**
 * Runs two named callers at once; returns the highest number of granted rows seen and the order the commands ran in.
 * With `untilBoth` each command holds until the two were seen running side by side (or 10 s passed), so a late
 * second CLI on a loaded runner still overlaps; without it each command runs for 1 s.
 */
async function race(first: string, second: string, { untilBoth = false } = {}) {
  const order = join(lab.root, `order-${first}-${second}`)
  const both = `${order}-both`
  const hold = untilBoth ? `i=0; while [ ! -e ${both} ] && [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done` : 'sleep 1'
  const script = (word: string) => `echo start-${word} >> ${order}; ${hold}; echo end-${word} >> ${order}`
  const a = lab.cli(['slot', 'run', '--name', first, '--', 'sh', '-c', script('a')], env)
  for (let i = 0; i < 60 && (await granted()) === 0; i++) await Bun.sleep(50)
  const b = lab.cli(['slot', 'run', '--name', second, '--', 'sh', '-c', script('b')], env)
  let most = 0
  const results: Promise<unknown>[] = [a, b]
  let done = false
  void Promise.all(results).then(() => {
    done = true
  })
  // oxlint-disable-next-line eslint/no-unmodified-loop-condition -- done is set by the promise callback above; the loop reads it after each await
  while (!done) {
    most = Math.max(most, await granted())
    // a slot is granted before its command starts: release only once both commands have written their start
    const started = (await Bun.file(order).exists()) ? await Bun.file(order).text() : ''
    if (untilBoth && most >= 2 && started.includes('start-a') && started.includes('start-b')) await Bun.write(both, '')
    await Bun.sleep(40)
  }
  return {
    most,
    lines: (await Bun.file(order).text()).trim().split('\n'),
    codes: (await Promise.all([a, b])).map((r) => r.code),
  }
}

test('two steps that would not fit together do not overlap although a second slot is free', async () => {
  await learn('heavy', 18_000)
  const { most, lines, codes } = await race('heavy', 'heavy')
  expect(codes).toEqual([0, 0])
  expect(most).toBe(1)
  expect(lines).toEqual(['start-a', 'end-a', 'start-b', 'end-b'])
}, 30_000)

test('a step with a small learned peak runs beside a heavy one', async () => {
  await learn('light', 100)
  const { most, lines } = await race('heavy', 'light', { untilBoth: true })
  expect(most).toBe(2)
  expect(lines.slice(0, 2).sort()).toEqual(['start-a', 'start-b'])
}, 30_000)

test('a waiter says why it waits', async () => {
  const holder = lab.cli(['slot', 'run', '--name', 'heavy', '--', 'sleep', '2'], env)
  for (let i = 0; i < 60 && (await granted()) === 0; i++) await Bun.sleep(50)
  const waiter = await lab.cli(['slot', 'run', '--name', 'heavy', '--', 'true'], {
    ...env,
    FACTORY_SLOT_WAIT_MS: '400',
  })
  expect(waiter.err).toContain('queued for a test slot (waiting for memory: needs 17.6 GiB')
  await holder
}, 30_000)

test('a finished step leaves a row in the ledger with its duration, wait, size and cpu', async () => {
  const result = await lab.cli(['slot', 'run', '--name', 'ledgered', '--', 'sh', '-c', 'sleep 1; exit 3'], env)
  expect(result.code).toBe(3)
  const rows = await sql()`
    SELECT name, repo, peak_rss_mib, cpu_seconds, duration_ms, wait_ms, exit_code, cwd
    FROM factory.step_costs WHERE name = 'ledgered'`
  expect(rows).toHaveLength(1)
  const row = rows[0]
  expect(Number(row.duration_ms)).toBeGreaterThanOrEqual(900)
  expect(Number(row.wait_ms)).toBeGreaterThanOrEqual(0)
  expect(row.peak_rss_mib).not.toBeNull()
  expect(row.cpu_seconds).not.toBeNull()
  expect(row.exit_code).toBe(3)
  // the directory the step ran in: what ties it to a lead's worktree
  expect(typeof row.cwd).toBe('string')
}, 30_000)

test('a finished merge-lock call leaves a row with when it asked, got the window and gave it back', async () => {
  const locks = { FACTORY_DEPLOY_LOCK_DIR: join(lab.root, 'locks') }
  const result = await lab.cli(['merge-lock', '--project', 'app', '--', 'sh', '-c', 'sleep 1; exit 2'], locks)
  expect(result.code).toBe(2)
  const rows = await sql()`
    SELECT project, cwd, requested_at, acquired_at, released_at, exit_code FROM factory.merge_windows`
  expect(rows).toHaveLength(1)
  const row = rows[0]
  expect([row.project, row.exit_code, typeof row.cwd]).toEqual(['app', 2, 'string'])
  expect(row.acquired_at.getTime()).toBeGreaterThanOrEqual(row.requested_at.getTime())
  expect(row.released_at.getTime() - row.acquired_at.getTime()).toBeGreaterThanOrEqual(900)
}, 30_000)

test('POST /merge-windows stores what refused a window, and nulls for a report without it', async () => {
  const at = new Date().toISOString()
  const report = async (project: string, refusal: object) => {
    const response = await fetch(`${lab.server.url}/merge-windows`, {
      method: 'POST',
      headers: { ...bearer(), 'content-type': 'application/json' },
      body: JSON.stringify({ project, requestedAt: at, acquiredAt: at, releasedAt: at, exitCode: 1, ...refusal }),
    })
    expect(response.status).toBe(200)
  }
  await report('refused', { step: 'ci', head: 'a'.repeat(40), allowRed: false, noCi: true, enteredGreen: false })
  await report('proven', { exitCode: 0, step: null, enteredGreen: false, ci: 'proven-tree' })
  await report('silent', {})
  const rows = await sql()`
    SELECT project, step, head, allow_red, no_ci, entered_green, ci
    FROM factory.merge_windows WHERE project IN ('refused', 'proven', 'silent') ORDER BY project`
  const silent = { step: null, head: null, allow_red: null, no_ci: null, entered_green: null, ci: null }
  expect([...rows]).toEqual([
    { ...silent, project: 'proven', entered_green: false, ci: 'proven-tree' },
    {
      project: 'refused',
      step: 'ci',
      head: 'a'.repeat(40),
      allow_red: false,
      no_ci: true,
      entered_green: false,
      ci: null,
    },
    { ...silent, project: 'silent' },
  ])
})

test('a nested pass-through records nothing', async () => {
  const result = await lab.cli(['slot', 'run', '--name', 'nested', '--', 'true'], { ...env, FACTORY_SLOT_ACTIVE: '1' })
  expect(result.code).toBe(0)
  expect(await sql()`SELECT 1 FROM factory.step_costs WHERE name = 'nested'`).toHaveLength(0)
})

test('the JUnit a step leaves in FACTORY_JUNIT_DIR is stored with its cost; a step with none stores no results', async () => {
  const xml =
    '<testsuites><testsuite name="a.test.ts"><testcase name="ok" classname="" time="0.5"/>' +
    '<testcase name="bad" time="0.1"><failure message="x"/></testcase>' +
    '<testcase name="later"><skipped/></testcase>' +
    '<testcase name="again" file="a.test.ts"><flakyFailure/><flakyFailure/></testcase></testsuite></testsuites>'
  const written = join(lab.root, 'unit.xml')
  await Bun.write(written, xml)
  const result = await lab.cli(
    ['slot', 'run', '--name', 'with-junit', '--', 'sh', '-c', `cp ${written} "$FACTORY_JUNIT_DIR/unit.xml"; exit 1`],
    env,
  )
  expect(result.code).toBe(1)
  const passes = await sql()`
    SELECT k.test_suite_name AS suite, k.test_case_name AS name, k.test_case_file AS file, c.test_results AS stored
    FROM factory.test_passes p JOIN factory.step_costs c ON c.id = p.step_cost_id JOIN factory.test_cases k ON k.id = ANY(p.passed)
    WHERE c.name = 'with-junit'`
  expect([...passes]).toEqual([{ suite: 'a.test.ts', name: 'ok', file: null, stored: 4 }])
  const rows = await sql()`
    SELECT t.test_suite_name AS suite, t.test_case_name AS name, t.test_case_result_status AS status, t.duration_ms,
      t.test_case_file AS file, t.attempts, c.test_results AS stored
    FROM factory.test_notable t JOIN factory.step_costs c ON c.id = t.step_cost_id
    WHERE c.name = 'with-junit' ORDER BY t.id`
  expect(
    rows.map((r: Record<string, unknown>) => [
      r.suite,
      r.name,
      r.status,
      Number(r.duration_ms),
      r.file,
      r.attempts,
      r.stored,
    ]),
  ).toEqual([
    ['a.test.ts', 'bad', 'fail', 100, null, 1, 4],
    ['a.test.ts', 'later', 'skip', 0, null, 1, 4],
    ['a.test.ts', 'again', 'flaky', 0, 'a.test.ts', 3, 4],
  ])
  await lab.cli(['slot', 'run', '--name', 'no-junit', '--', 'true'], env)
  expect(
    await sql()`SELECT 1 FROM factory.step_costs c WHERE c.name = 'no-junit' AND (c.test_results > 0
      OR EXISTS (SELECT 1 FROM factory.test_notable t WHERE t.step_cost_id = c.id)
      OR EXISTS (SELECT 1 FROM factory.test_passes p WHERE p.step_cost_id = c.id))`,
  ).toHaveLength(0)
}, 30_000)
