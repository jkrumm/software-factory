import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Health, VERB_DOCS } from '@software-factory/contract'
import * as z from 'zod'
import { FactoryError, noticeLine } from '../src/exit.ts'
import { type BodyField, LONG_OPERATION_TIMEOUT_MS, type Operation, runOperation, timeoutOf } from '../src/operation.ts'
import { OPERATIONS } from '../src/generated/operations.ts'
import { correctFlags } from '../src/corrections.ts'
import { asksForJson } from '../src/held.ts'
import { run } from '../src/run.ts'
import { defaultRolesFile } from '../src/roles.ts'

const healthy: Health = {
  status: 'ok',
  version: 'dev',
  reason: null,
  heartbeat: { ok: true, reason: null, tickAt: null, queueMovedAt: null },
}

let server: ReturnType<typeof Bun.serve>
let dir: string
let answer: { status: number; body: unknown } = { status: 200, body: healthy }
const stdinText = ''
let seen: { url: string; method: string; body: string; authorization: string | null } | undefined
let seenFiler: string | null = null

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-')
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      seenFiler = request.headers.get('x-factory-filer')
      seen = {
        url: request.url,
        method: request.method,
        body: await request.text(),
        authorization: request.headers.get('authorization'),
      }
      return Response.json(answer.body, { status: answer.status })
    },
  })
})

afterAll(async () => {
  await server.stop(true)
  await rm(dir, { recursive: true, force: true })
})

const files = {
  stdin: () => Promise.resolve(stdinText),
  readFile: (path: string) => Bun.file(path).text(),
}

async function cli(argv: string[], env: Record<string, string> = {}, cwd?: string) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env: { FACTORY_URL: server.url.href, ...env },
    out: (text) => {
      out += text
    },
    err: (text) => {
      err += text
    },
    ...files,
    ...(cwd === undefined ? {} : { cwd: () => cwd }),
  })
  return { code, out, err }
}

const errorOf = (text: string) =>
  z.object({ error: z.object({ kind: z.string(), message: z.string() }) }).parse(JSON.parse(text)).error

describe('a positional query parameter', () => {
  test('artifact search sends every word left as q, beside its flags', async () => {
    answer = { status: 200, body: { results: [] } }
    const result = await cli(['artifact', 'search', 'queue', 'places', '"two words"', '--retired'])
    expect(result.code).toBe(0)
    const url = new URL(seen?.url ?? '')
    expect(url.pathname).toBe('/v1/artifacts/search')
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: 'queue places "two words"', retired: 'true' })
  })

  test('a word that starts with one dash is the one to leave out, not a short flag', async () => {
    answer = { status: 200, body: { results: [] } }
    const result = await cli(['artifact', 'search', 'merge', '-else', '--limit', '5'])
    expect(result.code).toBe(0)
    expect(Object.fromEntries(new URL(seen?.url ?? '').searchParams)).toEqual({ q: 'merge -else', limit: '5' })
  })

  test('with no word it is a usage error and nothing is sent', async () => {
    seen = undefined
    expect((await cli(['artifact', 'search'])).code).toBe(2)
    expect(seen).toBeUndefined()
  })
})

test('read plan-roadmap asks for the short view unless --view names one', async () => {
  answer = { status: 500, body: { error: 'unused' } }
  for (const [argv, view] of [
    [['read', 'plan-roadmap'], 'short'],
    [['read', 'plan-roadmap', '--view', 'full'], 'full'],
  ] as const) {
    await cli([...argv], { FACTORY_TOKEN: 'x'.repeat(20) })
    expect(new URL(seen?.url ?? '').searchParams.get('view')).toBe(view)
  }
})

describe('hand-written verbs', () => {
  test("a chat refused for want of the owner's message gets the same command on it as its fix", async () => {
    const env = { FACTORY_TOKEN: 'x'.repeat(20) }
    for (const [argv, line] of [
      [['queue', 'next', '12940', '--why', 'he waits'], 'factory queue next 12940 --why "he waits"'],
      [['queue', 'places', '8', '--project', 'shutterflow'], 'factory queue places 8 --project shutterflow'],
    ] as const) {
      answer = { status: 403, body: { error: 'set FACTORY_MESSAGE', code: 'forbidden', details: { hisMessage: 7 } } }
      const refused = await cli([...argv], env)
      expect(refused.code).not.toBe(0)
      expect(JSON.parse(refused.err)).toMatchObject({ error: { fix: `FACTORY_MESSAGE=7 ${line}` } })
    }
  })

  test('version prints {"version"} in json and the bare version in plain', async () => {
    expect(await cli(['version'])).toEqual({ code: 0, out: '{"version":"0.0.0"}\n', err: '' })
    expect(await cli(['version', '--format', 'plain'])).toEqual({ code: 0, out: '0.0.0\n', err: '' })
  })

  test('role get prints exactly {"role","tier","effort"}; role list the table', async () => {
    const file = join(dir, 'roles.json')
    await writeFile(file, JSON.stringify({ roles: { lead: { tier: 'opus', effort: 'max' } } }))
    const env = { FACTORY_ROLES_FILE: file }
    expect(await cli(['role', 'get', 'lead'], env)).toEqual({
      code: 0,
      out: '{"role":"lead","tier":"opus","effort":"max"}\n',
      err: '',
    })
    expect((await cli(['role', 'list', '--format', 'plain'], env)).out).toBe('lead\topus\tmax\n')
  })

  test('a row that names a program still prints exactly role, tier and effort', async () => {
    const file = join(dir, 'roles-program.json')
    await writeFile(file, JSON.stringify({ roles: { open: { tier: 'open', effort: 'high', program: 'opencode' } } }))
    const env = { FACTORY_ROLES_FILE: file }
    expect(await cli(['role', 'get', 'open', '--format', 'json'], env)).toEqual({
      code: 0,
      out: '{"role":"open","tier":"open","effort":"high"}\n',
      err: '',
    })
    expect(JSON.parse((await cli(['role', 'list'], env)).out)).toEqual({
      roles: [{ role: 'open', tier: 'open', effort: 'high' }],
    })
  })

  test("the tracked table's lead is read without FACTORY_ROLES_FILE", async () => {
    const result = await cli(['role', 'get', 'lead'])
    expect(result.code).toBe(0)
    expect(Object.keys(JSON.parse(result.out))).toEqual(['role', 'tier', 'effort'])
  })

  test('the default role table: three levels above the source, beside the bin directory in the compiled executable', () => {
    expect(defaultRolesFile('file:///rel/apps/cli/src/roles.ts', '/usr/bin/bun')).toBe('/rel/config/roles.json')
    expect(defaultRolesFile('file:///$bunfs/root/factory', '/home/me/.software-factory/releases/abc/bin/factory')).toBe(
      '/home/me/.software-factory/releases/abc/config/roles.json',
    )
  })

  test('an unknown role is exit 4, an unusable table exit 1', async () => {
    const unknown = await cli(['role', 'get', 'nobody'])
    expect(unknown.code).toBe(4)
    expect(errorOf(unknown.err).kind).toBe('not_found')
    expect((await cli(['role', 'list'], { FACTORY_ROLES_FILE: join(dir, 'missing.json') })).code).toBe(1)
  })

  test('an unknown command, flag or format is exit 2 with nothing on stdout', async () => {
    for (const argv of [['bogus'], ['version', '--nope'], ['version', '--format', 'xml'], ['role', 'get']]) {
      const result = await cli(argv)
      expect(result.code).toBe(2)
      expect(result.out).toBe('')
      expect(errorOf(result.err).kind).toBe('usage')
    }
  })

  test('--help lists the generated commands', async () => {
    expect((await cli(['--help', '--all'])).out).toMatch(/health\s+get/)
  })
})

