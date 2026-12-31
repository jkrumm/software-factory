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
