import { failedTests, type FailedTest, ReadCiReds, storedCiName, whenWords } from '@software-factory/contract'

/**
 * Who else has the tests a red CI job failed on, from `factory read test-failures`. Information for the lead only: nothing
 * here changes what a land refuses, and a read that fails says so in a line.
 */

/** How many of a log's tests are asked about, the first ones. */
const ASKED = 3
const HOURS = 24
const TEST_WORDS_CHARS = 200

export type ReadRan = { code: number; out: string; err: string; timedOut?: boolean }

export interface CiRedsAsk {
  /** the failed job's whole log */
  log: string
  project: string
  /** this land's branch, which never counts as another one */
  branch: string
  /** runs a command once, killed after its bound */
  run: (command: string[]) => Promise<ReadRan>
}

/** The test's own name, without the suites before it: what the read filters by. */
const lastPart = (name: string): string => (name.split(/\s[›>]\s/).at(-1) ?? name).slice(0, TEST_WORDS_CHARS)

/** A value starting with `@` is read from a file by the CLI, `@@` is one `@`. */
const flagValue = (value: string): string => (value.startsWith('@') ? `@${value}` : value)

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function whyFailed(ran: ReadRan): string {
  if (ran.timedOut) return 'no answer in time'
  const last = ran.err.trim().split('\n').at(-1) ?? ''
  const message = (json(last) as { error?: { message?: unknown } } | undefined)?.error?.message
  return (typeof message === 'string' ? message : last) || `exit ${ran.code}`
}

const times = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

async function lineFor(test: FailedTest, ask: CiRedsAsk): Promise<{ line: string } | { unread: string }> {
  const file = storedCiName(test.file)
  const name = storedCiName(test.name)
  const ran = await ask.run([
    'factory',
    'read',
    'test-failures',
    `--repo=${ask.project}`,
    `--hours=${HOURS}`,
    `--test=${flagValue(lastPart(name))}`,
    '--format=json',
  ])
  if (ran.code !== 0) return { unread: whyFailed(ran) }
  const read = ReadCiReds.safeParse(json(ran.out))
  if (!read.success) return { unread: 'factory read test-failures answered a shape this CLI does not read' }
  const found = read.data.ci.tests.find((entry) => entry.file === file && entry.name === name)
  const others = found ? found.branches - (found.on.includes(ask.branch) ? 1 : 0) : 0
  if (!found || others <= 0) return { line: `ci: ${test.name} is red on no other branch in ${HOURS} hours` }
  // the hour of `Wed 30 Dec, 21:40`: the window is a day, so the hour names the time
  const since = whenWords(found.since).slice(-5)
  const branches = times(others, 'other branch', 'other branches')
  const who = found.issue ? `${found.issue} has it` : 'no Issue has it'
  const rerun = found.greenOnRerun > 0 ? ` and went green on a rerun ${times(found.greenOnRerun, 'time', 'times')}` : ''
  const also = found.issue ? 'also ' : ''
  return { line: `ci: ${test.name} is ${also}red on ${branches} since ${since}, ${who}${rerun}` }
}

/** The lines that follow a red job's log: one per failed test it names, none where it names none. */
export async function ciRedLines(ask: CiRedsAsk): Promise<string[]> {
  const answers = await Promise.all(
    failedTests(ask.log)
      .slice(0, ASKED)
      .map((test) => lineFor(test, ask)),
  )
  const lines = answers.flatMap((answer) => ('line' in answer ? [answer.line] : []))
  const unread = answers.find((answer) => 'unread' in answer)
  return unread ? [...lines, `ci: other branches could not be asked: ${unread.unread}`] : lines
}