describe('a generated command', () => {
  test('health get prints the body that parses with the contract', async () => {
    answer = { status: 200, body: healthy }
    expect(await cli(['health', 'get'])).toEqual({ code: 0, out: `${JSON.stringify(healthy)}\n`, err: '' })
    expect((await cli(['health', 'get', '--format', 'plain'])).out).toBe(
      'status\tok\nversion\tdev\nreason\t-\nheartbeat.ok\ttrue\nheartbeat.reason\t-\nheartbeat.tickAt\t-\nheartbeat.queueMovedAt\t-\n',
    )
  })

  test('a 2xx body the contract refuses is exit 9', async () => {
    answer = { status: 200, body: { status: 'fine' } }
    const result = await cli(['health', 'get'])
    expect(result.code).toBe(9)
    expect(result.out).toBe('')
    expect(errorOf(result.err).kind).toBe('contract_mismatch')
  })

  // The one failure with data on stdout: the Uptime pusher and verify.sh read the Health body of a 503.
  test('a 503 health prints its Health body on stdout, the error line on stderr, and exits 1', async () => {
    const down = { ...healthy, status: 'unhealthy', reason: 'db', heartbeat: { ...healthy.heartbeat, ok: false } }
    answer = { status: 503, body: down }
    const result = await cli(['health', 'get'])
    expect(result.code).toBe(1)
    expect(JSON.parse(result.out)).toEqual(down)
    expect(errorOf(result.err).kind).toBe('general')
  })

  test('a declared ErrorBody is stderr only: code, message and details {status, ...details}', async () => {
    answer = {
      status: 422,
      body: {
        error: 'a Decision needs: recommendation',
        code: 'missing_field',
        details: { fields: ['recommendation'] },
      },
    }
    const result = await cli(['issue', 'ask', 'issue_1', '--attempt', '1'])
    expect(result.code).toBe(2)
    expect(result.out).toBe('')
    expect(JSON.parse(result.err)).toEqual({
      error: {
        kind: 'usage',
        code: 'missing_field',
        message: 'a Decision needs: recommendation',
        hint: '',
        fix: '',
        details: { status: 422, fields: ['recommendation'] },
      },
    })
  })

  test("an undeclared status is its kind with the server's ErrorBody message", async () => {
    answer = { status: 404, body: { error: 'no such route', code: 'not_found' } }
    const result = await cli(['health', 'get'])
    expect(result.code).toBe(4)
    expect(result.out).toBe('')
    expect(errorOf(result.err).message).toBe('no such route')
  })

  test('a 401 is exit 3 with a hint to set the token', async () => {
    answer = { status: 401, body: { error: 'a bearer token is required', code: 'unauthorized' } }
    const result = await cli(['health', 'get'])
    expect(result.code).toBe(3)
    expect(JSON.parse(result.err).error).toMatchObject({ kind: 'auth', code: 'unauthorized', details: { status: 401 } })
    expect(JSON.parse(result.err).error.hint).toContain('FACTORY_TOKEN')
  })

  test('the bearer is FACTORY_TOKEN, else FACTORY_READ_TOKEN, else nothing', async () => {
    answer = { status: 200, body: healthy }
    await cli(['health', 'get'], { FACTORY_TOKEN: 'owner-t', FACTORY_READ_TOKEN: 'read-t' })
    expect(seen?.authorization).toBe('Bearer owner-t')
    await cli(['health', 'get'], { FACTORY_READ_TOKEN: 'read-t' })
    expect(seen?.authorization).toBe('Bearer read-t')
    await cli(['health', 'get'])
    expect(seen?.authorization).toBeNull()
  })

  test('an unreachable server is exit 7', async () => {
    const result = await cli(['health', 'get'], { FACTORY_URL: 'http://127.0.0.1:9' })
    expect(result.code).toBe(7)
  })
})

describe('runOperation', () => {
  const Echo = z.object({ ok: z.boolean() })
  const op: Operation = {
    operationId: 'issue.note',
    command: ['issue', 'note'],
    method: 'POST',
    path: '/issues/{id}/notes',
    summary: '',
    pathParams: ['id'],
    queryParams: ['wake'],
    queryFlags: [],
    body: true,
    bodyFields: [],
    args: [],
    responses: { 200: Echo },
  }
  const io = (out: string[]) => ({
    env: { FACTORY_URL: server.url.href },
    out: (t: string) => void out.push(t),
    err: () => {},
    ...files,
  })

  test('path parameters are positionals, query parameters flags, the body --body JSON', async () => {
    answer = { status: 200, body: { ok: true } }
    const out: string[] = []
    await runOperation(op, { args: ['a b'], flags: { wake: 'yes', body: '{"text":"hi"}' }, format: 'json' }, io(out))
    expect(out).toEqual(['{"ok":true}\n'])
    expect(seen).toEqual({
      url: `${server.url.href}issues/a%20b/notes?wake=yes`,
      method: 'POST',
      body: '{"text":"hi"}',
      authorization: null,
    })
  })

  test('a write says its session and folder in one header; a read, or a caller with neither, sends none', async () => {
    answer = { status: 200, body: { ok: true } }
    const send = async (method: 'GET' | 'POST', env: Record<string, string>, cwd?: string) => {
      const called: Operation = method === 'GET' ? { ...op, method, body: false } : op
      await runOperation(
        called,
        { args: ['t1'], flags: {}, format: 'json' },
        { ...io([]), env: { FACTORY_URL: server.url.href, ...env }, cwd: () => cwd },
      )
      return seenFiler === null ? null : Object.fromEntries(new URLSearchParams(seenFiler))
    }
    const lead = { FACTORY_SESSION: 'lead-3-1' }
    const claude = { ...lead, CLAUDE_CODE_SESSION_ID: 'abc-123' }
    expect(await send('POST', claude, '/src/my-repo')).toEqual({ session: 'abc-123', folder: 'my-repo' })
    expect(await send('POST', lead)).toEqual({ session: 'lead-3-1' })
    // the home directory's base name is the user's
    expect(await send('POST', { HOME: '/home/someone' }, '/home/someone')).toBeNull()
    expect(await send('POST', {})).toBeNull()
    expect(await send('GET', claude, '/src/my-repo')).toBeNull()
    expect(await send('POST', { FACTORY_MESSAGE: '12' })).toEqual({ message: '12' })
    expect(await send('POST', { FACTORY_MESSAGE: 'the last one' })).toBeNull()
  })

  test('the ship, a loop pass and a project sync wait past the transport default; the rest keep it', () => {
    const named = (operationId: string): Operation => ({ ...op, operationId })
    expect(timeoutOf(named('issue.ship'))).toBe(LONG_OPERATION_TIMEOUT_MS)
    expect(timeoutOf(named('loop.run'))).toBe(LONG_OPERATION_TIMEOUT_MS)
    expect(timeoutOf(named('project.sync'))).toBe(LONG_OPERATION_TIMEOUT_MS)
    expect(timeoutOf(named('plan.pass'))).toBe(LONG_OPERATION_TIMEOUT_MS)
    expect(timeoutOf(named('read.packet'))).toBe(LONG_OPERATION_TIMEOUT_MS)
    expect(timeoutOf(named('read.retro'))).toBe(LONG_OPERATION_TIMEOUT_MS)
    expect(timeoutOf(named('issue.note'))).toBeUndefined()
  })

  test('a missing positional or body, or a body that is not JSON, is a usage error before any call', async () => {
    for (const invocation of [
      { args: [], flags: { body: '{}' } },
      { args: ['1'], flags: { body: '{' } },
    ]) {
      const kind = await runOperation(op, { ...invocation, format: 'json' }, io([])).then(
        () => 'resolved',
        (error: unknown) => (error instanceof FactoryError ? error.kind : 'other'),
      )
      expect(kind).toBe('usage')
    }
  })
})

