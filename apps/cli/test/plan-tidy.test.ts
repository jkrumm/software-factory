import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PlanRowView } from '@software-factory/contract'
import { parse } from 'yaml'
import { run } from '../src/run.ts'

let dir: string
let server: ReturnType<typeof Bun.serve>
let rows: PlanRowView[] = []
let answer: (() => Response) | null = null

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-tidy-')
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () =>
      answer
        ? answer()
        : Response.json({ project: 'repo-a', sha: null, error: null, warnings: [], pruned: 0, chunks: {}, rows }),
  })
})

afterAll(async () => {
  await server.stop(true)
  await rm(dir, { recursive: true, force: true })
})

const view = (key: string, over: Partial<PlanRowView>): PlanRowView => ({
  key,
  title: key,
  short: key,
  kind: null,
  state: 'done',
  issue: 'issue_7',
  reason: null,
  outcome: 'done',
  closed: '2026-12-07T10:00:00.000Z',
  target: 'repo-a',
  after: [],
  what: null,
  plan: 'demo',
  path: `docs/plan/demo/${key}.yaml`,
  error: null,
  ...over,
})

const OPEN = '# kept\ntitle: A row\nafter: [shipped]\nfacts:\n  why: |-\n    Because: reasons.\n'

async function checkout(keys: string[]): Promise<string> {
  const repo = await mkdtemp(join(dir, 'repo-'))
  const files: Record<string, string> = {
    'project.yaml': 'name: repo-a\n',
    'docs/plan/demo/plan.md':
      '---\nproduct: repo-a\ntitle: demo\nname: Demo\nabout: [repo-a]\noutcome: It tidies.\n---\n',
  }
  for (const key of keys)
    files[`docs/plan/demo/${key}.yaml`] = key === 'shipped' ? 'title: Shipped\nfacts: { why: x }\n' : OPEN
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo, path)), { recursive: true })
    await writeFile(join(repo, path), text)
  }
  git(repo, 'init', '-q')
  git(repo, 'add', '-A')
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init')
  return repo
}

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], { cwd })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

async function cli(argv: string[], cwd: string) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env: { FACTORY_URL: `http://127.0.0.1:${server.port}`, FACTORY_TOKEN: 'x' },
    out: (text) => {
      out += text
    },
    err: (text) => {
      err += text
    },
    stdin: () => Promise.resolve(''),
    readFile: (path) => Bun.file(path).text(),
    cwd: () => cwd,
  })
  return { code, out, err }
}

describe('factory plan tidy', () => {
  test('moves closed rows and only those, fills the three fields, stages them, and passes the check', async () => {
    const repo = await checkout(['shipped', 'dropped', 'running', 'waiting'])
    rows = [
      view('shipped', {}),
      view('dropped', { issue: 'issue_8', outcome: 'dropped', closed: null }),
      view('running', { state: 'open', outcome: null, closed: null }),
      view('waiting', { state: 'waiting', issue: null, outcome: null, closed: null }),
    ]
    const tidied = await cli(['plan', 'tidy', '--format', 'json'], repo)
    expect(tidied.err).toBe('')
    expect(JSON.parse(tidied.out).moved.map((row: { key: string }) => row.key)).toEqual(['dropped', 'shipped'])
    const plan = join(repo, 'docs', 'plan', 'demo')
    expect(parse(await Bun.file(join(plan, 'done', 'shipped.yaml')).text())).toEqual({
      title: 'Shipped',
      issue: 7,
      outcome: 'done',
      closed: '2026-12-07T10:00:00.000Z',
      facts: { why: 'x' },
    })
    const dropped = await Bun.file(join(plan, 'done', 'dropped.yaml')).text()
    // the text is the row's: its comment, its block and the edge to a moved row are untouched
    expect(dropped).toStartWith('# kept\ntitle: A row\nafter: [ shipped ]\nissue: 8\noutcome: dropped\nfacts:')
    expect(dropped).toContain('why: |-\n    Because: reasons.')
    expect(existsSync(join(plan, 'shipped.yaml'))).toBe(false)
    expect(existsSync(join(plan, 'running.yaml'))).toBe(true)
    expect(existsSync(join(plan, 'waiting.yaml'))).toBe(true)
    // everything is staged, nothing committed
    expect(git(repo, 'diff', '--name-only')).toBe('')
    expect(git(repo, 'log', '--oneline').trim().split('\n')).toHaveLength(1)
    expect((await cli(['plan', 'check'], repo)).code).toBe(0)
    const again = await cli(['plan', 'tidy', 'repo-a'], repo)
    expect(again.out).toBe('nothing moved\n')
  })

  test("another project's name is refused, and a checkout with no plan folder moves nothing", async () => {
    const repo = await checkout([])
    expect((await cli(['plan', 'tidy', 'repo-b'], repo)).code).toBe(2)
    expect((await cli(['plan', 'tidy'], repo)).out).toBe('nothing moved\n')
  })
  test("the server's refusal of the plan read is printed with its message", async () => {
    const repo = await checkout(['shipped'])
    answer = () => Response.json({ error: 'no plan for repo-a', code: 'plan_missing' }, { status: 404 })
    const tidied = await cli(['plan', 'tidy'], repo).finally(() => {
      answer = null
    })
    expect(tidied.code).toBe(4)
    expect(tidied.err).toContain('no plan for repo-a')
    expect(existsSync(join(repo, 'docs', 'plan', 'demo', 'shipped.yaml'))).toBe(true)
  })
})
