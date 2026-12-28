import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startTestCluster } from '@software-factory/tests/pg'
import { SpanKind, SpanStatusCode } from 'basalt-server/telemetry'
import { type RecordedSpan, recordingTelemetry } from 'basalt-server/test'
import type { SQL } from 'bun'
import { Elysia } from 'elysia'
import { agwPort } from '../../src/adapters/agw/port.ts'
import { callSite, installStampedConsole, lineStamper } from '../../src/adapters/otel/console.ts'
import { otelSink } from '../../src/adapters/otel/sink.ts'
import { connect } from '../../src/adapters/postgres/connection.ts'
import { postgresUnitOfWork } from '../../src/adapters/postgres/unit-of-work.ts'
import { helperEnv, runHelper } from '../../src/adapters/intake/process.ts'
import { textRunner } from '../../src/adapters/planning/process.ts'
import { runProcess } from '../../src/adapters/process.ts'
import { createApp } from '../../src/api/app.ts'
import { auth } from '../../src/api/auth.ts'
import { requestTelemetry } from '../../src/api/telemetry.ts'
import { createLoopRunner, createSaid, declareLoop, passLoop } from '../../src/app/loops/runner.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { leadToken } from '../../src/kernel/member-token.ts'
import { PassStopped } from '../../src/kernel/pass-stop.ts'
import { boundedRead } from '../../src/read/bounded.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import {
  cleanAttrs,
  installTelemetry,
  logEvent,
  markActive,
  quietly,
  reportLine,
  tracePass,
} from '../../src/kernel/telemetry.ts'

let recording: ReturnType<typeof recordingTelemetry>
let restore = () => {}
let dir = ''

beforeEach(async () => {
  recording = recordingTelemetry()
  restore = installTelemetry(otelSink())
  dir = await mkdtemp('/tmp/factory-telemetry-')
})
afterEach(async () => {
  restore()
  recording.stop()
  setSystemTime()
  await rm(dir, { recursive: true, force: true })
})

/** a log body is one of the code's own event names, never a sentence */
const FIXED_EVENT_NAME = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/

const isFailed = (span: RecordedSpan | undefined) => span?.status.code === SpanStatusCode.ERROR

const FROZEN_AT = new Date('2026-01-01T00:00:00Z')
const TITLE = 'Rotate the Postgres password of the work repo'
const NOTE = 'the owner said: do it before friday'

async function fakeAgw(script: string): Promise<string> {
  const path = join(dir, 'agw')
  await writeFile(path, `#!/bin/sh\n${script}\n`)
  await chmod(path, 0o755)
  return path
}

describe('an expected failure of a process call', () => {
  test('a timed-out call the caller expects is a warning; the same call unexpected is an error', async () => {
    await runProcess(['sleep', '5'], 100, { expectedFailure: true })
    await runProcess(['sleep', '5'], 100)
    expect(recording.logs.map((log) => [log.body, log.severityText])).toEqual([
      ['port.failed', 'WARN'],
      ['port.failed', 'ERROR'],
    ])
  })

  test("an expected timeout's span keeps its result and is not in error", async () => {
    await tracePass('host', async () => {
      await runProcess(['/bin/sleep', '5'], 50, { expectedFailure: true })
      return ok('looked')
    })
    const span = recording.spans.find((s) => s.name === 'process.sleep')
    expect(span).toMatchObject({ status: { code: SpanStatusCode.UNSET } })
    expect(span?.attributes).toMatchObject({ result: 'timeout', 'error.kind': 'timeout' })
    expect(recording.logs.map((log) => [log.body, log.severityText])).toEqual([['port.failed', 'WARN']])
  })

  test('the helper passes the expectation on to the process port', async () => {
    await runHelper(['sleep', '5'], 100, helperEnv(), { expectedFailure: true })
    expect(recording.logs.map((log) => [log.body, log.severityText])).toEqual([['port.failed', 'WARN']])
  })
})

