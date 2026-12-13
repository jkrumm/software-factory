import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SpanStatusCode } from 'basalt-server/telemetry'
import { type RecordedSpan, recordingTelemetry } from 'basalt-server/test'
import { Elysia } from 'elysia'
import { agwPort } from '../../src/adapters/agw/port.ts'
import { callSite, installStampedConsole, lineStamper } from '../../src/adapters/otel/console.ts'
import { otelSink } from '../../src/adapters/otel/sink.ts'
import { helperEnv, runHelper } from '../../src/adapters/intake/process.ts'
import { runProcess } from '../../src/adapters/process.ts'
import { createApp } from '../../src/api/app.ts'
import { requestTelemetry } from '../../src/api/telemetry.ts'
import { createLoopRunner, createSaid, declareLoop, passLoop } from '../../src/app/loops/runner.ts'
import { fixedClock } from '../../src/kernel/clock.ts'
import { key } from '../../src/kernel/keys.ts'
import { PassStopped } from '../../src/kernel/pass-stop.ts'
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
  await rm(dir, { recursive: true, force: true })
})

/** a log body is one of the code's own event names, never a sentence */
const FIXED_EVENT_NAME = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/

const isFailed = (span: RecordedSpan | undefined) => span?.status.code === SpanStatusCode.ERROR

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
    expect(failed[0]?.attributes).toMatchObject({ loop: 'triage', result: 'gone', 'error.kind': 'gone' })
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

  test('a pass that changed something is one span with its calls under it, in one trace', async () => {
    await tracePass('leads', async () => {
      await runProcess(['/usr/bin/true'], 5_000)
      markActive()
      return ok('did it')
    })
    const pass = recording.spans.find((s) => s.name === 'loop.leads')
    const call = recording.spans.find((s) => s.name === 'process.true')
    expect(pass?.parentSpanId).toBeUndefined()
    expect(call?.parentSpanId).toBe(pass?.spanId ?? 'missing')
    expect(call?.traceId).toBe(pass?.traceId ?? 'missing')
    expect(call?.attributes).toMatchObject({ port: 'process', program: 'true', result: 'ok', loop: 'leads' })
  })

  test('a failed pass is an error span and one error log with the Result kind', async () => {
    const failed = await tracePass('planning', async () => err(portError('timeout', TITLE)))
    expect(failed).toEqual({ ok: false, error: { kind: 'timeout', detail: TITLE } })
    expect(recording.spans).toHaveLength(1)
    expect(recording.spans[0]).toMatchObject({ name: 'loop.planning', status: { code: SpanStatusCode.ERROR } })
    expect(recording.spans[0]?.attributes['error.kind']).toBe('timeout')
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

  test('a timed-out process is a failed call; a non-zero exit is an answer, with its code', async () => {
    await runProcess(['/usr/bin/false'], 5_000)
    expect(recording.spans).toHaveLength(0)
    await tracePass('leads', async () => {
      await runProcess(['/usr/bin/false'], 5_000)
      await runProcess(['/bin/sleep', '5'], 50)
      return ok('x')
    })
    const exit = recording.spans.find((s) => s.name === 'process.false')
    expect(isFailed(exit)).toBe(false)
    expect(exit?.attributes).toMatchObject({ result: 'exit', 'exit.code': 1 })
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
    await tracePass('leads', async () => {
      markActive()
      await runProcess(['/usr/bin/git', '-C', '/tmp/some/work-repo', 'status'], 5_000)
      await runProcess(['/bin/echo', '/tmp/some/work-repo'], 5_000)
      await runProcess(['/bin/sh', '-c', 'exit 0 # secret words'], 5_000)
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
  // Elysia runs `onAfterResponse` after the answer is handed back: give it a tick
  const call = async (path: string, method = 'GET') => {
    const response = await app.handle(new Request(`http://localhost${path}`, { method }))
    await Bun.sleep(10)
    return response
  }

  test('a 5xx is one error span and one error log by route pattern, never by path', async () => {
    expect((await call('/v1/issues/issue_999/note')).status).toBe(500)
    expect(recording.spans).toHaveLength(1)
    expect(recording.spans[0]).toMatchObject({ name: 'http.request', status: { code: SpanStatusCode.ERROR } })
    expect(recording.spans[0]?.attributes).toMatchObject({
      'http.method': 'GET',
      'http.route': '/v1/issues/:id/note',
      'http.status': 500,
    })
    expect(recording.logs.map((l) => [l.severityText, l.body])).toEqual([['ERROR', 'api.server_error']])
    expect(JSON.stringify([recording.spans, recording.logs])).not.toContain('issue_999')
  })

  test('a handler that builds its own Response is read by that status', async () => {
    expect((await call('/v1/own-answer')).status).toBe(503)
    expect(recording.spans.map((s) => s.attributes['http.route'])).toEqual(['/v1/own-answer'])
    expect(recording.spans[0]?.attributes['http.status']).toBe(503)
    expect(recording.logs.map((l) => l.body)).toEqual(['api.server_error'])
  })

  test('a bad request is one warning, an ordinary answer nothing', async () => {
    expect((await call('/v1/signals', 'POST')).status).toBe(400)
    expect((await call('/v1/ok')).status).toBe(200)
    expect(recording.spans).toHaveLength(0)
    expect(recording.logs.map((l) => [l.severityText, l.body])).toEqual([['WARN', 'api.request_refused']])
    expect(recording.logs[0]?.attributes).toMatchObject({ 'http.route': '/v1/signals', 'http.status': 400 })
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

  test('createApp records a request that ends 500: one error span, the route pattern, an unexpected error with its type only', async () => {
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
    expect(recording.spans.map((s) => [s.name, isFailed(s)])).toEqual([['http.request', true]])
    expect(recording.spans[0]?.attributes).toMatchObject({ 'http.route': '/health', 'http.status': 500 })
    expect(recording.logs.map((l) => l.body).sort()).toEqual(['api.server_error', 'api.unexpected_error'])
    expect(recording.logs.find((l) => l.body === 'api.unexpected_error')?.attributes['error.type']).toBe('RangeError')
    expect(JSON.stringify([recording.spans, recording.logs])).not.toContain('friday')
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
    ['compose-planning.ts', 'steps.retention'],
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

  test('a problem a loop says is one error log named loops.problem with the loop, and no text', () => {
    const said = createSaid()
    said('triage', [`${TITLE}: ${NOTE}`])
    said('triage', [`${TITLE}: ${NOTE}`])
    expect(recording.logs).toHaveLength(1)
    const [log] = recording.logs
    expect(log?.body).toBe('loops.problem')
    expect(log?.severityText).toBe('ERROR')
    expect(log?.attributes).toMatchObject({ loop: 'triage' })
    expect(JSON.stringify(recording.logs)).not.toContain('friday')
  })

  test('a said problem with its own log function writes no record', () => {
    const lines: string[] = []
    createSaid((line) => lines.push(line))('triage', ['broken'])
    expect(lines).toEqual(['triage loop: broken'])
    expect(recording.logs).toHaveLength(0)
  })
})
