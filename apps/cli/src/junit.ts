import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_TEST_RESULTS, type TestResult } from '@software-factory/contract'
import sax from 'sax'

/** The most attempts one result counts. */
const MAX_ATTEMPTS = 1000

interface OpenCase {
  name: string
  suite: string
  file: string
  durationMs: number
  failed: boolean
  skipped: boolean
  /** failed attempts before a pass (`<flakyFailure>`, `<flakyError>`) */
  flaky: number
  /** further failed attempts of a test that failed (`<rerunFailure>`, `<rerunError>`) */
  reruns: number
}

function resultOf({ name, suite, file, durationMs, failed, skipped, flaky, reruns }: OpenCase): TestResult {
  const status = failed ? 'fail' : skipped ? 'skip' : flaky > 0 ? 'flaky' : 'pass'
  const attempts = Math.min(1 + flaky + reruns, MAX_ATTEMPTS)
  return { suite, name, ...(file === '' ? {} : { file }), status, durationMs, attempts }
}

/**
 * The test results of one JUnit XML document, in document order, one per `<testcase>`. Only a testcase's own child elements
 * count. It is `fail` when it holds a `<failure>` or an `<error>`, `skip` when it holds a `<skipped>`, `flaky` when it passed
 * but holds a `<flakyFailure>` or `<flakyError>` (an earlier attempt that failed), else `pass`; those and `<rerunFailure>` and
 * `<rerunError>` add to its attempts. Its suite is its `classname` when it has one (pytest, Bun's describe chain), else the
 * enclosing `<testsuite>`'s name. Its file is its `file` attribute (Bun), else its `classname` (Vitest, Playwright, pytest,
 * nextest's binary). A reporter's extra attributes and elements change nothing; a document that is not JUnit has none, and
 * a broken one (cut off, a control byte, two roots) gives what could be read.
 */
export function parseJunit(xml: string): TestResult[] {
  const results: TestResult[] = []
  const open: string[] = []
  const suites: string[] = []
  let current: OpenCase | undefined
  const finish = () => {
    if (current && current.name !== '') results.push(resultOf(current))
    current = undefined
  }

  const parser = sax.parser(true)
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- sax parsers are not EventTargets; onerror is their error hook
  parser.onerror = () => {
    // sax stops at the first fault unless the error is cleared (its types leave out the null)
    ;(parser as { error: Error | null }).error = null
    parser.resume()
  }
  parser.onopentag = ({ name: tag, attributes }) => {
    const parent = open.at(-1)
    open.push(tag)
    const attribute = (key: string): string => String(attributes[key] ?? '')
    if (tag === 'testsuite') suites.push(attribute('name'))
    else if (tag === 'testcase') {
      finish()
      const seconds = Number(attribute('time'))
      const classname = attribute('classname')
      current = {
        name: attribute('name'),
        suite: classname || suites.at(-1) || '',
        file: attribute('file') || classname,
        durationMs: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0,
        failed: false,
        skipped: false,
        flaky: 0,
        reruns: 0,
      }
    } else if (current && parent === 'testcase') {
      if (tag === 'failure' || tag === 'error') current.failed = true
      else if (tag === 'skipped') current.skipped = true
      else if (tag === 'flakyFailure' || tag === 'flakyError') current.flaky += 1
      else if (tag === 'rerunFailure' || tag === 'rerunError') current.reruns += 1
    }
  }
  parser.onclosetag = (tag) => {
    open.pop()
    if (tag === 'testsuite') suites.pop()
    else if (tag === 'testcase') finish()
  }
  parser.write(xml).close()
  finish()
  return results
}

/** The results of every `*.xml` file in a directory (a missing or unreadable one has none), cut at what the server takes. */
export async function collectJunit(dir: string): Promise<TestResult[]> {
  let names: string[]
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith('.xml')).sort()
  } catch {
    return []
  }
  const results: TestResult[] = []
  for (const name of names) {
    try {
      // one by one: a large file's results do not fit in an argument list
      for (const result of parseJunit(await readFile(join(dir, name), 'utf8'))) results.push(result)
    } catch {
      // a file that cannot be read is no results
    }
    if (results.length >= MAX_TEST_RESULTS) break
  }
  return results.slice(0, MAX_TEST_RESULTS).map((r) => ({
    ...r,
    suite: r.suite.slice(0, 500),
    name: r.name.slice(0, 1000),
    ...(r.file === undefined ? {} : { file: r.file.slice(0, 500) }),
  }))
}