describe('a failing port call', () => {
  test('is one error log and one error span with the loop name and the Result kind, and no text field', async () => {
    const bin = await fakeAgw(`echo "${TITLE}: ${NOTE}" >&2; exit 3`)
    const port = agwPort({ bin })
    const result = await tracePass('triage', async () => {
      const answer = await port.run('steward', { question: TITLE, note: NOTE } as never, key('steward', 'issue_42', 1))
      expect(answer.ok).toBe(false)
      return ok('looked')
    })
    expect(result.ok).toBe(true)

    expect(recording.logs).toHaveLength(1)
    const [log] = recording.logs
    expect(log?.severityText).toBe('ERROR')
    expect(log?.body).toBe('port.failed')
    expect(log?.attributes).toMatchObject({
      loop: 'triage',
      port: 'agw',
      workflow: expect.any(String),
      'error.kind': 'gone',
      issue: 'issue_42',
    })

    const failed = recording.spans.filter(isFailed)
    expect(failed).toHaveLength(1)
    expect(failed[0]?.name.startsWith('agw.')).toBe(true)
    expect(failed[0]?.attributes).toMatchObject({
      loop: 'triage',
      result: 'gone',
      'error.kind': 'gone',
      'error.type': 'gone',
    })
    // the pass that holds the failed call is recorded, one level up, and is not itself marked failed
    expect(recording.spans.map((s) => s.name)).toContain('loop.triage')
    expect(isFailed(recording.spans.find((s) => s.name === 'loop.triage'))).toBe(false)

    // no text field: the record shapes carry only a fixed name and attributes
    for (const record of [...recording.spans, ...recording.logs]) {
      expect(Object.keys(record)).not.toContain('message')
      expect(Object.keys(record)).not.toContain('text')
    }
    // the one text a log carries is its body, and that is a fixed event name
    for (const record of recording.logs) expect(record.body).toMatch(FIXED_EVENT_NAME)
    for (const record of recording.spans) expect(Object.keys(record)).not.toContain('body')
  })

  test('no span or log attribute is built from an Issue title, note or fact', async () => {
    const bin = await fakeAgw(`echo "${TITLE} ${NOTE}" >&2; exit 3`)
    const port = agwPort({ bin })
    await tracePass('checkpoints', async () => {
      await port.run('steward', { question: TITLE, note: NOTE, facts: [TITLE] } as never, key('steward', 'issue_7'))
      logEvent('error', 'test.event', { title: TITLE, note: NOTE, 'error.type': 'Error', ref: 'artifact_1' })
      reportLine('error', `local words: ${TITLE}`, 'test.reported', { ref: TITLE, issue: NOTE })
      return err(portError('gone', `${TITLE} ${NOTE}`))
    })
    const everything = JSON.stringify({ spans: recording.spans, logs: recording.logs })
    expect(everything).not.toContain('Postgres')
    expect(everything).not.toContain('friday')
    expect(everything).not.toContain('owner said')
    expect(everything).toContain('artifact_1')
  })

  test('cleanAttrs lets through listed names with one-word values, and drops the rest', () => {
    expect(
      cleanAttrs({
        loop: 'leads',
        title: 'x',
        issue: 'two words',
        ref: '/Users/someone/work-repo/secret.txt with space',
        'duration.ms': 12,
        'exit.code': Number.NaN,
        'error.kind': null,
        count: 3,
      }),
    ).toEqual({ loop: 'leads', 'duration.ms': 12, count: 3 })
  })

  test('cleanAttrs lets a routine count through only as calls.<program> with a number', () => {
    expect(cleanAttrs({ 'calls.git': 3 })).toEqual({ 'calls.git': 3 })
    expect(cleanAttrs({ 'calls.git': 'x' })).toEqual({})
    expect(cleanAttrs({ 'calls.has space': 1 })).toEqual({})
    expect(cleanAttrs({ 'calls.': 1 })).toEqual({})
  })
})

describe('what a pass records', () => {
  test('a pass that looked and found nothing records nothing, not even its calls', async () => {
    await tracePass('leads', async () => {
      await runProcess(['/usr/bin/true'], 5_000)
      return ok('nothing to do')
    })
    expect(recording.spans).toHaveLength(0)
    expect(recording.logs).toHaveLength(0)
  })

  test('a pass that changed something is one span, and its routine calls are counted on it, not exported', async () => {
    await tracePass('leads', async () => {
      await runProcess(['/usr/bin/true'], 5_000)
      markActive()
      return ok('did it')
    })
    const pass = recording.spans.find((s) => s.name === 'loop.leads')
    expect(pass?.parentSpanId).toBeUndefined()
    expect(pass?.attributes).toMatchObject({ count: 1, 'calls.true': 1 })
    expect(recording.spans.find((s) => s.name === 'process.true')).toBeUndefined()
  })

  test('a slow, a failed and an agw call under a pass are its children, in one trace; the pass is not marked by the slow one', async () => {
    const bin = await fakeAgw('echo "{}"')
    const port = agwPort({ bin })
    await tracePass('leads', async () => {
      markActive()
      await runProcess(['/bin/sleep', '1.1'], 5_000)
      await runProcess(['/bin/sleep', '5'], 50)
      await port.run('steward', { question: TITLE } as never, key('steward', 'issue_9'))
      return ok('did it')
    })
    const pass = recording.spans.find((s) => s.name === 'loop.leads')
    const children = recording.spans.filter((s) => s.parentSpanId === pass?.spanId)
    expect(children.map((s) => s.name).sort()).toEqual([
      'agw.factory-steward',
      'issue.act',
      'process.sleep',
      'process.sleep',
    ])
    for (const child of children) expect(child.traceId).toBe(pass?.traceId ?? 'missing')
    expect(pass?.attributes).toMatchObject({ count: 3 })
    expect(pass?.attributes).not.toHaveProperty('calls.sleep')
    expect(recording.spans.find((s) => s.name === 'agw.factory-steward')).toMatchObject({ attributes: { port: 'agw' } })
  })

  test('a failed call in a pass that did nothing else is its child, and the pass is recorded but not marked failed', async () => {
    await tracePass('leads', async () => {
      await runProcess(['/bin/sleep', '5'], 50)
      return ok('looked')
    })
    const pass = recording.spans.find((s) => s.name === 'loop.leads')
    expect(pass).toBeDefined()
    expect(isFailed(pass)).toBe(false)
    expect(recording.spans.find((s) => s.name === 'process.sleep')?.parentSpanId).toBe(pass?.spanId ?? 'missing')
  })

  test('a failed pass is an error span and one error log with the Result kind', async () => {
    const failed = await tracePass('planning', async () => err(portError('timeout', TITLE)))
    expect(failed).toEqual({ ok: false, error: { kind: 'timeout', detail: TITLE } })
    expect(recording.spans).toHaveLength(1)
    expect(recording.spans[0]).toMatchObject({ name: 'loop.planning', status: { code: SpanStatusCode.ERROR } })
    expect(recording.spans[0]?.attributes).toMatchObject({ 'error.kind': 'timeout', 'error.type': 'timeout' })
    expect(recording.logs).toHaveLength(1)
    expect(recording.logs[0]?.attributes).toMatchObject({ loop: 'planning', 'error.kind': 'timeout' })
    expect(JSON.stringify([recording.spans, recording.logs])).not.toContain('Postgres')
  })

  test('a pass that throws is a crashed pass with the error type, and the throw goes on', async () => {
    const thrown = await tracePass('host', async () => {
      throw new TypeError(NOTE)
    }).catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(TypeError)
    expect(recording.logs[0]?.attributes).toMatchObject({ loop: 'host', result: 'crashed', 'error.type': 'TypeError' })
    expect(JSON.stringify([recording.spans, recording.logs])).not.toContain('friday')
  })

  test('a call outside any pass is recorded when it fails, and not when it succeeds', async () => {
    await runProcess(['/usr/bin/true'], 5_000)
    expect(recording.spans).toHaveLength(0)
    const refused = await runProcess(['/nonexistent/binary-x'], 5_000).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(Error)
    expect(recording.spans).toHaveLength(1)
    expect(recording.spans[0]).toMatchObject({ name: 'process.binary-x', status: { code: SpanStatusCode.ERROR } })
    expect(recording.spans[0]?.attributes).toMatchObject({ result: 'threw', 'error.type': 'CannotExecute' })
    expect(recording.logs).toHaveLength(1)
  })

  test('a timed-out process is a failed call; a fast non-zero exit is counted, a slow one is a span with its code', async () => {
    await runProcess(['/usr/bin/false'], 5_000)
    expect(recording.spans).toHaveLength(0)
    await tracePass('leads', async () => {
      // the monotonic clock stands still for the fast exit, so host load cannot make it slow
      const still = spyOn(performance, 'now').mockReturnValue(0)
      await runProcess(['/usr/bin/false'], 5_000)
      still.mockRestore()
      // the sleep takes 1.1 s whatever the host; the wall clock stands still, as one stepped back inside it, and it stays slow
      setSystemTime(FROZEN_AT)
      await runProcess(['/bin/sh', '-c', 'sleep 1.1; exit 3'], 5_000)
      setSystemTime()
      await runProcess(['/bin/sleep', '5'], 50)
      return ok('x')
    })
    expect(recording.spans.find((s) => s.name === 'process.false')).toBeUndefined()
    expect(recording.spans.find((s) => s.name === 'loop.leads')?.attributes).toMatchObject({ 'calls.false': 1 })
    const exit = recording.spans.find((s) => s.name === 'process.sh')
    expect(isFailed(exit)).toBe(false)
    expect(exit?.attributes).toMatchObject({ result: 'exit', 'exit.code': 3 })
    expect(recording.spans.find((s) => s.name === 'process.sleep')).toMatchObject({
      status: { code: SpanStatusCode.ERROR },
    })
  })
})