describe('body flags', () => {
  const Echo = z.object({ ok: z.boolean() })
  const field = (name: string, kind: BodyField['kind'], over: Partial<BodyField> = {}): BodyField => ({
    name,
    flag: name,
    kind,
    repeatable: false,
    required: false,
    untyped: false,
    ...over,
  })
  const op: Operation = {
    operationId: 'thing.make',
    command: ['thing', 'make'],
    method: 'POST',
    path: '/things/{id}',
    summary: '',
    pathParams: ['id'],
    queryParams: [],
    queryFlags: [],
    body: true,
    args: [],
    bodyFields: [
      field('text', 'string'),
      field('count', 'number'),
      field('attempt', 'integer'),
      field('urgent', 'boolean'),
      field('commit', 'string', { repeatable: true }),
      field('sizes', 'number', { repeatable: true }),
      field('options', 'json'),
      field('question', 'json', { untyped: true }),
    ],
    responses: { 200: Echo },
  }
  const io = { env: { FACTORY_URL: '' }, out: () => {}, err: () => {}, ...files }
  const call = async (flags: Record<string, string | boolean | string[]>) => {
    answer = { status: 200, body: { ok: true } }
    await runOperation(op, { args: ['t1'], flags, format: 'json' }, { ...io, env: { FACTORY_URL: server.url.href } })
    return JSON.parse(seen?.body ?? 'null')
  }
  const refused = (flags: Record<string, string | boolean | string[]>) =>
    call(flags).then(
      () => 'resolved',
      (error: unknown) => (error instanceof FactoryError ? error.kind : 'other'),
    )

  test('each kind maps to its JSON type', async () => {
    expect(
      await call({
        text: 'hi',
        count: '1.5',
        attempt: '3',
        urgent: 'true',
        commit: ['a', 'b'],
        sizes: ['1', '2'],
        options: '[{"label":"x"}]',
      }),
    ).toEqual({
      text: 'hi',
      count: 1.5,
      attempt: 3,
      urgent: true,
      commit: ['a', 'b'],
      sizes: [1, 2],
      options: [{ label: 'x' }],
    })
  })

  test('a repeatable flag given once is a list of one', async () => {
    expect(await call({ commit: 'a' })).toEqual({ commit: ['a'] })
  })

  test('an untyped property is JSON only when it is an object or an array, else the text', async () => {
    expect(await call({ question: 'Which db?' })).toEqual({ question: 'Which db?' })
    expect(await call({ question: '123' })).toEqual({ question: '123' })
    expect(await call({ question: 'true' })).toEqual({ question: 'true' })
    expect(await call({ question: '{"a":1}' })).toEqual({ question: { a: 1 } })
    expect(await call({ question: '["x"]' })).toEqual({ question: ['x'] })
    expect(await call({ question: '{broken' })).toEqual({ question: '{broken' })
  })

  test('an object or array property must be JSON, a number must be a number', async () => {
    expect(await refused({ options: 'not json' })).toBe('usage')
    expect(await refused({ count: 'many' })).toBe('usage')
    expect(await refused({ attempt: '1.5' })).toBe('usage')
    expect(await refused({ urgent: 'maybe' })).toBe('usage')
    expect(await refused({ sizes: ['1', 'x'] })).toBe('usage')
  })

  test('flags override the keys of --body and the rest of --body is kept', async () => {
    expect(await call({ body: '{"text":"from body","extra":1}', text: 'from flag' })).toEqual({
      text: 'from flag',
      extra: 1,
    })
  })

  test("no flag and no --body sends an empty object: a missing required field is the server's to refuse", async () => {
    expect(await call({})).toEqual({})
  })

  test('flags with a --body that is not an object are a usage error', async () => {
    expect(await refused({ body: '[1]', text: 'x' })).toBe('usage')
  })
})

