import { wholeError } from './error-line.ts'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { FACTS_EXAMPLE, FACTS_KEYS, FILING, NewIssueBody, SIGNAL_TEXT_GUIDE } from '@software-factory/contract'
import { run } from '../src/run.ts'

let server: ReturnType<typeof Bun.serve>
let dir: string
let answer: { status: number; body: unknown } = { status: 200, body: {} }
let calls = 0
let sentBody = ''

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-filing-')
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      calls++
      sentBody = await request.text()
      return Response.json(answer.body, { status: answer.status })
    },
  })
})

afterAll(async () => {
  await server.stop(true)
  await rm(dir, { recursive: true, force: true })
})

async function cli(argv: string[], env: Record<string, string> = {}) {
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
    stdin: () => Promise.resolve(''),
    readFile: (path) => Bun.file(path).text(),
  })
  return { code, out, err }
}

const errorLine = wholeError
const filed = { status: 200, body: { issue: 'issue_1', id: 'issue_1', state: 'open', filed: true } }

describe('the filing contract', () => {
  test('its example parses with the server body schema', () => {
    expect(NewIssueBody.safeParse({ repo: 'r', title: 't', facts: FACTS_EXAMPLE }).success).toBe(true)
    expect(Object.keys(FACTS_EXAMPLE)).toEqual(FACTS_KEYS.map((k) => k.key))
  })

  test('issue new --help --full carries the keys, the example, the factory path and FACTORY_TOKEN', async () => {
    const { code, out } = await cli(['issue', 'new', '--help', '--full'])
    expect(code).toBe(0)
    for (const { key } of FACTS_KEYS) expect(out).toContain(key)
    expect(out).toContain(JSON.stringify(FACTS_EXAMPLE, null, 2))
    expect(out).toContain('factory issue new --repo <repo> --title <title> --facts @file')
    expect(out).toContain('factory signal file --from agent:<your repo> --repo <that repo>')
    // the friction route: one signal on software-factory, never an Issue filed by the agent
    expect(out).toContain('factory signal file --from agent:<your repo> --repo software-factory')
    // a lead cannot pass --after anywhere: the guide sends ordered follow-ups to the plan file
    expect(out).toContain('A signal carries no `after`')
    expect(out).toContain('Never file that Issue yourself')
    expect(out).toContain('FACTORY_TOKEN')
    expect(out).toContain('not markdown')
    expect(out).not.toMatch(/\brd\b/)
  })

  test('every hand-written verb answers --help with its usage line, exit 0', async () => {
    for (const [argv, usage] of [
      [['plan', 'schema', '--help'], 'usage: factory plan schema'],
      [['plan', 'check', '--help'], 'usage: factory plan check [path]'],
      [['deploy-lock', '--help'], 'usage: factory deploy-lock --project <name> -- <cmd>'],
      [['merge-lock', '--help'], 'usage: factory merge-lock --project <name> -- <cmd>'],
      [['role', 'get', '--help'], 'usage: factory role get <role>'],
    ] as const) {
      const { code, out } = await cli([...argv])
      expect(code).toBe(0)
      expect(out).toContain(usage)
    }
  })

  test('other commands keep their help', async () => {
    expect((await cli(['issue', 'close', '--help'])).out).not.toContain('factory issue new --repo')
  })

  test('issue schema prints the guide in plain and the contract in json, without the network', async () => {
    calls = 0
    const plain = await cli(['issue', 'schema'])
    expect(plain.code).toBe(0)
    expect(plain.out).toContain('factory issue new --repo <repo> --title <title> --facts @file')
    expect(plain.out).not.toMatch(/\brd\b/)
    const json = await cli(['issue', 'schema', '--format', 'json'])
    const contract = JSON.parse(json.out)
    expect(contract.facts.keys.map((k: { key: string }) => k.key)).toEqual(FACTS_KEYS.map((k) => k.key))
    expect(contract.facts.example).toEqual(FACTS_EXAMPLE)
    expect(calls).toBe(0)
  })

  test('markdown in --facts is exit 2 and the hint names the keys and issue schema', async () => {
    const file = join(dir, 'facts.md')
    await writeFile(file, '# Why\n\nbecause\n')
    const result = await cli(['issue', 'new', '--repo', 'r', '--title', 't', '--facts', `@${file}`])
    expect(result.code).toBe(2)
    const error = errorLine(result.err)
    expect(error.message).toBe('issue new: --facts is not JSON')
    for (const word of ['"why"', '"what"', '"change"', '"acceptance"', '"decided"', '"not"', 'factory issue schema'])
      expect(error.hint).toContain(word)
  })

  test('the contract names the seat, and --seat must be a JSON object', async () => {
    expect(NewIssueBody.safeParse({ repo: 'r', title: 't', seat: FILING.seat.example }).success).toBe(true)
    const plain = await cli(['issue', 'schema'])
    expect(plain.out).toContain('--seat')
    const array = await cli(['issue', 'new', '--repo', 'r', '--title', 't', '--seat', '[1]'])
    expect(array.code).toBe(2)
    expect(errorLine(array.err).message).toBe('issue new: --seat must be a JSON object, got array')
  })

  test('--facts that is JSON but not an object is exit 2', async () => {
    const array = await cli(['issue', 'new', '--repo', 'r', '--title', 't', '--facts', '[1]'])
    expect(array.code).toBe(2)
    expect(errorLine(array.err).message).toBe('issue new: --facts must be a JSON object, got array')
    expect(errorLine(array.err).hint).toContain('factory issue schema')
    const text = await cli(['issue', 'new', '--repo', 'r', '--title', 't', '--facts', '"x"'])
    expect(errorLine(text.err).message).toContain('got string')
    const nothing = await cli(['issue', 'new', '--repo', 'r', '--title', 't', '--facts', 'null'])
    expect(errorLine(nothing.err).message).toContain('got null')
  })

  test('a 401 names the token and secrets-run, never rd', async () => {
    answer = { status: 401, body: { error: 'a bearer token is required', code: 'unauthorized' } }
    const filing = await cli(['issue', 'new', '--repo', 'r', '--title', 't'])
    expect(filing.code).toBe(3)
    expect(errorLine(filing.err).hint).toContain('secrets-run')
    expect(errorLine(filing.err).hint).not.toMatch(/\brd\b/)
    const other = await cli(['issue', 'list'])
    expect(errorLine(other.err).hint).toContain('set FACTORY_TOKEN')
    expect(errorLine(other.err).hint).not.toMatch(/\brd\b/)
  })

  test('errand raise and issue ask take --call, as ship and defer do', async () => {
    answer = { status: 200, body: {} }
    for (const argv of [
      ['errand', 'raise', '1', '--attempt', '1', '--summary', 's', '--need', 'hands', '--tried', 't', '--call', 'e-1'],
      ['issue', 'ask', '1', '--attempt', '1', '--question', 'q', '--call', 'a-1'],
    ]) {
      sentBody = ''
      const result = await cli(argv)
      expect(result.err).not.toContain('Unknown option')
      expect(JSON.parse(sentBody)).toMatchObject({ call: argv.at(-1) })
    }
  })

  test('a signal kind of bug names the allowed kinds and where bug and feature belong', async () => {
    const result = await cli(['signal', 'file', '--from', 'agent:x', '--kind', 'bug', '--title', 't'])
    expect(result.code).toBe(2)
    const error = errorLine(result.err)
    expect(error.message).toContain('must be one of request, feedback, remark')
    expect(error.hint).toContain('factory issue new --kind bug|feature|chore')
  })

  test("a lead's signal names its Issue as the filer; a session that is no lead's names none", async () => {
    answer = { status: 200, body: {} }
    const file = ['signal', 'file', '--from', 'agent:x', '--title', 't']
    await cli(file, { FACTORY_SESSION: 'lead-926-2' })
    expect(JSON.parse(sentBody)).toMatchObject({ filer: 'issue_926' })
    await cli(file, { FACTORY_SESSION: 'implementer-3' })
    expect(JSON.parse(sentBody)).not.toHaveProperty('filer')
    await cli(file)
    expect(JSON.parse(sentBody)).not.toHaveProperty('filer')
  })

  test("a lead's door route names the lead's Issue unless --issue says otherwise", async () => {
    answer = { status: 200, body: {} }
    const set = ['door', 'route-set', '--source', 'kuma', '--monitor', 'm', '--repo', 'r']
    const remove = ['door', 'route-remove', '--source', 'kuma', '--monitor', 'm']
    await cli(set, { FACTORY_SESSION: 'lead-2055-1' })
    expect(JSON.parse(sentBody)).toMatchObject({ issue: 'issue_2055' })
    await cli(remove, { FACTORY_SESSION: 'lead-2055-1' })
    expect(JSON.parse(sentBody)).toMatchObject({ issue: 'issue_2055' })
    await cli([...set, '--issue', 'issue_7'], { FACTORY_SESSION: 'lead-2055-1' })
    expect(JSON.parse(sentBody)).toMatchObject({ issue: 'issue_7' })
    await cli(set)
    expect(JSON.parse(sentBody)).not.toHaveProperty('issue')
  })

  test("a lead's Errand close names the lead's Issue unless --issue says otherwise", async () => {
    answer = { status: 200, body: {} }
    const close = ['errand', 'done', 'errand_1', '--outcome', 'not_needed', '--note', 'not needed']
    await cli(close, { FACTORY_SESSION: 'lead-2055-1' })
    expect(JSON.parse(sentBody)).toMatchObject({ issue: 'issue_2055' })
    await cli([...close, '--issue', 'issue_7'], { FACTORY_SESSION: 'lead-2055-1' })
    expect(JSON.parse(sentBody)).toMatchObject({ issue: 'issue_7' })
    await cli(close)
    expect(JSON.parse(sentBody)).not.toHaveProperty('issue')
  })

  test("a lead's request for the owner's hands names the lead's Issue unless --issue says otherwise", async () => {
    answer = { status: 200, body: {} }
    const request = ['errand', 'request', '--source', 'ask-human', '--text', 'Plug it in', '--need', 'hands']
    await cli(request, { FACTORY_SESSION: 'lead-2055-1' })
    expect(JSON.parse(sentBody)).toMatchObject({ issue: 'issue_2055' })
    await cli([...request, '--issue', 'issue_7'], { FACTORY_SESSION: 'lead-2055-1' })
    expect(JSON.parse(sentBody)).toMatchObject({ issue: 'issue_7' })
    await cli(request)
    expect(JSON.parse(sentBody)).not.toHaveProperty('issue')
  })

  test('the limits the server holds are in the help of the verbs they bound', async () => {
    const { MAX_CONTENT, MAX_TITLE } = await import('../../server/src/domains/checkpoints/artifact.ts')
    const submit = (await cli(['artifact', 'submit', '--help', '--full'])).out
    expect(submit).toContain(`--title at most ${MAX_TITLE} characters`)
    expect(submit).toContain(`--content at most ${MAX_CONTENT} characters`)
    expect(submit).toContain('starts from apps/console/templates/artifact.html')
    expect(submit).toContain('declares color-scheme')
    expect(submit).toContain('never ASCII art')
    expect(submit).toContain('apps/console/scripts/diagram.ts')
    expect((await cli(['issue', 'ship', '--help'])).out).toContain('1-4000 characters')
    const errand = (await cli(['errand', 'raise', '--help', '--full'])).out
    for (const word of ['--tried', 'factory door token new', 'secrets-run']) expect(errand).toContain(word)
  })

  test("the rules a lead's brief left to its verbs are in the help of each verb", async () => {
    const help = async (...words: string[]) => (await cli([...words, '--help', '--full'])).out
    for (const word of [
      'A Spec is your plan, not a question',
      '"## Build" section (what you will build, at most 8 lines)',
      'at most 4000 characters (an HTML Spec: its visible text outside details)',
      'field standard tools',
      'build at once: it does not wait',
      "Only an owner gate's Spec waits for his verdict",
    ])
      expect(await help('artifact', 'submit')).toContain(word)
    expect(await help('artifact', 'submit')).not.toContain('a new public surface')
    for (const word of [
      'what a product does for its users',
      'under Decided in your Spec, never as a Decision',
      '"Is this plan right?" is not a question',
      'amends the open Decision',
      'factory decision take-default',
    ])
      expect(await help('issue', 'ask')).toContain(word)
    for (const word of ['approve or merge a pull request', 'never `op`', 'make -C <worktree> <target>'])
      expect(await help('errand', 'raise')).toContain(word)
    expect(await help('artifact', 'revise')).toContain('(409)')
    expect(await help('artifact', 'revise')).toContain('at most 4000 characters of text outside <details> blocks')
    expect(await help('issue', 'new')).toContain('Nothing waits on it')
    expect(await help('artifact', 'annotation-reply')).toContain('refused while one is unanswered')
    expect(await help('issue', 'defer')).toContain('every 15 minutes')
    expect(await help('issue', 'ship')).toContain('--met "<what shows it>" or --not-met "<why>"')
    expect(await help('issue', 'ship')).toContain('the older form')
    expect(await help('decision', 'take-default')).toContain('default taken')
  })

  test('a 422 on issue new points to issue schema', async () => {
    answer = { status: 422, body: { error: 'facts must be an object', code: 'invalid_body' } }
    const result = await cli(['issue', 'new', '--repo', 'r', '--title', 't'])
    expect(result.code).toBe(2)
    expect(errorLine(result.err).message).toBe('facts must be an object')
    expect(errorLine(result.err).hint).toContain('factory issue schema')
  })

  test('signal file --help names the six keys, and issue schema lists them', async () => {
    const help = (await cli(['signal', 'file', '--help'])).out
    expect(help).toContain(SIGNAL_TEXT_GUIDE)
    const json = JSON.parse((await cli(['issue', 'schema', '--format', 'json'])).out)
    expect(json.facts.keys.map((k: { key: string }) => k.key)).toEqual([
      'why',
      'what',
      'change',
      'acceptance',
      'decided',
      'not',
    ])
  })

  test('--text @file is sent in the body', async () => {
    const file = join(dir, 'text.md')
    await writeFile(file, 'some prose')
    answer = filed
    const result = await cli(['issue', 'new', '--repo', 'r', '--title', 't', '--text', `@${file}`])
    expect(result.code).toBe(0)
    expect(JSON.parse(sentBody)).toEqual({ repo: 'r', title: 't', text: 'some prose', key: expect.any(String) })
  })
})

describe('issue ship --picture', () => {
  const ship = (path: string) =>
    run(['issue', 'ship', 'issue_1', '--attempt', '1', '--call', 'ship-1', '--met', 'ok', '--picture', path], {
      env: { FACTORY_URL: server.url.href },
      out: () => {},
      err: () => {},
      stdin: () => Promise.resolve(''),
      readFile: (file) => Bun.file(file).text(),
      readBase64: async (file) => Buffer.from(await Bun.file(file).arrayBuffer()).toString('base64'),
    })

  test('sends the file bytes in base64, never its path', async () => {
    const file = join(dir, 'shot.png')
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255, 128])
    await writeFile(file, bytes)
    await ship(file)
    expect(JSON.parse(sentBody).picture).toBe(Buffer.from(bytes).toString('base64'))
  })

  test('a file that cannot be read is exit 2 and nothing is sent', async () => {
    calls = 0
    expect(await ship(join(dir, 'missing.png'))).toBe(2)
    expect(calls).toBe(0)
  })
})