describe('a pass records one issue.act span per Issue it acted on', () => {
  const acts = () => recording.spans.filter((s) => s.name === 'issue.act')
  const pass = () => recording.spans.find((s) => s.name === 'loop.leads')

  test('two Issues are two children of the pass span, each with its issue and loop', async () => {
    await tracePass('leads', async () => {
      markActive('issue_1')
      markActive('issue_2')
      markActive('issue_2')
      return ok('did it')
    })
    expect(acts().map((s) => s.attributes)).toEqual([
      { loop: 'leads', issue: 'issue_1', count: 1 },
      { loop: 'leads', issue: 'issue_2', count: 2 },
    ])
    for (const act of acts()) {
      expect(act.parentSpanId).toBe(pass()?.spanId ?? 'missing')
      expect(act.traceId).toBe(pass()?.traceId ?? 'missing')
      // zero length: the Issue's span carries no duration of its own
      expect(act.startTime).toEqual(act.endTime)
    }
  })

  test('a pass that acts on none records none', async () => {
    await tracePass('leads', async () => {
      markActive()
      return ok('did it')
    })
    expect(pass()).toBeDefined()
    expect(acts()).toHaveLength(0)
  })

  test('150 Issues are 100 children and the pass count 150', async () => {
    await tracePass('leads', async () => {
      for (let n = 1; n <= 150; n++) markActive(`issue_${n}`)
      return ok('did it')
    })
    expect(acts()).toHaveLength(100)
    expect(pass()?.attributes.count).toBe(150)
  })

  test('a failed pass still records its children', async () => {
    await tracePass('leads', async () => {
      markActive('issue_7')
      return err(portError('timeout', TITLE))
    })
    expect(isFailed(pass())).toBe(true)
    expect(acts().map((s) => s.attributes.issue)).toEqual(['issue_7'])
  })

  test('an agw call on an Issue key counts for that Issue', async () => {
    const bin = await fakeAgw('echo "{}"')
    const port = agwPort({ bin })
    await tracePass('leads', async () => {
      await port.run('steward', { question: TITLE } as never, key('steward', 'issue_42', 1))
      return ok('did it')
    })
    expect(acts().map((s) => s.attributes.issue)).toEqual(['issue_42'])
  })

  test('a title or note has no way in: a non-word value is dropped', async () => {
    await tracePass('leads', async () => {
      markActive(TITLE)
      return ok('did it')
    })
    expect(acts().map((s) => s.attributes)).toEqual([{ loop: 'leads', count: 1 }])
  })
})

