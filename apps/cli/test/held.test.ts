import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { asksForJson } from '../src/held.ts'
import { run } from '../src/run.ts'

const BIN = join(import.meta.dir, '..', 'bin', 'factory.ts')
const WAIT_LINE = 'server restarting (deploy), waiting\n'
const ISSUE = {
  ...JSON.parse(readFileSync(new URL('./fixtures/issue-show/queued-5248.json', import.meta.url), 'utf8')),
  // newer than the recorded answer
  short: 'Queue places',
}
const DEFERRED = {
  result: 'applied',
  detail: null,
  issue: { id: 'issue_1', state: 'waiting', waitReason: 'timer', outcome: null, version: 2 },
  event: { id: 'event_1', key: 'k', version: 2 },
}

let dir: string
let server: ReturnType<typeof Bun.serve>
let answer: { status: number; body: unknown } = { status: 200, body: {} }

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-held-')
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => Response.json(answer.body, { status: answer.status }),
  })
})

afterAll(async () => {
  await server.stop(true)
  await rm(dir, { recursive: true, force: true })
})

/** No deploy of this host stretches a wait: the data directory holds no lock. */
const envOf = (url: string, env: Record<string, string> = {}) => ({
  FACTORY_URL: url,
  FACTORY_TOKEN: 'owner-t',
  FACTORY_DATA_DIR: join(dir, 'none'),
  ...env,
})

async function cli(argv: string[], options: { url?: string; env?: Record<string, string> } = {}) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env: envOf(options.url ?? server.url.href, options.env),
    out: (text) => {
      out += text
    },
    err: (text) => {
      err += text
    },
    stdin: () => Promise.resolve(''),
    readFile: (path) => Bun.file(path).text(),
  })
  return { code, out, err }
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const { port } = probe
  await probe.stop(true)
  if (port === undefined) throw new Error('the probe has no port')
  return port
}

describe('a call that asks for JSON and succeeds answers only JSON', () => {
  /** `issue show 1` while nothing listens for its first two attempts (at 0 and 0.5 s; the third is at 1.5 s). */
  const showDuringRestart = async (format: string[]) => {
    const port = await closedPort()
    const call = cli(['issue', 'show', '1', ...format], { url: `http://127.0.0.1:${port}` })
    await Bun.sleep(900)
    const late = Bun.serve({ hostname: '127.0.0.1', port, fetch: () => Response.json(ISSUE) })
    try {
      return await call
    } finally {
      await late.stop(true)
    }
  }

  test('a read that waited out a restart says nothing of the wait', async () => {
    const result = await showDuringRestart(['--format', 'json'])
    expect(result).toMatchObject({ code: 0, err: '' })
    expect(JSON.parse(result.out)).not.toHaveProperty('notices')
  })

  test('with no format typed the wait is said as before', async () => {
    expect(await showDuringRestart([])).toMatchObject({ code: 0, err: WAIT_LINE })
  })

  test('a corrected flag of a read is not told; with no format typed it is', async () => {
    answer = { status: 200, body: { issues: [], total: 0, omitted: 0 } }
    const asked = await cli(['issue', 'list', '--attempt', '1', '--format', 'json'])
    expect(asked).toEqual({ code: 0, out: '{"issues":[],"total":0,"omitted":0}\n', err: '' })
    const typedNone = await cli(['issue', 'list', '--attempt', '1'])
    expect(JSON.parse(typedNone.err).notice.message).toBe('--attempt 1 dropped: issue list takes no attempt')
  })

  test('an alias is not told', async () => {
    answer = { status: 200, body: ISSUE }
    expect(await cli(['issue', 'get', '1', '--format', 'json'])).toMatchObject({ code: 0, err: '' })
  })

  test('a read whose answer lacks what was asked for carries the notice', async () => {
    answer = { status: 200, body: { issues: [], total: 0, omitted: 0 } }
    for (const [flags, words] of [
      [['--state', 'running'], '--state running read as --state open'],
      [['--all'], '--all lifts the plain cap only'],
    ] as const) {
      const result = await cli(['issue', 'list', ...flags, '--format', 'json'])
      expect(result).toMatchObject({ code: 0, err: '' })
      const { notices } = JSON.parse(result.out)
      expect(notices).toHaveLength(1)
      expect(notices[0]).toEqual({ kind: 'correction', message: expect.any(String), fix: expect.any(String) })
      expect(notices[0].message).toStartWith(words)
    }
  })

  test('a list cut by its limit says how many rows are missing and how to get them', async () => {
    answer = { status: 200, body: { issues: [], total: 293, omitted: 293 } }
    const json = await cli(['issue', 'list', '--state', 'open', '--format', 'json'])
    expect(json).toMatchObject({ code: 0, err: '' })
    expect(JSON.parse(json.out)).toMatchObject({
      total: 293,
      omitted: 293,
      notices: [{ fix: 'factory issue list --state open --format json --limit 293' }],
    })
    const plain = await cli(['issue', 'list', '--limit', '5', '--format', 'plain'])
    expect(JSON.parse(plain.err).notice.fix).toBe('factory issue list --format plain --limit 293 --all')

    answer = { status: 200, body: { issues: [], total: 900, omitted: 400 } }
    const capped = await cli(['issue', 'list', '--limit', '500', '--format', 'json'])
    const [notice] = JSON.parse(capped.out).notices
    expect(notice.fix).toBe('')
    expect(notice.message).toContain('--repo')
  })

  test('a write carries its notices, one entry each, and no key without one', async () => {
    const defer = ['issue', 'defer', '1', '--attempt', '1', '--until', '2027-01-01T00:00:00Z', '--format', 'json']
    answer = { status: 200, body: { ...DEFERRED, notice: 'until was cut to 24 h' } }
    const result = await cli(defer)
    expect(result).toMatchObject({ code: 0, err: '' })
    expect(JSON.parse(result.out).notices).toEqual([{ kind: 'correction', message: 'until was cut to 24 h', fix: '' }])
    answer = { status: 200, body: DEFERRED }
    expect(JSON.parse((await cli(defer)).out)).not.toHaveProperty('notices')
    // two notices in one text: a seat's plain words, then a name's notice line
    answer = {
      status: 200,
      body: {
        issue: 'issue_1',
        id: 'issue_1',
        state: 'queued',
        filed: true,
        seatNotice: 'seat moved',
        notice: 'named',
      },
    }
    const filed = await cli([
      'issue',
      'new',
      '--repo',
      'r',
      '--title',
      't',
      '--facts',
      '{"why":"x"}',
      '--format',
      'json',
    ])
    expect(filed).toMatchObject({ code: 0, err: '' })
    expect(JSON.parse(filed.out).notices.map((n: { message: string }) => n.message)).toEqual(['seat moved', 'named'])
  })

  test('queue next and queue places carry theirs too', async () => {
    answer = { status: 200, body: { entry: null, stored: true, notice: 'it waits' } }
    const next = await cli(['queue', 'next', '1', '--why', 'w', '--format', 'json'])
    expect(next).toMatchObject({ code: 0, err: '' })
    expect(JSON.parse(next.out).notices).toEqual([{ kind: 'correction', message: 'it waits', fix: '' }])
    answer = { status: 200, body: { project: 'p', stored: true, override: null, notice: 'many places' } }
    const places = await cli(['queue', 'places', '--clear', '--project', 'p', '--format', 'json'])
    expect(places).toMatchObject({ code: 0, err: '' })
    expect(JSON.parse(places.out).notices[0].message).toBe('many places')
  })
})

