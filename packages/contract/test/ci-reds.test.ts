import { describe, expect, test } from 'bun:test'
import { failedTests } from '../src/ci-reds.ts'

/** Lines cut from real CI logs, with the times GitHub puts before them. */
const stamped = (...lines: string[]): string =>
  lines.map((line, i) => `2026-12-30T21:29:58.${1_000_000 + i}Z ${line}`).join('\n')

const WAKE = "a woken lead and its host's lead ceiling > atMost 0 lets a sleeping lead finish"

describe('bun', () => {
  test('a failure stands under its file once, though bun repeats it at the end under another one', () => {
    const log = stamped(
      '##[group]apps/server/test/leads/wake-ceiling.test.ts:',
      '      at async <anonymous> (/home/runner/work/app/app/apps/server/test/leads/wake-ceiling.test.ts:89:31)',
      `(fail) ${WAKE} [104.36ms]`,
      '##[endgroup]',
      '##[group]apps/server/test/work/vocab.test.ts:',
      '(pass) only the Issue tables keep a word list as a CHECK [3.10ms]',
      '##[endgroup]',
      '',
      '1 tests failed:',
      `(fail) ${WAKE} [104.36ms]`,
      '',
      ' 6011 pass',
      ' 1 fail',
    )
    expect(failedTests(log)).toEqual([{ file: 'apps/server/test/leads/wake-ceiling.test.ts', name: WAKE }])
  })

  test('a second bun run in the same log is read again after the repeats of the first', () => {
    const log = stamped(
      'a.test.ts:',
      '(fail) one [1.00ms]',
      '1 tests failed:',
      '(fail) one [1.00ms]',
      'b.test.tsx:',
      '(fail) two',
    )
    expect(failedTests(log)).toEqual([
      { file: 'a.test.ts', name: 'one' },
      { file: 'b.test.tsx', name: 'two' },
    ])
  })

  test('a test that failed every retry is named without the attempt it gave up on', () => {
    const log = stamped('test/r.test.ts:', '(fail) s > retry me (attempt 3) [0.03ms]')
    expect(failedTests(log)).toEqual([{ file: 'test/r.test.ts', name: 's > retry me' }])
  })
})

describe('Vitest', () => {
  const RED = '\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m '
  const CHROMIUM = '\u001b[30m\u001b[43m chromium \u001b[49m\u001b[39m '
  const THEN = '\u001b[2m > \u001b[22m'
  const banner = (title: string): string =>
    `\u001b[31m⎯⎯⎯⎯⎯⎯⎯\u001b[39m\u001b[1m\u001b[41m ${title} \u001b[49m\u001b[22m\u001b[31m⎯⎯⎯⎯⎯⎯⎯\u001b[39m`
  const NAME = 'PhotoStage from a tile > close() 60 ms after opening turns round without a jump and ends in the tile'
  const summary = '\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[31m1 failed\u001b[39m\u001b[22m'

  test('a failure of a browser run stands under its test file', () => {
    const log = stamped(
      banner('Failed Tests 1'),
      '',
      `${RED}${CHROMIUM}photo-stage.browser.test.ts${THEN}${NAME.replace(' > ', THEN)}`,
      '\u001b[31m\u001b[1mAssertionError\u001b[22m: expected 0 to be greater than or equal to 3\u001b[39m',
      '\u001b[36m \u001b[2m❯\u001b[22m photo-stage.browser.test.ts:\u001b[2m434:28\u001b[22m\u001b[39m',
      '\u001b[31m\u001b[2m⎯⎯⎯⎯⎯⎯⎯[1/1]⎯\u001b[22m\u001b[39m',
      summary,
    )
    expect(failedTests(log)).toEqual([{ file: 'photo-stage.browser.test.ts', name: NAME }])
  })

  test('no project, one without colour, and the tries of a retried test', () => {
    const log = stamped(
      banner('Failed Tests 3'),
      ' FAIL  src/a.test.ts > one',
      ' FAIL  |browser (chromium)| src/b.spec.tsx:12 > suite > two (2 times)',
      ' FAIL  src/c.test.ts > three (returns (1)) (initial run, 1st retry)',
    )
    expect(failedTests(log)).toEqual([
      { file: 'src/a.test.ts', name: 'one' },
      { file: 'src/b.spec.tsx', name: 'suite > two' },
      { file: 'src/c.test.ts', name: 'three (returns (1))' },
    ])
  })

  test('a line after FAIL that names no test file, or stands outside the block, is no failure', () => {
    const log = stamped(
      '(pass) gradeLogin: PASS > 7 d, WARN <= 7 d, FAIL <= 2 d or past, unknown = WARN [0.12ms]',
      ' FAIL <= 2 d or past, unknown = WARN',
      ' FAIL  src/a.test.ts > printed by a script',
      banner('Failed Tests 1'),
      ' FAIL <= 2 d or past, unknown = WARN',
      ' FAIL  src/a.test.ts [ src/a.test.ts ]',
      summary,
      ' FAIL  src/a.test.ts > after the figures',
    )
    expect(failedTests(log)).toEqual([])
  })
})