describe('a loop says what counts as work', () => {
  const counted = (n: number) =>
    passLoop(
      { intervalMs: 5, said: () => {} },
      {
        loop: declareLoop({ name: 'watch' }),
        pass: async () => ok({ n }),
        active: (p) => p.n > 0,
        summary: (p) => `checked ${p.n}`,
      },
    )

  test('a pass with a count above zero is recorded as a span', async () => {
    await tracePass('watch', () => counted(2).run())
    expect(recording.spans.map((s) => s.name)).toEqual(['loop.watch'])
  })

  test('a pass whose counts are all zero records nothing', async () => {
    await tracePass('watch', () => counted(0).run())
    expect(recording.spans).toHaveLength(0)
  })
})

describe('the process span never carries the arguments', () => {
  test('a git verb is named, a path or a message is not', async () => {
    // the calls fail on a missing working directory, so each one is a span (a routine call is counted, not a span)
    const missing = join(dir, 'no-such-dir')
    await tracePass('leads', async () => {
      markActive()
      await runProcess(['/usr/bin/git', '-C', '/tmp/some/work-repo', 'status'], 5_000, { cwd: missing }).catch(
        () => undefined,
      )
      await runProcess(['/bin/echo', '/tmp/some/work-repo'], 5_000, { cwd: missing }).catch(() => undefined)
      await runProcess(['/bin/sh', '-c', 'exit 0 # secret words'], 5_000, { cwd: missing }).catch(() => undefined)
      return ok('x')
    })
    const attrs = recording.spans.filter((s) => s.name.startsWith('process.')).map((s) => s.attributes)
    expect(attrs[0]).toMatchObject({ program: 'git', verb: 'status' })
    expect(attrs[1]?.verb).toBeUndefined()
    expect(attrs[2]?.verb).toBeUndefined()
    expect(JSON.stringify(recording.spans)).not.toContain('work-repo')
    expect(JSON.stringify(recording.spans)).not.toContain('secret')
  })
})

describe('the local log gains a time', () => {
  const at = () => new Date('2026-11-22T10:00:00.123Z')
  const ISO = '2026-11-22T10:00:00.123Z'

  test('every line starts with an ISO time, whatever the chunks look like', () => {
    const stamp = lineStamper(at)
    expect(stamp('one\ntwo\n')).toBe(`${ISO} one\n${ISO} two\n`)
    expect(stamp('half a ')).toBe(`${ISO} half a `)
    expect(stamp('line\n\nafter an empty one')).toBe(`line\n${ISO} \n${ISO} after an empty one`)
    expect(stamp('\n')).toBe('\n')
    expect(stamp('next')).toBe(`${ISO} next`)
  })

  test('console and direct writes both come out stamped, and an unreported error line is one log record without its text', () => {
    const written: string[] = []
    const record = (tag: string) => (chunk: string | Uint8Array) => {
      written.push(`${tag}:${String(chunk)}`)
      return true
    }
    const target = console
    const before = { log: console.log, error: console.error }
    const streams = {
      stdout: { write: record('out') },
      stderr: { write: record('err') },
    }
    const undo = installStampedConsole({ now: at, streams, target })
    target.error('boom: the title was', TITLE)
    target.log('hello')
    streams.stderr.write('direct\n')
    reportLine('error', 'a structured one', 'test.reported', { ref: 'artifact_1' })
    undo()
    expect(written).toEqual([
      `err:${ISO} boom: the title was ${TITLE}\n`,
      `out:${ISO} hello\n`,
      `err:${ISO} direct\n`,
      `err:${ISO} a structured one\n`,
    ])
    // the console line is one record with its length; the structured line is one record, not two
    expect(recording.logs.map((l) => l.body)).toEqual(['console.error', 'test.reported'])
    expect(recording.logs[0]?.attributes).toMatchObject({ chars: `boom: the title was ${TITLE}`.length })
    expect(recording.logs[0]?.attributes?.site).toMatch(/^apps\/server\/test\/otel\/telemetry\.test\.ts:\d+$/)
    expect(console.log).toBe(before.log)
    expect(console.error).toBe(before.error)
  })
})