describe('the command line of a generated command', () => {
  const sent = () => JSON.parse(seen?.body ?? 'null')

  test('flags after the positionals build the body', async () => {
    answer = { status: 200, body: { ok: true } }
    await cli(['issue', 'close', 'issue_7', '--attempt', '2', '--outcome', 'done', '--reason', 'it works'])
    expect(seen?.url).toBe(`${server.url.href}v1/issues/issue_7/close`)
    expect(sent()).toEqual({ attempt: 2, outcome: 'done', reason: 'it works', call: expect.any(String) })
  })

  describe('issue ship', () => {
    const SHA = 'a'.repeat(40)
    const shipAnswer = (unstated?: number[]) => ({
      result: 'applied',
      issue: { id: 'issue_7', state: 'working', waitReason: null, outcome: null, version: 1 },
      evidence: [
        { kind: 'commits', commits: [SHA], landedAt: SHA, mergedAt: null, deploys: true, paths: [] },
        {
          kind: 'acceptance',
          statements: [
            { status: 'met', text: 'a' },
            { status: 'not_met', text: 'b' },
            { status: 'not_met', text: 'not proven: key latency on real devices' },
          ],
          ...(unstated ? { unstated } : {}),
        },
      ],
    })
    const ship = ['issue', 'ship', 'issue_7', '--attempt', '1', '--call', 'ship-1']

    test('--met and --not-met state one line each, in the order given with --acceptance', async () => {
      answer = { status: 200, body: shipAnswer() }
      const result = await cli([...ship, '--not-met', 'b', '--acceptance', 'met: c', '--met', 'a', '--not-met', 'd'])
      expect(result.code).toBe(0)
      expect(sent().acceptance).toEqual(['not met: b', 'met: c', 'met: a', 'not met: d'])
    })

    test('three --met and two --not-met send five lines and no header beside them', async () => {
      answer = { status: 200, body: shipAnswer() }
      await cli([...ship, '--met', 'a', '--met', 'b', '--met', 'c', '--not-met', 'd', '--not-met', 'e'])
      expect(sent().acceptance).toEqual(['met: a', 'met: b', 'met: c', 'not met: d', 'not met: e'])
    })

    test('an empty --not-met, --idea or --decided is left out; an empty --met is refused', async () => {
      answer = { status: 200, body: shipAnswer() }
      const result = await cli([...ship, '--met', 'a', '--not-met', '', '--idea', '', '--decided=', '--decided', 'x'])
      expect(result.code).toBe(0)
      expect(sent()).toMatchObject({ acceptance: ['met: a'], decided: ['x'] })
      expect(sent().idea).toBeUndefined()
      seen = undefined
      expect((await cli([...ship, '--met', ''])).code).toBe(2)
      expect(seen).toBeUndefined()
    })

    test('a string flag takes a value that starts with a dash, unless it is a flag of the verb', async () => {
      answer = { status: 200, body: shipAnswer() }
      const result = await cli([...ship, '--met', '- the row holds', '--idea', '--force is unused. Why: -1 callers'])
      expect(result.code).toBe(0)
      expect(sent()).toMatchObject({
        acceptance: ['met: - the row holds'],
        idea: ['--force is unused. Why: -1 callers'],
      })
      seen = undefined
      expect((await cli([...ship, '--met', '--not-met', 'b'])).code).toBe(2)
      expect(seen).toBeUndefined()
    })

    test('an --acceptance line with no status is refused beside --met or --not-met, and nothing is sent', async () => {
      seen = undefined
      const result = await cli([...ship, '--met', 'a', '--acceptance', 'Check passed'])
      expect(result.code).toBe(2)
      expect(errorOf(result.err).message).toContain('--acceptance "Check passed" states neither met nor not met')
      expect(seen).toBeUndefined()
    })

    test('the lines a flag refuses are the ones the server reads with no status: numbered, AC-prefixed, list and bold forms pass', async () => {
      answer = { status: 200, body: shipAnswer() }
      for (const line of ['1. met: login works', 'AC1: met: x', '- [x] met: x', '**not met**: y']) {
        const result = await cli([...ship, '--met', 'a', `--acceptance=${line}`])
        expect(result.code, line).toBe(0)
      }
      seen = undefined
      const result = await cli([...ship, '--met', 'a', '--acceptance', 'met the 200ms budget'])
      expect(result.code).toBe(2)
      expect(seen).toBeUndefined()
    })

    test('alone, --acceptance keeps the older form: a line with no status is stored as not met and named', async () => {
      answer = { status: 200, body: shipAnswer([2]) }
      const result = await cli([
        ...ship,
        '--acceptance',
        'met: a',
        '--acceptance',
        'not proven: key latency on real devices',
      ])
      expect(result.code).toBe(0)
      expect(sent().acceptance).toEqual(['met: a', 'not proven: key latency on real devices'])
      expect(result.err).toContain('line 2 stated neither met nor not met: stored as not met')
    })

    test('--met takes stdin and files like a string flag, and an empty one is a usage error', async () => {
      answer = { status: 200, body: shipAnswer() }
      await cli([...ship, '--met=a=b'])
      expect(sent().acceptance).toEqual(['met: a=b'])
      const empty = await cli([...ship, '--met', ' '])
      expect(empty.code).toBe(2)
      expect(errorOf(empty.err).message).toContain('--met needs')
    })

    describe('a 409 refusal names its way on', () => {
      const refusal = async (error: string, more: string[] = []) => {
        answer = { status: 409, body: { error, code: 'conflict' } }
        const result = await cli([...ship, '--met', 'a', ...more])
        expect(result.code).toBe(5)
        return z.object({ error: z.object({ hint: z.string(), fix: z.string() }) }).parse(JSON.parse(result.err)).error
      }

      // The server's own text (notDeployed, apps/server/src/domains/quality/watch.ts).
      const NOT_DEPLOYED =
        'ship refused: deployed 6ece42809846 does not hold 2a7d2f57c0fa, where the work landed. Deploy first (`make deploy`, from the main checkout, never a worktree: `factory deploy-lock --project demo -- make -B -C "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")" deploy` where leads share the deploy), then ship again with the same commits'

      test("deployed_lacks_commit: the fix is the refusal's own deploy line, then the same ship", async () => {
        const { hint, fix } = await refusal(NOT_DEPLOYED)
        expect(fix).toBe(
          'factory deploy-lock --project demo -- make -B -C "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")" deploy && factory issue ship issue_7 --attempt 1 --call ship-1 --met a',
        )
        expect(hint).toBe(
          'deploy from the main checkout of the repo that landed (where CI deploys, wait for its run), then ship again',
        )
      })

      test('a ship of another repo (--repo) gets the hint and no fix: its checkout is not this one', async () => {
        const { hint, fix } = await refusal(NOT_DEPLOYED, ['--repo', 'other', '--commit', 'b'.repeat(40)])
        expect(fix).toBe('')
        expect(hint).toContain('deploy from the main checkout')
      })

      test.each([
        [
          'it waits (dependency: ends by itself); `ship` is taken only from a timed wait or while working',
          'end the turn',
        ],
        [
          'it waits (stalled: x); `ship` is taken only from a timed wait or while working: end the turn',
          'end the turn',
        ],
        ['it waits for an Errand (errand_1: x), so `ship` is not taken now: end the turn', 'end the turn'],
        ['the owner paused it (x), so `ship` is not taken now: end the turn', 'end the turn'],
        [
          "ship refused: this Issue carries the checkpoint `gate` and no Spec was submitted: hand over a Spec; only the owner's own verdict ends the wait: there is no default after the hours",
          'end the turn',
        ],
        ['it shipped: the watch is on, and verify ends it: end the turn', 'Watch ends by itself'],
        [
          'ship refused: an alert regressed your last ship and is still down (api), and this ship names no commit',
          'fix or revert',
        ],
        ["ship refused: the default branch's CI is still red for abc1234: a check failed", 'issue defer'],
        ['ship refused: commit abc is not on origin/master: merge it first', 'names its step'],
      ])('%s: the hint says what to do', async (message, says) => {
        const { hint, fix } = await refusal(message)
        expect(hint).toContain(says)
        expect(fix).toBe('')
      })
    })

    test('--help lists both flags and names --acceptance the older form', async () => {
      const help = (await cli([...ship.slice(0, 2), '--help', '--full'])).out
      expect(help).toContain('--met <text>')
      expect(help).toContain('--not-met <text>')
      expect(help).toContain('older form')
    })
  })

  test("a lead's session fills --attempt; a flag wins; outside a session it stays required", async () => {
    answer = { status: 200, body: { ok: true } }
    const close = ['issue', 'close', 'issue_7', '--outcome', 'done', '--reason', 'it works']
    await cli(close, { FACTORY_SESSION: 'lead-7-3' })
    expect(sent()).toEqual({ attempt: 3, outcome: 'done', reason: 'it works', call: expect.any(String) })
    await cli([...close, '--attempt', '5'], { FACTORY_SESSION: 'lead-7-3' })
    expect(sent().attempt).toBe(5)
    const bare = await cli(close)
    expect(bare.code).toBe(2)
    expect(errorOf(bare.err).message).toContain('attempt')
    // a session that is not a lead's names no attempt
    expect((await cli(close, { FACTORY_SESSION: 'orchestrator' })).code).toBe(2)
  })

  test("an optional attempt (a revision) is filled from the lead's session too", async () => {
    answer = { status: 200, body: { ok: true } }
    await cli(['artifact', 'revise', 'artifact_1', '--content', 'x'], { FACTORY_SESSION: 'lead-12-1' })
    expect(sent().attempt).toBe(1)
  })

  test('a repeatable flag collects every value', async () => {
    answer = { status: 200, body: { ok: true } }
    await cli(['plan', 'settle', '--issue', 'issue_1', '--after', 'issue_2', '--after', 'issue_3'])
    expect(sent()).toEqual({ issue: 'issue_1', after: ['issue_2', 'issue_3'] })
  })

  test('a boolean flag alone is true, and takes true or false', async () => {
    answer = { status: 200, body: { ok: true } }
    await cli(['issue', 'note', 'issue_1', 'go', '--wake'])
    expect(sent()).toMatchObject({ text: 'go', wake: true })
    await cli(['issue', 'note', 'issue_1', 'go', '--wake', 'false'])
    expect(sent()).toMatchObject({ text: 'go', wake: false })
    expect(seen?.url).toBe(`${server.url.href}issues/issue_1/note`)
  })

  test('--format may come before the command', async () => {
    answer = { status: 200, body: healthy }
    const result = await cli(['--format', 'plain', 'health', 'get'])
    expect(result.out.startsWith('status\tok')).toBe(true)
  })

  test('an unknown flag for the command is exit 2 naming the command, and sends nothing', async () => {
    seen = undefined
    const result = await cli(['issue', 'close', 'issue_7', '--bogus', 'x'])
    expect(result.code).toBe(2)
    expect(errorOf(result.err).message).toContain('issue close')
    expect(seen).toBeUndefined()
  })

  test("another command does not know this command's flags", async () => {
    const result = await cli(['health', 'get', '--call', 'x'])
    expect(result.code).toBe(2)
  })

  test('a flag that is not a number is exit 2', async () => {
    const result = await cli(['issue', 'close', 'issue_7', '--attempt', 'two'])
    expect(result.code).toBe(2)
    expect(errorOf(result.err).message).toContain('--attempt')
  })

  test('<command> --help prints the usage with the flags and their marks, on stdout', async () => {
    const result = await cli(['issue', 'close', '--help'])
    expect(result.code).toBe(0)
    expect(result.err).toBe('')
    expect(result.out).toContain('usage: factory issue close <id> [flags]')
    expect(result.out).toContain('--attempt <integer>  required')
    expect(result.out).toContain('--call <text>  1-128 characters')
    expect(result.out).toContain('--body <json>')
    const defer = await cli(['issue', 'defer', '-h'])
    expect(defer.out).toContain('--after <issue-id>  repeatable')
  })

  test('a query parameter shows its enum values and bounds in --help, and a value the contract refuses is exit 2 before anything is sent', async () => {
    const help = (await cli(['issue', 'list', '--help'])).out
    expect(help).toContain('--state <open|closed|all>')
    expect(help).toContain('--limit <n>  integer from 1 to 500')
    expect(help).toContain('--repo <text>  1-200 characters')
    seen = undefined
    const state = await cli(['issue', 'list', '--state', 'nonsense'])
    expect(state.code).toBe(2)
    expect(errorOf(state.err).message).toBe('issue list: --state must be one of open, closed, all, got: nonsense')
    const limit = await cli(['issue', 'list', '--limit', '1000'])
    expect(limit.code).toBe(2)
    expect(errorOf(limit.err).message).toBe('issue list: --limit must be an integer from 1 to 500, got: 1000')
    expect((await cli(['issue', 'list', '--limit', '2.5'])).code).toBe(2)
    expect(seen).toBeUndefined()
  })

  test('the read group says its verbs need a token, so a tokenless caller reads it before it sends', async () => {
    const out = (await cli(['read', '--help'])).out
    expect(out).toContain('FACTORY_READ_TOKEN')
    expect(out).toContain('401')
  })

  test('a group --help prints the whole line of a verb that has one', async () => {
    const out = (await cli(['read', '--help'])).out
    expect(Buffer.byteLength(out)).toBeLessThan(6136)
    const written = new Set(VERB_DOCS.map((doc) => doc.command))
    const cut = out.split('\n').filter((line) => line.endsWith('...'))
    expect(cut.filter((line) => written.has(line.trim().split(/\s+/).slice(0, 2).join(' ')))).toEqual([])
  })

  test('a group --help lists its verbs with their summaries, filtered like the top-level help', async () => {
    const session = (await cli(['issue', '--help'], { FACTORY_SESSION: 'lead-12-1' })).out
    expect(session).toContain('issue ship <id>')
    expect(session).not.toContain('issue new')
    expect((await cli(['issue', '--help'])).out).toContain('issue new')
  })

  test('the top-level help lists commands, not their flags', async () => {
    const out = (await cli(['--help', '--all'])).out
    expect(out).toContain('close <id>')
    expect(out).not.toContain('--attempt <')
  })
})