describe('a call that asks for JSON and fails says everything', () => {
  test('the wait line, then one error line', async () => {
    const url = `http://127.0.0.1:${await closedPort()}`
    const result = await cli(['issue', 'show', '1', '--format', 'json'], {
      url,
      env: { FACTORY_RESTART_WAIT_MS: '600' },
    })
    expect(result.code).toBe(7)
    expect(result.out).toBe('')
    const lines = result.err.trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(`${lines[0]}\n`).toBe(WAIT_LINE)
    expect(JSON.parse(lines[1] ?? '').error.kind).toBe('network')
  })

  test.each(['SIGTERM', 'SIGINT'] as const)(
    '%s while it waits writes the wait line and ends the process',
    async (signal) => {
      // every connection closes without an answer, so the second one proves that the call is past its first wait
      const again = Promise.withResolvers<void>()
      let connections = 0
      const closing = Bun.listen({
        hostname: '127.0.0.1',
        port: 0,
        socket: {
          open: (socket) => {
            socket.end()
            if (++connections === 2) again.resolve()
          },
          data: () => {},
        },
      })
      const proc = Bun.spawn(['bun', BIN, 'issue', 'show', '1', '--format', 'json'], {
        env: { ...process.env, ...envOf(`http://127.0.0.1:${closing.port}`) },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      })
      try {
        await again.promise
        proc.kill(signal)
        const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
        await proc.exited
        expect(proc.signalCode).toBe(signal)
        expect(out).toBe('')
        expect(err).toBe('the connection closed before an answer, asking again\n')
      } finally {
        proc.kill('SIGKILL')
        closing.stop(true)
      }
    },
  )
})

test('only a format that was typed asks for JSON', () => {
  for (const argv of [['--format', 'json'], ['--format=json'], ['--json'], ['--format', 'plain', '--format', 'json']])
    expect(asksForJson(['issue', 'list', ...argv]), argv.join(' ')).toBe(true)
  for (const argv of [[], ['--format', 'plain'], ['--', '--json'], ['--format', 'json', '--format=plain']])
    expect(asksForJson(['issue', 'list', ...argv]), argv.join(' ')).toBe(false)
})