describe('the call site of a console line', () => {
  const silent = () => ({ stdout: { write: () => true }, stderr: { write: () => true } })

  test('a console.error and a console.warn from a helper file name that file and line', async () => {
    const helper = join(dir, 'helper.ts')
    await writeFile(
      helper,
      [
        'export function fail() {',
        "  console.error('boom')",
        '}',
        'export function warn() {',
        "  console.warn('careful')",
        '}',
      ].join('\n'),
    )
    const { fail, warn } = await import(helper)
    const undo = installStampedConsole({ streams: silent(), target: console })
    fail()
    warn()
    undo()
    expect(recording.logs).toHaveLength(2)
    expect(recording.logs[0]).toMatchObject({
      body: 'console.error',
      severityText: 'ERROR',
      attributes: { site: expect.stringMatching(/helper\.ts:2$/) },
    })
    expect(recording.logs[1]).toMatchObject({
      body: 'console.warn',
      severityText: 'WARN',
      attributes: { site: expect.stringMatching(/helper\.ts:5$/) },
    })
  })

  test('a call under quietly records nothing, site or not', () => {
    const undo = installStampedConsole({ streams: silent(), target: console })
    quietly(() => console.error('already structured'))
    undo()
    expect(recording.logs).toHaveLength(0)
  })

  test('the first frame outside the tap, the telemetry and the runtime is the site', () => {
    const stack = [
      '    at through (/r/apps/server/src/adapters/otel/console.ts:55:12)',
      '    at reportLine (/r/apps/server/src/kernel/telemetry.ts:168:3)',
      '    at tick (node:internal/process/task_queues:95:5)',
      '    at poll (/r/apps/server/src/adapters/uptime/poller.ts:88:9)',
    ].join('\n')
    expect(callSite(stack, '/r/')).toBe('apps/server/src/adapters/uptime/poller.ts:88')
    expect(callSite('    at run (/Users/someone/elsewhere/tool.ts:4:1)', '/r/')).toBe('tool.ts:4')
    expect(
      callSite('    at f (/Users/x/My Projects/repo/apps/server/src/a.ts:10:1)', '/Users/x/My Projects/repo/'),
    ).toBe('apps/server/src/a.ts:10')
  })

  test('no directory above the repo leaks into a site, even one named like a repo segment', () => {
    expect(callSite('    at f (/srv/packages/factory/apps/server/src/x.ts:5:1)', '/srv/packages/factory/')).toBe(
      'apps/server/src/x.ts:5',
    )
    expect(callSite('    at f (/srv/apps/factory/scripts/x.ts:7:1)', '/srv/apps/factory/')).toBe('scripts/x.ts:7')
    expect(callSite('    at f (/srv/apps/factory/scripts/x.ts:7:1)', '/elsewhere/')).toBe('x.ts:7')
  })

  test('a bare frame whose path has a parenthesis keeps its whole path', () => {
    expect(callSite('    at /Users/x/my (copy)/repo/apps/server/src/a.ts:10:1', '/Users/x/my (copy)/repo/')).toBe(
      'apps/server/src/a.ts:10',
    )
  })

  test('a site is one safe word of at most 64 characters, cut from the left', () => {
    const site = callSite(`    at f (/r/apps/${'a'.repeat(90)}/file.ts:9:1)`, '/r/') ?? ''
    expect(site.length).toBe(64)
    expect(site.endsWith('file.ts:9')).toBe(true)
    expect(/^[A-Za-z0-9_.:/-]+$/.test(site)).toBe(true)
  })

  test('a frame under node_modules starts at its last node_modules/ segment, the package name whole', () => {
    expect(
      callSite(
        '    at f (/r/node_modules/.bun/basalt-server@1.4.0+975fe59a/node_modules/basalt-server/src/effect/runtime.ts:12:3)',
        '/r/',
      ),
    ).toBe('node_modules/basalt-server/src/effect/runtime.ts:12')
    expect(callSite('    at f (/r/node_modules/@effect/platform-bun/dist/index.js:4:1)', '/r/')).toBe(
      'node_modules/_effect/platform-bun/dist/index.js:4',
    )
    const site =
      callSite(
        '    at f (/r/node_modules/.bun/x@1+abc/node_modules/some-really-long-package-name/dist/very/deep/module/path/file.ts:9:1)',
        '/r/',
      ) ?? ''
    expect(site.length).toBe(64)
    expect(site.startsWith('node_modules/some-really-long-package-name/..')).toBe(true)
    expect(site.endsWith('file.ts:9')).toBe(true)
  })

  test('an unreadable stack gives no site and no error', () => {
    expect(callSite('no frames at all')).toBeUndefined()
    expect(callSite('')).toBeUndefined()
    expect(callSite('    at tick (node:internal/process/task_queues:95:5)')).toBeUndefined()
    const undo = installStampedConsole({ streams: silent(), target: console })
    expect(() => console.warn('still recorded')).not.toThrow()
    undo()
    expect(recording.logs.map((log) => log.body)).toEqual(['console.warn'])
  })
})

