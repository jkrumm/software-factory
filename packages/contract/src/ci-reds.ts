import { cleanText } from './intake.ts'
import { scrubKeys } from './scrub-keys.ts'

/** One test a CI job's log says failed: its file as the log writes it, without line and column, and its full name. */
export interface FailedTest {
  file: string
  name: string
}

const CI_NAME_CHARS = 500

/**
 * A job's, file's or test's name as the CI ledger stores it, and as a land looks its own test up. It is code (a repo's own
 * names), so only keys whose shape says who issued them are taken out: the server's full `scrub` would take a long snapshot
 * name for a token and store two tests as one.
 */
export const storedCiName = (text: string): string => scrubKeys(cleanText(text)).slice(0, CI_NAME_CHARS)

/** What `gh run view --log` puts before a line (job and step), and the time GitHub puts before every line. */
const GH_COLUMNS = /^([^\t]*\t[^\t]*\t)(?=\uFEFF?\d{4}-\d\d-\d\dT)/
const STAMP = /^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/
// oxlint-disable-next-line no-control-regex -- terminal colours and other control characters are what is removed
const TERMINAL = /\u001b\[[0-9;?]*[A-Za-z]|[\u0000-\u0008\u000b-\u001f\u007f]/g

/** `[chromium] › tests/e2e/x.e2e.ts:216:5 › suite › test`; a config with one unnamed project prints no brackets. */
const PLAYWRIGHT_TEST = String.raw`(?:\[[^\]]*\] › )?(\S[^›]*?\.[cm]?[jt]sx?):(\d+:\d+) › (.+)$`
/** An entry of the numbered list, which carries the errors. */
const PLAYWRIGHT_ENTRY = new RegExp(String.raw`^\s+\d+\) ${PLAYWRIGHT_TEST}`)
/** The same test in the closing summary, where the name never carries the step it failed in. */
const PLAYWRIGHT_SUMMARY = new RegExp(String.raw`^\s{4}${PLAYWRIGHT_TEST}`)
/** A short title is filled up to the terminal's width. */
const PADDING = /\s*─*\s*$/
const PLAYWRIGHT_RETRY = /^\s+Retry #\d+/
const PLAYWRIGHT_INTERRUPTED = /^\s+Test was interrupted\./

const BUN_FILE = /^(?:##\[group\])?(\S+[._](?:test|spec)\.[cm]?[jt]sx?):\s*$/
const BUN_FAIL = /^\(fail\) (.+)$/
const BUN_TIME = /\s*\[[\d.]+\s?(?:ns|µs|us|ms|s|m)\]\s*$/
/** A test with retries names the try it gave up on. */
const BUN_ATTEMPT = /\s*\(attempt \d+\)$/
const BUN_REPEAT = /^\s*\d+ tests? failed:\s*$/

/** Vitest lists its failures under this banner, up to its closing figures or its next banner. */
const VITEST_BLOCK = /^⎯+ Failed Tests \d+ ⎯+/
const VITEST_END = /^⎯+ [A-Za-z ]+?(?: \d+)? ⎯+|^\s*Test Files\s/
/**
 * ` FAIL   chromium  a.browser.test.ts > suite > test`: the project's name may be absent, or stand between bars without
 * colour. A line after FAIL that names no test file is no failure.
 */
const VITEST_FAIL = /^ FAIL +(?:\S.*? )??([^\s|]+[._](?:test|spec)\.[cm]?[jt]sx?)(?::\d+)? > (.+)$/
/** Which try of a retried or repeated test gave the error, or how often it did. */
const VITEST_ATTEMPT =
  / \((?:(?:\d+ times(?: in )?)?(?:initial run|\d+(?:st|nd|rd|th) (?:retry|repeat)(?: of \d+(?:st|nd|rd|th) repeat)?)?(?:, )?)+\)$/

/** An entry of Playwright's numbered list while its block is read. */
interface Entry {
  file: string
  place: string
  name: string
}

/**
 * The tests a CI job's log says failed, each once, in the log's order; an empty list when it names none (a type error, a
 * job that never got to its tests). Reads the three shapes our CI writes: Playwright's numbered list, bun's `(fail)`
 * lines and Vitest's "Failed Tests" block, from GitHub's own log or from `gh run view --log-failed`. A test that failed and then passed on a retry is in it:
 * Playwright lists it, and with `failOnFlakyTests` it is what turned the run red.
 */
export function failedTests(log: string): FailedTest[] {
  const found: Entry[] = []
  // tests declared in a loop stand at one place, so a place has several names
  const summary = new Map<string, string[]>()
  let columns = ''
  let bunFile: string | null = null
  let vitest = false
  // the numbered entry whose block is being read, until its first retry: what an interruption takes back
  let open: Entry | null = null

  for (const raw of log.split('\n')) {
    const own = GH_COLUMNS.exec(raw)?.[1]
    if (own !== undefined && own !== columns) {
      // another job or step: its lines stand under no file yet
      columns = own
      bunFile = null
      vitest = false
      open = null
    }
    const line = raw
      .slice(own?.length ?? 0)
      .replace(STAMP, '')
      .replace(TERMINAL, '')

    if (VITEST_BLOCK.test(line)) {
      vitest = true
      continue
    }
    if (VITEST_END.test(line)) vitest = false
    const red = vitest ? VITEST_FAIL.exec(line) : null
    if (red) {
      found.push({ file: red[1] ?? '', place: '', name: (red[2] ?? '').replace(VITEST_ATTEMPT, '').trim() })
      continue
    }

    const entry = PLAYWRIGHT_ENTRY.exec(line)
    if (entry) {
      open = entryOf(entry)
      found.push(open)
      continue
    }
    const summed = PLAYWRIGHT_SUMMARY.exec(line)
    if (summed) {
      const { file, place, name } = entryOf(summed)
      const key = `${file}:${place}`
      summary.set(key, [...(summary.get(key) ?? []), name])
      open = null
      continue
    }
    if (open && PLAYWRIGHT_RETRY.test(line)) open = null
    if (open && PLAYWRIGHT_INTERRUPTED.test(line)) {
      // cut off when the run stopped at another test's failure: it did not fail
      found.splice(found.indexOf(open), 1)
      open = null
      continue
    }

    const file = BUN_FILE.exec(line)?.[1]
    if (file) {
      bunFile = file
      continue
    }
    // bun repeats every failure at the end, under whichever file came last
    if (BUN_REPEAT.test(line)) bunFile = null
    const failed = BUN_FAIL.exec(line)?.[1]
    if (failed && bunFile) {
      const name = failed.replace(BUN_TIME, '').replace(BUN_ATTEMPT, '').trim()
      if (name) found.push({ file: bunFile, place: '', name })
    }
  }

  const once = new Map<string, FailedTest>()
  for (const { file, place, name: listed } of found) {
    // the list adds the `test.step` a test failed in to its name; the summary has the name alone
    const own = (summary.get(`${file}:${place}`) ?? []).filter((n) => listed === n || listed.startsWith(`${n} › `))
    const name = own.sort((a, b) => b.length - a.length)[0] ?? listed
    once.set(`${file}\n${name}`, { file, name })
  }
  return [...once.values()]
}

const entryOf = (match: RegExpExecArray): Entry => ({
  file: match[1] ?? '',
  place: match[2] ?? '',
  name: (match[3] ?? '').replace(PADDING, ''),
})