/** A command line as the shell reads it: words split on spaces, single and double quotes joined into one word. */
function shellSplit(line: string): string[] {
  const words: string[] = []
  let word: string | undefined
  let quote: string | undefined
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = undefined
      else word += char
    } else if (char === "'" || char === '"') {
      quote = char
      word ??= ''
    } else if (char === ' ') {
      if (word !== undefined) words.push(word)
      word = undefined
    } else {
      word = (word ?? '') + char
    }
  }
  if (word !== undefined) words.push(word)
  return words
}

const fixOf = (text: string) => z.object({ error: z.object({ fix: z.string() }) }).parse(JSON.parse(text)).error.fix

describe('an error line carries a fix', () => {
  const listed = readFileSync(join(import.meta.dir, 'fixtures/refused-commands.txt'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => {
      const [kind = '', command = ''] = line.split('|').map((part) => part.trim())
      return { kind, command }
    })
  const refused = listed.filter(({ kind }) => kind !== 'answered')
  const answered = listed.filter(({ kind }) => kind === 'answered')

  /** The stub's answer for a command's verb: an empty list of what it lists, else the current one. */
  const bodyOf = (words: readonly string[]): { status: number; body: unknown } => {
    const verb = words.slice(0, 2).join(' ')
    if (verb === 'issue list') return { status: 200, body: { issues: [], total: 0, omitted: 0 } }
    if (verb === 'signal list') return { status: 200, body: { signals: [], total: 0, omitted: 0 } }
    if (verb === 'read sessions') return { status: 200, body: { sessions: [], next: null } }
    if (verb === 'read chain')
      return { status: 200, body: { at: '2026-12-07T00:00:00.000Z', nodes: [], edges: [], blocking: {} } }
    if (verb === 'signal file')
      return { status: 200, body: { outcome: 'filed', detail: 'new', issue: null, signal: null, reason: null } }
    return answer
  }

  /** A fixture line's environment and words, with the checkout the lead stands in made. */
  const parsed = async (command: string, kind: string) => {
    await mkdir(join(dir, 'software-factory', '.git'), { recursive: true })
    const words = shellSplit(command.replaceAll('$DIR', dir))
    const env: Record<string, string> = { FACTORY_TOKEN: 'agent-t' }
    while (/^[A-Z_]+=/.test(words[0] ?? '')) {
      const [name = '', ...value] = (words.shift() ?? '').split('=')
      env[name] = value.join('=')
    }
    expect(words.shift()).toBe('factory')
    return { words, env, cwd: kind === 'unplaced' ? dir : join(dir, 'software-factory') }
  }

  test('every refused command of the fixture ends in a fix that itself parses', async () => {
    await writeFile(join(dir, 'facts.json'), '{"why":"x"}')
    expect(refused.length).toBeGreaterThan(5)
    for (const { kind, command } of refused) {
      const { words, env, cwd } = await parsed(command, kind)
      answer =
        kind === '403' ? { status: 403, body: { error: 'agent tokens cannot do that', code: 'forbidden' } } : answer
      const result = await cli(words, env, cwd)
      expect(result.code, command).not.toBe(0)
      expect(result.out).toBe('')
      const fix = fixOf(result.err)
      expect(fix, command).not.toBe('')
      const fixWords = shellSplit(fix)
      expect(fixWords.shift()).toBe('factory')
      // --help parses the command's flags (stage 2) and stops before anything is read or sent
      expect((await cli([...fixWords, '--help'], env, cwd)).code, fix).toBe(0)
    }
  })

  test('every answered command of the fixture prints what its fix prints and says so in one notice line', async () => {
    expect(answered.length).toBeGreaterThanOrEqual(6)
    for (const { kind, command } of answered) {
      const { words, env, cwd } = await parsed(command, kind)
      answer = bodyOf(words)
      const result = await cli(words, env, cwd)
      expect(result.code, command).toBe(0)
      if (asksForJson(words)) {
        // asked for JSON, it answers only JSON: test/held.test.ts says where the notice goes
        expect(result.err, command).toBe('')
        expect(() => JSON.parse(result.out), command).not.toThrow()
        continue
      }
      const lines = result.err.trimEnd().split('\n')
      expect(lines, command).toHaveLength(1)
      const { notice } = z
        .object({ notice: z.object({ kind: z.literal('correction'), message: z.string(), fix: z.string() }) })
        .parse(JSON.parse(lines[0] ?? ''))
      const fixWords = shellSplit(notice.fix)
      expect(fixWords.shift()).toBe('factory')
      const again = await cli(fixWords, env, cwd)
      expect(again.err, notice.fix).toBe('')
      expect(again.out, command).toBe(result.out)
    }
  })

  test('an unknown flag names the nearest flag and the fix replaces it', async () => {
    const result = await cli(['issue', 'list', '--stat=open', '--limt', '5'])
    const error = JSON.parse(result.err).error
    expect(result.code).toBe(2)
    // two flags are equally near --stat? only --state is: one edit
    expect(error.hint).toContain('did you mean --state?')
    expect(error.fix).toBe('factory issue list --state=open --limt 5')
  })

  test('issue list reads --project X as --repo X, with and without =, and says so', async () => {
    answer = { status: 200, body: { issues: [], total: 0, omitted: 0 } }
    for (const flags of [['--project', 'shutterflow'], ['--project=shutterflow']]) {
      const result = await cli(['issue', 'list', ...flags])
      expect(result.code).toBe(0)
      expect(new URL(seen?.url ?? '').searchParams.get('repo')).toBe('shutterflow')
      expect(noticesOf(result.err)[0]?.message).toBe('--project shutterflow read as --repo shutterflow')
    }
  })

  test('issue list --project with no name, or with a flag for its name, stays refused and nothing is sent', async () => {
    for (const flags of [['--project='], ['--project', '--state', 'open']]) {
      seen = undefined
      const result = await cli(['issue', 'list', ...flags])
      expect(result.code).toBe(2)
      expect(seen).toBeUndefined()
    }
  })

  test('issue list with --project and --repo both typed stays refused, and nothing is sent', async () => {
    seen = undefined
    const result = await cli(['issue', 'list', '--project', 'a', '--repo', 'b'])
    expect(result.code).toBe(2)
    expect(seen).toBeUndefined()
  })

  test('an invalid_request the operation has no fix for names its verb help as fix', async () => {
    answer = {
      status: 422,
      body: {
        error: 'the query does not match the contract: Expected string',
        code: 'invalid_request',
        details: { fields: ['limit'] },
      },
    }
    const result = await cli(['issue', 'show', '5128'])
    expect(result.code).toBe(2)
    expect(fixOf(result.err)).toBe('factory issue show --help')
  })

  test('a 422 of issue ship is an invalid_request too: its fix is the verb help, not a deploy line', async () => {
    answer = {
      status: 422,
      body: { error: 'the body does not match the contract: Expected string', code: 'invalid_request' },
    }
    const result = await cli(['issue', 'ship', '5128', '--attempt', '1', '--met', 'a'])
    expect(fixOf(result.err)).toBe('factory issue ship --help')
  })

  test('a flag with nothing near it says so and points at --help', async () => {
    const result = await cli(['issue', 'show', '5128', '--josn'])
    const error = JSON.parse(result.err).error
    expect(error.hint).toContain('no flag of issue show is near --josn')
    expect(error.fix).toBe('factory issue show --help')
  })

  test('a lead-session issue new ends in a signal file command holding the title it was given', async () => {
    answer = { status: 403, body: { error: 'forbidden', code: 'forbidden' } }
    const result = await cli(
      ['issue', 'new', '--repo', 'software-factory', '--title', 'Fix the thing', '--facts', '{"why":"x"}'],
      { FACTORY_TOKEN: 'agent-t', FACTORY_SESSION: 'lead-5159-1' },
    )
    expect(result.code).toBe(3)
    expect(fixOf(result.err)).toBe(
      'factory signal file --from agent:software-factory --repo software-factory --title "Fix the thing" --text "@<your facts>"',
    )
  })

  test('a work repo refusal has no signal fix: the signal would be dropped', async () => {
    answer = { status: 403, body: { error: 'day-job is a work repo: nothing is filed there', code: 'forbidden' } }
    const result = await cli(['issue', 'new', '--repo', 'day-job', '--title', 't', '--facts', '{}'], {
      FACTORY_TOKEN: 'agent-t',
      FACTORY_SESSION: 'thread-1',
    })
    expect(fixOf(result.err)).toBe('')
  })

  test('outside a lead session the same 403 has no signal fix', async () => {
    answer = { status: 403, body: { error: 'forbidden', code: 'forbidden' } }
    const result = await cli(['issue', 'new', '--repo', 'software-factory', '--title', 't', '--facts', '{}'], {
      FACTORY_TOKEN: 'owner-t',
    })
    expect(fixOf(result.err)).toBe('')
  })

  test('an issue ask whose --options is an object states the shape and fixes to --schema', async () => {
    const result = await cli(['issue', 'ask', '5159', '--attempt', '1', '--options', '{"a":1}'])
    const error = JSON.parse(result.err).error
    expect(error.message).toContain('a JSON array of 2 to 4 {label, leadsTo, cost, reversible}')
    expect(error.fix).toBe('factory issue ask 5159 --schema')
  })

  test('a notice is one JSON line', () => {
    expect(JSON.parse(noticeLine({ kind: 'correction', message: 'm', fix: 'f' }))).toEqual({
      notice: { kind: 'correction', message: 'm', fix: 'f' },
    })
  })
})

const noticesOf = (err: string) =>
  err
    .trimEnd()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line).notice)