describe('the API', () => {
  const app = new Elysia()
    .use(requestTelemetry())
    .get('/v1/issues/:id/note', ({ status }) => status(500, 'internal'))
    .post('/v1/signals', ({ status }) => status(400, 'bad'))
    .get('/v1/ok', () => 'fine')
    .get('/v1/own-answer', () => Response.json({ error: 'database down' }, { status: 503 }))
    .get('/v1/events/stream', () => 'open')
    .put('/slots/:id', async ({ params, status }) => {
      if (params.id === 'slow') await Bun.sleep(1_050)
      return params.id === 'refused' ? status(422, 'bad') : 'granted'
    })
    .get('/health', ({ query, status }) => (query.down ? status(503, 'down') : 'up'))
  // Elysia runs `onAfterResponse` after the answer is handed back: give it a tick
  const call = async (path: string, method = 'GET', headers?: Record<string, string>) => {
    const response = await app.handle(new Request(`http://localhost${path}`, { method, headers }))
    await Bun.sleep(10)
    return response
  }
  const only = () => {
    expect(recording.spans).toHaveLength(1)
    return recording.spans[0]
  }

  test("a lead's own token puts the lead on the span, the shared one none, and neither token is in it", async () => {
    const tokens = { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789' }
    const own = leadToken(tokens.owner, 'lead-12-3')
    const authed = new Elysia()
      .use(requestTelemetry())
      .use(auth(tokens))
      .get('/capacity', () => 'ok')
    for (const token of [own, tokens.agent]) {
      await authed.handle(new Request('http://localhost/capacity', { headers: { authorization: `Bearer ${token}` } }))
      await Bun.sleep(10)
    }
    expect(recording.spans.map((span) => span.attributes['factory.lead'])).toEqual(['lead-12-3', undefined])
    expect(recording.spans.map((span) => span.attributes['factory.caller'])).toEqual(['agent', 'agent'])
    expect(JSON.stringify(recording.spans.map((span) => span.attributes))).not.toContain(own.split('.')[1])
  })

  test('a refused request names the caller', async () => {
    const tokens = { owner: 'owner-token-0123456789', agent: 'agent-token-0123456789' }
    const authed = new Elysia()
      .use(requestTelemetry())
      .use(auth(tokens))
      .get('/capacity', ({ status }) => status(422, 'bad'))
    await authed.handle(
      new Request('http://localhost/capacity', { headers: { authorization: `Bearer ${tokens.agent}` } }),
    )
    await Bun.sleep(10)
    expect(recording.logs.map((l) => l.body)).toEqual(['api.request_refused'])
    expect(recording.logs[0]?.attributes).toMatchObject({ 'factory.caller': 'agent' })
  })

  test('a 200 is one server span named by method and route, its status unset and no log', async () => {
    expect((await call('/v1/ok')).status).toBe(200)
    expect(only()).toMatchObject({ name: 'GET /v1/ok', kind: SpanKind.SERVER, status: { code: SpanStatusCode.UNSET } })
    expect(only()?.parentSpanId).toBeUndefined()
    expect(only()?.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/v1/ok',
      'http.response.status_code': 200,
    })
    expect(only()?.attributes['error.type']).toBeUndefined()
    expect(recording.logs).toEqual([])
  })

  test('a 5xx is one error span by route pattern, never by path, with the status as its type', async () => {
    expect((await call('/v1/issues/issue_999/note')).status).toBe(500)
    expect(only()).toMatchObject({ name: 'GET /v1/issues/:id/note', status: { code: SpanStatusCode.ERROR } })
    expect(only()?.attributes).toMatchObject({ 'http.response.status_code': 500, 'error.type': '500' })
    expect(recording.logs).toEqual([])
    expect(JSON.stringify([recording.spans, recording.logs])).not.toContain('issue_999')
  })

  test('a handler that builds its own Response is read by that status', async () => {
    expect((await call('/v1/own-answer')).status).toBe(503)
    expect(only()).toMatchObject({ name: 'GET /v1/own-answer', status: { code: SpanStatusCode.ERROR } })
    expect(only()?.attributes['error.type']).toBe('503')
    expect(recording.logs).toEqual([])
  })

  test('a bad request is one span with its status unset and one warning', async () => {
    expect((await call('/v1/signals', 'POST')).status).toBe(400)
    expect(only()).toMatchObject({ name: 'POST /v1/signals', status: { code: SpanStatusCode.UNSET } })
    expect(recording.logs.map((l) => [l.severityText, l.body])).toEqual([['WARN', 'api.request_refused']])
    expect(recording.logs[0]?.attributes).toMatchObject({ 'http.route': '/v1/signals', 'http.status': 400 })
  })

  test('an unmatched path is named by the method alone', async () => {
    expect((await call('/v1/none/issue_999')).status).toBe(404)
    expect(only()?.name).toBe('GET')
    expect(only()?.attributes['http.route']).toBeUndefined()
    expect(JSON.stringify(recording.spans)).not.toContain('issue_999')
  })

  test('a slot call answered in time leaves no span, a refused one and a slow one do', async () => {
    // the clock stands still while the call is answered and recorded (`call` waits a tick after), so host load cannot make it slow
    setSystemTime(FROZEN_AT)
    await call('/slots/a', 'PUT')
    setSystemTime()
    expect(recording.spans).toHaveLength(0)
    await call('/slots/refused', 'PUT')
    await call('/slots/slow', 'PUT')
    expect(recording.spans.map((s) => [s.name, s.attributes['http.response.status_code']])).toEqual([
      ['PUT /slots/:id', 422],
      ['PUT /slots/:id', 200],
    ])
  })

  test('a healthy health read and a stream leave no span, a 503 health read one', async () => {
    await call('/health')
    await call('/v1/events/stream')
    await call('/v1/ok', 'GET', { accept: 'text/event-stream' })
    expect(recording.spans).toHaveLength(0)
    await call('/health?down=1')
    expect(only()).toMatchObject({ name: 'GET /health', status: { code: SpanStatusCode.ERROR } })
  })
})