describe('Playwright', () => {
  test('a padded short title loses its padding, and a flaky test is one that failed', () => {
    const log = stamped(
      '  1) [polish] › e2e/polish/thumb.e2e.ts:236:3 › thumb: after the reveal at 30 seats ────────────────────',
      '',
      '    Error: expect(received).toBeLessThanOrEqual(expected)',
      '',
      '  1 flaky',
      '    [polish] › e2e/polish/thumb.e2e.ts:236:3 › thumb: after the reveal at 30 seats ─────────────────────',
    )
    expect(failedTests(log)).toEqual([{ file: 'e2e/polish/thumb.e2e.ts', name: 'thumb: after the reveal at 30 seats' }])
  })

  test('a test in a helper file, failed in two retries and listed each time, is there once with its describe', () => {
    const entry =
      '  1) [chromium] › tests/e2e/phone-fit-suite.ts:279:3 › 390 wide › every control is 44 px for a thumb '
    const log = stamped(entry, '    Error: one', '    Retry #1 ─────', '    Error: two', entry, '    Error: one')
    expect(failedTests(log)).toEqual([
      { file: 'tests/e2e/phone-fit-suite.ts', name: '390 wide › every control is 44 px for a thumb' },
    ])
  })

  test('any project name, none, and terminal colours', () => {
    const log = stamped(
      '\u001b[31m\u001b[1m  1) [screenshots] › tests/e2e/screenshots-suite.ts:10:3 › phone-dark › the peek \u001b[22m\u001b[39m',
      '\u001b[31m  2) test/ui/room.ui.ts:354:3 › rail--closed--1280--light ───\u001b[39m',
    )
    expect(failedTests(log)).toEqual([
      { file: 'tests/e2e/screenshots-suite.ts', name: 'phone-dark › the peek' },
      { file: 'test/ui/room.ui.ts', name: 'rail--closed--1280--light' },
    ])
  })

  test('a test cut off when the run stopped is no failure; one that failed before its retry was cut off is', () => {
    const log = stamped(
      '  1) [chromium] › tests/e2e/a.e2e.ts:1:1 › red ───',
      '    Error: no',
      '  2) [chromium] › tests/e2e/b.e2e.ts:2:1 › cut off ───',
      '',
      '    \u001b[31mTest was interrupted.\u001b[39m',
      '  3) [chromium] › tests/e2e/c.e2e.ts:3:1 › red, then cut off ───',
      '    Error: no',
      '    Retry #1 ───',
      '    Test was interrupted.',
    )
    expect(failedTests(log).map((t) => t.name)).toEqual(['red', 'red, then cut off'])
  })

  test('a test the run stopped before is listed in the summary only, and is no failure', () => {
    // CI run 53029410975: maxFailures 1 stopped the screenshot walk in another worker; it has no block of its own
    const log = stamped(
      '  1) [chromium] › tests/e2e/chats-strip.e2e.ts:68:1 › a plan of more than 40 changes is one bar, a shorter one keeps its squares ───',
      '    Error: expect(locator).toContainText(expected) failed',
      '',
      '  1 failed',
      '    [chromium] › tests/e2e/chats-strip.e2e.ts:68:1 › a plan of more than 40 changes is one bar, a shorter one keeps its squares ',
      '  1 interrupted',
      '    [screenshots] › tests/e2e/screenshots-suite.ts:95:5 › desktop-light › the screens, the artifact page and the open palette ',
      '  116 did not run',
    )
    expect(failedTests(log)).toEqual([
      {
        file: 'tests/e2e/chats-strip.e2e.ts',
        name: 'a plan of more than 40 changes is one bar, a shorter one keeps its squares',
      },
    ])
  })

  test('the step a test failed in is not part of its name', () => {
    const log = stamped(
      '  1) [suite] › e2e/suite/restart.e2e.ts:20:1 › a restart keeps the room › the server goes away ───',
      '    Error: no',
      '  1 failed',
      '    [suite] › e2e/suite/restart.e2e.ts:20:1 › a restart keeps the room ───',
    )
    expect(failedTests(log)).toEqual([{ file: 'e2e/suite/restart.e2e.ts', name: 'a restart keeps the room' }])
  })

  test('tests a loop declares at one line each lose their own step', () => {
    const log = stamped(
      '  1) [suite] › e2e/views.e2e.ts:10:3 › view a › open ───',
      '  2) [suite] › e2e/views.e2e.ts:10:3 › view b › open ───',
      '  2 failed',
      '    [suite] › e2e/views.e2e.ts:10:3 › view a ───',
      '    [suite] › e2e/views.e2e.ts:10:3 › view b ───',
    )
    expect(failedTests(log).map((t) => t.name)).toEqual(['view a', 'view b'])
  })
})

test('gh run view writes job and step before the time; a line of the next job is not under the last file of this one', () => {
  const log = [
    'unit (1)\tRun tests\t\uFEFF2026-12-30T21:29:58.1Z ##[group]apps/a.test.ts:',
    'unit (1)\tRun tests\t2026-12-30T21:29:58.2Z (fail) suite > one [1.00ms]',
    'unit (2)\tRun tests\t2026-12-30T21:29:58.3Z (fail) under no file [1.00ms]',
    'e2e\tUNKNOWN STEP\t2026-12-30T21:29:58.4Z   1) [chromium] › tests/e2e/x.e2e.ts:216:5 › suite › two ───',
  ].join('\n')
  expect(failedTests(log)).toEqual([
    { file: 'apps/a.test.ts', name: 'suite > one' },
    { file: 'tests/e2e/x.e2e.ts', name: 'suite › two' },
  ])
})

test('a compile error names no test', () => {
  const log = stamped(
    "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
    '(node:2356) [DEP0005] DeprecationWarning: Buffer() is deprecated',
    '##[error]Process completed with exit code 2.',
  )
  expect(failedTests(log)).toEqual([])
  expect(failedTests('')).toEqual([])
})
