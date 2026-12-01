import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectJunit, parseJunit } from '../src/junit.ts'

const bun = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3">
  <testsuite name="x.test.ts" file="x.test.ts" tests="3">
    <testcase name="a &amp; b" classname="" time="0.031" file="x.test.ts" />
    <testcase name="bad" classname="" time="0.16">
      <failure type="AssertionError" message="Expected: a > b&#10;Received: 1">AssertionError: &lt;x&gt;</failure>
    </testcase>
    <testcase name="sk" classname="" time="0"><skipped /></testcase>
  </testsuite>
</testsuites>`

const fixture = async (name: string) =>
  parseJunit(await Bun.file(join(import.meta.dir, 'fixtures', 'junit', `${name}.xml`)).text())

/** One line a result, durations aside: file, suite, name, status, attempts. */
const rows = async (name: string) => (await fixture(name)).map((r) => [r.file, r.suite, r.name, r.status, r.attempts])

describe('parseJunit: retries, one row a testcase', () => {
  // bun 1.4.5's real report, with the retry elements of its next release (src/runtime/cli/test_command.rs)
  test('bun: the file is the file attribute, the suite the describe chain', async () => {
    const chain = 'inner > outer & <x>'
    expect(await rows('bun-retries')).toEqual([
      ['f.test.ts', chain, 'flaky', 'flaky', 3],
      ['f.test.ts', chain, 'always bad', 'fail', 3],
      ['f.test.ts', chain, 'ok', 'pass', 1],
      ['f.test.ts', chain, 'sk', 'skip', 1],
      ['f.test.ts', chain, 'td', 'skip', 1],
      ['f.test.ts', 'f.test.ts', 'top', 'pass', 1],
    ])
  })

  // real output of Playwright 1.65.1 with includeRetries: true (CDATA with raw ANSI bytes among it)
  test('Playwright', async () => {
    expect(await rows('playwright-retries')).toEqual([
      ['a.e2e.js', 'a.e2e.js', 'screen › flaky', 'flaky', 2],
      ['a.e2e.js', 'a.e2e.js', 'screen › always bad', 'fail', 3],
      ['a.e2e.js', 'a.e2e.js', 'screen › ok', 'pass', 1],
      ['a.e2e.js', 'a.e2e.js', 'screen › sk', 'skip', 1],
    ])
  })

  // real cargo-nextest output with retries = 2
  test('nextest', async () => {
    expect(await rows('nextest-retries')).toEqual([
      ['fixture', 'fixture', 'tests::ok', 'pass', 1],
      ['fixture', 'fixture', 'tests::flaky', 'flaky', 2],
      ['fixture', 'fixture', 'tests::always_bad', 'fail', 3],
    ])
  })

  test("only a testcase's own children count; errors are retries too", () => {
    const xml = `<testsuite name="s"><testcase name="t"><flakyError><failure/></flakyError></testcase>
      <testcase name="u"><error/><rerunError/></testcase></testsuite>`
    expect(parseJunit(xml).map((r) => [r.status, r.attempts])).toEqual([
      ['flaky', 2],
      ['fail', 2],
    ])
  })

  test('a report cut off mid-run gives what was read; an attribute past 64 KiB does not lose what follows', () => {
    const long = 'x'.repeat(200_000)
    const xml = `<testsuites><testsuite name="s"><testcase name="a"><failure message="${long}"/></testcase>
      <testcase name="b"/><testcase name="c"><system-out><![CDATA[cut`
    expect(parseJunit(xml).map((r) => [r.name, r.status])).toEqual([
      ['a', 'fail'],
      ['b', 'pass'],
      ['c', 'pass'],
    ])
  })
})

describe('parseJunit', () => {
  test("Bun's report: names unescaped, the suite is the file, fail and skip are told from pass", () => {
    expect(parseJunit(bun)).toEqual([
      { suite: 'x.test.ts', name: 'a & b', file: 'x.test.ts', status: 'pass', durationMs: 31, attempts: 1 },
      { suite: 'x.test.ts', name: 'bad', status: 'fail', durationMs: 160, attempts: 1 },
      { suite: 'x.test.ts', name: 'sk', status: 'skip', durationMs: 0, attempts: 1 },
    ])
  })

  test("pytest's report: the suite is the classname, an <error> is a fail, a CDATA body is ignored", () => {
    const xml = `<testsuites><testsuite name="pytest" tests="2">
      <testcase classname="tests.test_x" name="test_ok" time="0.002"></testcase>
      <testcase classname="tests.test_x" name="test_err" time="1.5"><error message="boom"><![CDATA[<testcase name="ghost"/>]]></error></testcase>
    </testsuite></testsuites>`
    const file = 'tests.test_x'
    expect(parseJunit(xml)).toEqual([
      { suite: file, name: 'test_ok', file, status: 'pass', durationMs: 2, attempts: 1 },
      { suite: file, name: 'test_err', file, status: 'fail', durationMs: 1500, attempts: 1 },
    ])
  })

  test('a failure with a > in an attribute value, nested suites and a document that is not JUnit', () => {
    const xml = `<testsuite name="outer"><testsuite name="inner"><testcase name="t" time="x"><failure message="a>b"/></testcase></testsuite><testcase name="u"/></testsuite>`
    expect(parseJunit(xml)).toEqual([
      { suite: 'inner', name: 't', status: 'fail', durationMs: 0, attempts: 1 },
      { suite: 'outer', name: 'u', status: 'pass', durationMs: 0, attempts: 1 },
    ])
    expect(parseJunit('<html><body>no</body></html>')).toEqual([])
    expect(parseJunit('')).toEqual([])
  })
})

describe('collectJunit', () => {
  const dirs: string[] = []
  afterAll(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true })
  })

  test('reads every .xml file of the directory in name order and skips the rest; a missing directory has none', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'junit-test-'))
    dirs.push(dir)
    await writeFile(join(dir, 'b.xml'), '<testsuite name="b"><testcase name="two"/></testsuite>')
    await writeFile(join(dir, 'a.xml'), '<testsuite name="a"><testcase name="one"/></testsuite>')
    await writeFile(join(dir, 'notes.txt'), '<testsuite name="c"><testcase name="three"/></testsuite>')
    expect((await collectJunit(dir)).map((r) => r.name)).toEqual(['one', 'two'])
    expect(await collectJunit(join(dir, 'missing'))).toEqual([])
  })
})