describe('the traceparent of a child process', () => {
  test("agw is handed the pass span as its parent: the trace id of TRACEPARENT is the pass span's", async () => {
    const seen = join(dir, 'pass-traceparent')
    const port = agwPort({ bin: await fakeAgw(`printf '%s' "$TRACEPARENT" > ${seen}`) })
    await tracePass('leads', async () => {
      await port.run('steward', { question: TITLE } as never, key('steward', 'issue_9', 1))
      return ok('looked')
    })
    const value = await readFile(seen, 'utf8')
    expect(value).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
    const pass = recording.spans.find((s) => s.name === 'loop.leads')
    expect(value.split('-')[1]).toBe(pass?.traceId ?? 'missing')
    expect(value.split('-')[2]).toBe(pass?.spanId ?? 'missing')
  })

  test("outside a pass the call's TRACEPARENT is its own span's, and that span is recorded", async () => {
    const seen = join(dir, 'own-traceparent')
    const port = agwPort({ bin: await fakeAgw(`printf '%s' "$TRACEPARENT" > ${seen}`) })
    await port.run('steward', { question: TITLE } as never, key('steward', 'issue_9', 4))
    const value = await readFile(seen, 'utf8')
    expect(value).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
    const calls = recording.spans.filter((s) => s.name.startsWith('agw.'))
    expect(calls).toHaveLength(1)
    expect(value.split('-')[1]).toBe(calls[0]?.traceId ?? 'missing')
    expect(value.split('-')[2]).toBe(calls[0]?.spanId ?? 'missing')
  })

  test("outside a pass an inherited TRACEPARENT is replaced by the call's own, never passed on", async () => {
    const seen = join(dir, 'outside-traceparent')
    const port = agwPort({ bin: await fakeAgw(`printf '%s' "$TRACEPARENT" > ${seen}`) })
    process.env.TRACEPARENT = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'
    try {
      await port.run('steward', { question: TITLE } as never, key('steward', 'issue_9', 2))
    } finally {
      delete process.env.TRACEPARENT
    }
    const value = await readFile(seen, 'utf8')
    expect(value).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
    expect(value).not.toContain('0af7651916cd43dd8448eb211c80319c')
  })

  test('with telemetry off no TRACEPARENT is passed on, even inside a pass', async () => {
    const seen = join(dir, 'off-traceparent')
    const port = agwPort({ bin: await fakeAgw(`printf '%s' "$TRACEPARENT" > ${seen}`) })
    restore()
    process.env.TRACEPARENT = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'
    try {
      await tracePass('leads', async () => {
        await port.run('steward', { question: TITLE } as never, key('steward', 'issue_9', 3))
        return ok('looked')
      })
    } finally {
      delete process.env.TRACEPARENT
      restore = installTelemetry(otelSink())
    }
    expect(await readFile(seen, 'utf8')).toBe('')
  })
})

describe('the wiring', () => {
  test('a pass run by the loop runner is a loop span, a failed one an error span with its Result kind', async () => {
    const runner = createLoopRunner({
      loops: [
        { name: 'host', intervalMs: 0, onChange: false, run: async () => err(portError('gone', TITLE)) },
        {
          name: 'leads',
          intervalMs: 0,
          onChange: false,
          run: async () => {
            markActive()
            return ok('did something')
          },
        },
        { name: 'screen', intervalMs: 0, onChange: false, run: async () => ok('nothing') },
      ],
      clock: fixedClock('2026-11-22T10:00:00Z'),
      log: () => {},
    })
    await runner.runNow('host')
    await runner.runNow('leads')
    await runner.runNow('screen')
    expect(recording.spans.map((s) => [s.name, isFailed(s)])).toEqual([
      ['loop.host', true],
      ['loop.leads', false],
    ])
    expect(recording.logs.map((l) => l.body)).toEqual(['loop.pass_failed'])
    expect(JSON.stringify([recording.spans, recording.logs])).not.toContain('Postgres')
  })

  test('createApp records a request that ends 500: one error span with the thrown class, one error log', async () => {
    const app = createApp({
      health: {
        read: async () => {
          throw new RangeError(NOTE)
        },
      },
      log: () => {},
    })
    const response = await app.handle(new Request('http://localhost/health'))
    await Bun.sleep(10)
    expect(response.status).toBe(500)
    expect(recording.spans.map((s) => [s.name, isFailed(s)])).toEqual([['GET /health', true]])
    expect(recording.spans[0]?.attributes).toMatchObject({
      'http.response.status_code': 500,
      'error.type': 'RangeError',
    })
    expect(recording.logs.map((l) => l.body)).toEqual(['api.unexpected_error'])
    expect(recording.logs[0]?.attributes['error.type']).toBe('RangeError')
    expect(JSON.stringify([recording.spans, recording.logs])).not.toContain('friday')
  })

  test('createApp answers a database timeout 503: one warn log with the SQLSTATE and an error span', async () => {
    const db = await startTestCluster()
    const pool = connect(db.url)
    try {
      const app = createApp({
        health: {
          read: () => boundedRead(pool, 1, (tx) => tx`SELECT pg_sleep(0.2)`),
        },
        log: () => {},
      })
      const response = await app.handle(new Request('http://localhost/health'))
      await Bun.sleep(10)
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'the database did not answer in time', code: 'unavailable' })
      expect(recording.spans.map((s) => [s.name, isFailed(s)])).toEqual([['GET /health', true]])
      expect(recording.spans[0]?.attributes).toMatchObject({
        'http.response.status_code': 503,
        'error.type': 'PostgresError',
      })
      expect(recording.logs.map((l) => [l.severityText, l.body])).toEqual([['WARN', 'api.database_fault']])
      expect(recording.logs[0]?.attributes).toMatchObject({ 'error.type': 'PostgresError', 'error.code': '57014' })
    } finally {
      await pool.close()
      await db.stop()
    }
  })
})