describe('clear intent is corrected, not refused', () => {
  test('--json on a verb is --format json', async () => {
    answer = { status: 200, body: { issues: [], total: 0, omitted: 0 } }
    const corrected = await cli(['issue', 'list', '--json'])
    const plain = await cli(['issue', 'list', '--format', 'json'])
    expect(corrected).toEqual(plain)
    expect(corrected).toMatchObject({ code: 0, err: '' })
  })

  test('--json beside an explicit --format is left to the usage error', async () => {
    const result = await cli(['issue', 'list', '--format', 'plain', '--json'])
    expect(result.code).toBe(2)
    expect(result.out).toBe('')
  })

  test('--attempt on a read is dropped, with or without =', async () => {
    answer = { status: 200, body: { issues: [], total: 0, omitted: 0 } }
    const plain = await cli(['issue', 'list'])
    for (const given of [['--attempt', '3'], ['--attempt=3']]) {
      const result = await cli(['issue', 'list', ...given])
      expect(result.code).toBe(0)
      expect(result.out).toBe(plain.out)
      expect(noticesOf(result.err)).toEqual([
        {
          kind: 'correction',
          message: '--attempt 3 dropped: issue list takes no attempt',
          fix: 'factory issue list',
        },
      ])
    }
  })

  test('--attempt on a verb whose body has it stays', async () => {
    answer = { status: 200, body: { ok: true } }
    const result = await cli(['issue', 'ask', '5159', '--attempt', '2', '--question', 'q'], {
      FACTORY_TOKEN: 'agent-t',
    })
    expect(result.err).not.toContain('"notice"')
    expect(JSON.parse(seen?.body ?? '{}')).toMatchObject({ attempt: 2 })
  })

  test('--state all on a list without it is dropped; queued reads as open and says so', async () => {
    answer = { status: 200, body: { signals: [], total: 0, omitted: 0 } }
    const all = await cli(['signal', 'list', '--state', 'all'])
    expect(all.code).toBe(0)
    expect(seen?.url).not.toContain('state=')
    expect(noticesOf(all.err)).toHaveLength(1)
    expect(noticesOf(all.err)[0].fix).toBe('factory signal list')
    answer = { status: 200, body: { issues: [], total: 0, omitted: 0 } }
    for (const word of ['queued', 'running', 'waiting', 'active']) {
      const result = await cli(['issue', 'list', '--state', word, '--limit', '5'])
      expect(result.code).toBe(0)
      expect(seen?.url).toContain('state=open')
      expect(noticesOf(result.err)).toHaveLength(1)
      expect(noticesOf(result.err)[0].message).toContain('--format plain shows each Issue')
      expect(noticesOf(result.err)[0].fix).toBe('factory issue list --state open --limit 5')
    }
    // a state the list has is no correction
    await cli(['issue', 'list', '--state', 'all'])
    expect(seen?.url).toContain('state=all')
  })

  test('a cut signal list carries one notice, a whole one none', async () => {
    answer = { status: 200, body: { signals: [], total: 201, omitted: 1 } }
    const open = await cli(['signal', 'list'])
    expect(noticesOf(open.err).map((notice) => notice.message)).toEqual([
      '1 of 201 signals are left out: the list holds at most 200; --state narrows it',
    ])
    const held = await cli(['signal', 'list', '--state', 'held'])
    expect(noticesOf(held.err).map((notice) => notice.message)).toEqual([
      '1 of 201 signals are left out: the list holds at most 200',
    ])
    const json = await cli(['signal', 'list', '--format', 'json'])
    expect(JSON.parse(json.out)).toMatchObject({ total: 201, omitted: 1, notices: [{ kind: 'correction' }] })
    expect(json.err).toBe('')
    answer = { status: 200, body: { signals: [], total: 200, omitted: 0 } }
    expect((await cli(['signal', 'list'])).err).toBe('')
  })

  test('an Issue id after read sessions is --issue, N or issue_N', async () => {
    answer = { status: 200, body: { sessions: [], next: null } }
    for (const id of ['4552', 'issue_4552']) {
      const result = await cli(['read', 'sessions', id, '--limit', '5'], { FACTORY_TOKEN: 'agent-t' })
      expect(result.code).toBe(0)
      expect(seen?.url).toContain('issue=issue_4552')
      expect(seen?.url).toContain('limit=5')
      expect(noticesOf(result.err)).toEqual([
        {
          kind: 'correction',
          message: `positional ${id} read as --issue ${id}`,
          fix: `factory read sessions --limit 5 --issue ${id}`,
        },
      ])
    }
  })

  test('an Issue id after read chain is --issue', async () => {
    answer = { status: 200, body: { at: '2026-12-07T00:00:00.000Z', nodes: [], edges: [], blocking: {} } }
    const result = await cli(['read', 'chain', 'issue_4904'], { FACTORY_TOKEN: 'agent-t' })
    expect(result.code).toBe(0)
    expect(seen?.url).toContain('issue=issue_4904')
    expect(noticesOf(result.err)[0].fix).toBe('factory read chain --issue issue_4904')
  })

  test('a positional that is not an Issue id, a second one, or an --issue given stay refused', async () => {
    for (const argv of [
      ['read', 'sessions', 'lead-4552-1'],
      ['read', 'sessions', '4552', '4553'],
      ['read', 'sessions', '4552', '--issue', '7'],
    ]) {
      const result = await cli(argv)
      expect(result.code, argv.join(' ')).toBe(2)
      expect(result.err).not.toContain('"notice"')
    }
  })

  test('signal file without --from in a lead session is from agent:<repo> of the checkout, a worktree included', async () => {
    answer = { status: 200, body: { outcome: 'filed', detail: 'new', issue: null, signal: null, reason: null } }
    const main = join(dir, 'main-repo')
    const worktree = join(dir, 'elsewhere', 'wt')
    await mkdir(join(main, '.git', 'worktrees', 'wt'), { recursive: true })
    await mkdir(worktree, { recursive: true })
    await writeFile(join(worktree, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'wt')}\n`)
    const env = { FACTORY_SESSION: 'lead-9-1', FACTORY_TOKEN: 'agent-t' }
    for (const cwd of [main, worktree, join(worktree, 'sub')]) {
      await mkdir(cwd, { recursive: true })
      const result = await cli(['signal', 'file', '--title', 't', '--text', 'x'], env, cwd)
      expect(result.code).toBe(0)
      expect(JSON.parse(seen?.body ?? '{}')).toMatchObject({ from: 'agent:main-repo', filer: 'issue_9' })
      expect(noticesOf(result.err)).toHaveLength(1)
      expect(noticesOf(result.err)[0].fix).toBe('factory signal file --from agent:main-repo --title t --text x')
    }
  })

  test('an explicit --from wins and says nothing; outside a lead session the verb still refuses with a fix', async () => {
    answer = { status: 200, body: { outcome: 'filed', detail: 'new', issue: null, signal: null, reason: null } }
    const env = { FACTORY_SESSION: 'lead-9-1', FACTORY_TOKEN: 'agent-t' }
    const given = await cli(['signal', 'file', '--from', 'agent:other', '--title', 't'], env, join(dir, 'main-repo'))
    expect(given.err).toBe('')
    expect(JSON.parse(seen?.body ?? '{}')).toMatchObject({ from: 'agent:other' })
    for (const [session, cwd] of [
      [{}, join(dir, 'main-repo')],
      [{ FACTORY_SESSION: 'lead-9-1' }, dir],
    ] as const) {
      const result = await cli(['signal', 'file', '--title', 't'], { FACTORY_TOKEN: 'agent-t', ...session }, cwd)
      expect(result.code).toBe(2)
      expect(fixOf(result.err)).toBe('factory signal file --from "agent:<repo>" --title t')
    }
  })

  test('words after -- are never rewritten', async () => {
    answer = { status: 200, body: {} }
    const result = await cli(['session', 'note', 'lead-1-1', '--', '--json'], { FACTORY_TOKEN: 'agent-t' })
    expect(result.err).not.toContain('"notice"')
    expect(JSON.parse(seen?.body ?? '{}')).toMatchObject({ text: '--json' })
    // `slot run` is dispatched before any correction; for a generated verb the terminator ends the corrections
    const op = OPERATIONS.find((o) => o.operationId === 'issue.list')
    if (!op) throw new Error('issue.list is generated')
    expect(correctFlags(op, ['issue', 'list', '--', '--json', '--attempt', '1', '--state', 'all'])).toEqual({
      argv: ['issue', 'list', '--', '--json', '--attempt', '1', '--state', 'all'],
      notices: [],
    })
  })
})

describe('counted aliases', () => {
  const pairs: [string[], string[], string][] = [
    [['artifact', 'get', 'art_1'], ['artifact', 'show', 'art_1'], 'artifact get'],
    [['issue', 'get', 'issue_12'], ['issue', 'show', 'issue_12'], 'issue get'],
    [['read', 'loops'], ['loop', 'list'], 'read loops'],
    [['read', 'issue', 'issue_12'], ['issue', 'show', 'issue_12'], 'read issue'],
    [['read', 'issues'], ['issue', 'list'], 'read issues'],
    [['health'], ['health', 'get'], 'health'],
  ]

  test.each(pairs)(
    '%j answers as %j, with exactly one alias notice naming the new words',
    async (old, current, from) => {
      // the body need not fit the contract: the alias must give the target's answer, whatever it is
      answer = { status: 200, body: healthy }
      const target = await cli(current)
      const aliased = await cli(old)
      expect(aliased.code).toBe(target.code)
      expect(aliased.out).toBe(target.out)
      expect(target.err).not.toContain('"notice"')
      const notices = noticesOf(
        aliased.err
          .split('\n')
          .filter((line) => line.includes('"notice"'))
          .join('\n'),
      )
      const to = current.slice(0, 2).join(' ')
      expect(notices).toEqual([
        { kind: 'alias', message: `factory ${from} is now factory ${to}`, fix: expect.any(String) },
      ])
    },
  )

  test('a noun that has get keeps it: no alias shadows a command', async () => {
    const result = await cli(['capacity', 'get'])
    expect(result.err).not.toContain('"notice"')
  })

  test('the fix is the new command as it can be run', async () => {
    answer = { status: 200, body: healthy }
    const aliased = await cli(['artifact', 'get', 'art_1', '--format', 'plain'])
    const fix = noticesOf(
      aliased.err
        .split('\n')
        .filter((line) => line.includes('"notice"'))
        .join('\n'),
    )[0].fix
    expect(fix).toBe('factory artifact show art_1 --format plain')
    expect((await cli(shellSplit(fix).slice(1))).err).not.toContain('"notice"')
  })

  test('a refused <project>/<plan> names the command that shows the project', async () => {
    answer = { status: 404, body: { error: 'project solo has no plan nope', code: 'not_found' } }
    const result = await cli(['plan', 'show', 'solo/nope'], { FACTORY_TOKEN: 'owner-token-0123456789' })
    expect(JSON.parse(result.err).error.fix).toBe('factory plan show solo')
    answer = { status: 404, body: { error: 'no project nope', code: 'not_found' } }
    const unknown = await cli(['plan', 'show', 'nope/ag'], { FACTORY_TOKEN: 'owner-token-0123456789' })
    expect(JSON.parse(unknown.err).error.fix).not.toBe('factory plan show nope')
    expect((await cli(['plan', 'show', '--help'])).out).toContain('<project>/<plan>')
  })

  test('retired commands still answer with their replacement', async () => {
    const result = await cli(['project', 'plan', 'x'])
    expect(result.code).toBe(2)
    expect(JSON.parse(result.err).error.hint).toBe('use: factory plan show <project>')
  })
})

describe('thread name', () => {
  const env = { FACTORY_TOKEN: 'owner-token-0123456789', FACTORY_THREAD: '12' }

  test('--clear sends a null title, the way back of a chat that had no name', async () => {
    answer = { status: 200, body: { thread: 12, title: 'his words', was: 'Queue speed' } }
    expect((await cli(['thread', 'name', '--clear'], env)).code).toBe(0)
    expect(seen?.url).toEndWith('/v1/threads/12/name')
    expect(seen?.body).toBe('{"title":null}')
  })
})
