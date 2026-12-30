import { relative } from 'node:path'
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter'

// What a shell, make or the line's own double quotes would read as their own: the title is cut before the first of them.
const UNSAFE = /[$'"`\\#]/
// Fewer words than this would match many tests, so the line names the file alone.
const LEAST = 8

/** After a red run, the line that repeats its first failed test alone (`make e2e` with E2E_TEST). */
export default class AgainReporter implements Reporter {
  private first: TestCase | undefined

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status === 'failed' || result.status === 'timedOut') this.first ??= test
  }

  onEnd(): void {
    if (!this.first) return
    const file = relative(import.meta.dir, this.first.location.file).replace(/\.e2e\.ts$/, '')
    const words = (this.first.title.split(UNSAFE, 1)[0] ?? '').trim()
    const one = words.length < LEAST ? '' : ` E2E_TEST="${words}"`
    process.stdout.write(`==> this test again: make e2e E2E_FILES="${file}"${one}\n`)
  }
}