describe('a transaction of the unit of work', () => {
  /** a pool that takes `waitMs` to hand out a connection, then runs the transaction's callback on nothing */
  const unit = (waitMs: number) =>
    postgresUnitOfWork(
      {
        begin: async (work: (tx: unknown) => Promise<unknown>) => {
          await Bun.sleep(waitMs)
          return work({})
        },
      } as unknown as SQL,
      () => ({}),
    )
  const transactions = () => recording.spans.filter((s) => s.name === 'db.transaction')

  test('a fast one is counted on its pass, a slow one is a span with its wait, a rolled back one is not failed', async () => {
    await tracePass('leads', async () => {
      markActive()
      await unit(0).run(async () => ok('written'))
      await unit(1_050).run(async () => err('refused'))
      return ok('looked')
    })
    expect(recording.spans.find((s) => s.name === 'loop.leads')?.attributes['calls.postgres']).toBe(1)
    const [span, ...rest] = transactions()
    expect(rest).toEqual([])
    expect(isFailed(span)).toBe(false)
    expect(span?.attributes).toMatchObject({ loop: 'leads', port: 'postgres', result: 'rolled_back' })
    expect(span?.attributes['wait.ms']).toBeGreaterThanOrEqual(1_000)
    expect(recording.logs).toEqual([])
  })

  test('one the database cancelled is a failed span with the SQLSTATE and a timeout for the caller', async () => {
    const cancelled = Object.assign(new Error(TITLE), { errno: '57014' })
    await tracePass('leads', async () => {
      const result = await unit(0).run(async () => {
        throw cancelled
      })
      expect(result).toMatchObject({ ok: false, error: { kind: 'timeout' } })
      return ok('looked')
    })
    expect(isFailed(transactions()[0])).toBe(true)
    expect(transactions()[0]?.attributes).toMatchObject({ result: 'threw', 'error.code': '57014' })
    expect(JSON.stringify([recording.spans, recording.logs])).not.toContain('Postgres password')
  })
})

test("a pass the server's stop ended is no failed pass: no error log, no failed span", async () => {
  const cut = await tracePass('hygiene', async () => {
    markActive()
    throw new PassStopped()
  }).catch((error: unknown) => error)
  expect(cut).toBeInstanceOf(PassStopped)
  expect(recording.logs).toEqual([])
  expect(recording.spans).toHaveLength(1)
  expect(recording.spans[0]).toMatchObject({ name: 'loop.hygiene', attributes: { result: 'stopped' } })
  expect(isFailed(recording.spans[0])).toBe(false)
})

describe("the server's own console sites are named events", () => {
  /** each site: the file that writes it and the fixed event name its record carries */
  const SITES: [file: string, event: string][] = [
    ['main.ts', 'boot.test_clock'],
    ['main.ts', 'issue_rows.unreplayable'],
    ['main.ts', 'issue_rows.pass_failed'],
    ['main.ts', 'archive.tidy_failed'],
    ['main.ts', 'refusals.not_counted'],
    ['main.ts', 'loop.pass_hung'],
    ['compose-leads.ts', 'leads.token_missing'],
    ['compose-planning.ts', 'steps.probe_failed'],
    ['compose-planning.ts', 'steps.state'],
    ['app/loops/runner.ts', 'loops.problem'],
    ['app/capacity-slots.ts', 'steps.signal_not_filed'],
  ]

  for (const [file, event] of SITES) {
    test(`${event} is a fixed name that ${file} reports through reportLine`, async () => {
      expect(event).toMatch(FIXED_EVENT_NAME)
      const source = await readFile(join(import.meta.dir, '../../src', file), 'utf8')
      expect(source).toContain('reportLine(')
      expect(source).toContain(`'${event}'`)
    })
  }

  test('a problem a loop says is one error log named loops.problem with the loop and its code, and no text', () => {
    const said = createSaid()
    said('triage', [`${TITLE}: ${NOTE}`])
    said('triage', [`${TITLE}: ${NOTE}`])
    expect(recording.logs).toHaveLength(1)
    const [log] = recording.logs
    expect(log?.body).toBe('loops.problem')
    expect(log?.severityText).toBe('ERROR')
    expect(log?.attributes).toMatchObject({ loop: 'triage', problem: 'other' })
    expect(JSON.stringify(recording.logs)).not.toContain('friday')
  })

  test('a said warning is a warning record, an error beside it an error, and each is said once', () => {
    const said = createSaid()
    const refused = { level: 'warn', code: 'ci_ledger_refused', line: 'ci ledger gone: github 404' } as const
    said('ci-ledger', [refused])
    said('ci-ledger', [refused, 'ci ledger broken: github 500'])
    said('ci-ledger', [refused, 'ci ledger broken: github 500'])
    expect(recording.logs.map((l) => [l.severityText, l.body])).toEqual([
      ['WARN', 'loops.problem'],
      ['ERROR', 'loops.problem'],
    ])
    expect(recording.logs.map((l) => l.attributes.problem)).toEqual(['ci_ledger_refused', 'other'])
  })

  test('each code is its own record, and a loop name of two words still reaches it', () => {
    createSaid()('desk sync', [
      { level: 'warn', code: 'desk_macbook_unreachable', line: TITLE },
      { level: 'error', code: 'desk_push_failed', line: NOTE },
    ])
    expect(recording.logs.map((l) => [l.severityText, l.attributes.loop, l.attributes.problem])).toEqual([
      ['WARN', 'desk-sync', 'desk_macbook_unreachable'],
      ['ERROR', 'desk-sync', 'desk_push_failed'],
    ])
  })

  test("the step boxes' retention line is local only", async () => {
    const source = await readFile(join(import.meta.dir, '../../src/compose-planning.ts'), 'utf8')
    expect(source).toContain("removed: (line) => localLine('warn',")
    expect(source).not.toContain('steps.retention')
  })

  test('a host reading that timed out is a warning, not an error', async () => {
    expect(await textRunner(20).run(['/bin/sleep', '2'])).toBeNull()
    expect(recording.logs.map((l) => [l.severityText, l.body])).toEqual([['WARN', 'port.failed']])
  })

  test('a said problem with its own log function writes no record', () => {
    const lines: string[] = []
    createSaid((line) => lines.push(line))('triage', ['broken'])
    expect(lines).toEqual(['triage loop: broken'])
    expect(recording.logs).toHaveLength(0)
  })
})
