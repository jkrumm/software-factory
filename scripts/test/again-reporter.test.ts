import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import type { TestCase, TestResult } from '@playwright/test/reporter'
import AgainReporter from '../../tests/e2e/again-reporter.ts'

const E2E = join(import.meta.dir, '..', '..', 'tests', 'e2e')
const out = spyOn(process.stdout, 'write')

afterEach(() => out.mockClear())

function printed(...runs: [title: string, status: TestResult['status'], file?: string][]): string {
  out.mockImplementation(() => true)
  const reporter = new AgainReporter()
  for (const [title, status, file = 'work.e2e.ts'] of runs)
    reporter.onTestEnd(
      { title, location: { file: join(E2E, file), line: 1, column: 1 } } as TestCase,
      { status } as TestResult,
    )
  reporter.onEnd()
  return out.mock.calls.map((call) => String(call[0])).join('')
}

describe('the line a red browser run ends with', () => {
  test('names the first failed test and its file', () => {
    expect(
      printed(
        ['opens', 'passed'],
        ['shows the list of work', 'timedOut', 'wide/walk.e2e.ts'],
        ['a later red test', 'failed'],
      ),
    ).toBe('==> this test again: make e2e E2E_FILES="wide/walk" E2E_TEST="shows the list of work"\n')
  })

  test('cuts a title before an apostrophe', () => {
    expect(printed(["shows the owner's list", 'failed'])).toBe(
      '==> this test again: make e2e E2E_FILES="work" E2E_TEST="shows the owner"\n',
    )
  })

  test('names the file alone when a dollar sign leaves too few words', () => {
    expect(printed(['costs $4 a day', 'failed'])).toBe('==> this test again: make e2e E2E_FILES="work"\n')
  })

  test('is not printed by a green run', () => {
    expect(printed(['opens', 'passed'], ['is not run here', 'skipped'])).toBe('')
  })
})
