import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parsePlan } from '@software-factory/contract/plan'
import { parse } from 'yaml'
import { run } from '../src/run.ts'

const ROOT = join(import.meta.dir, '..', '..', '..')
let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-split-')
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function cli(argv: string[], cwd: string) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env: {},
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

/** A repo of its own holding the plan file. */
async function repoWith(name: string, plan: string): Promise<string> {
  const repo = join(dir, name)
  await mkdir(join(repo, 'docs'), { recursive: true })
  await writeFile(join(repo, 'project.yaml'), `name: ${name}\n`)
  await writeFile(join(repo, 'docs', 'plan.yaml'), plan)
  return repo
}

/** Every file under `docs/` with its text. */
async function treeOf(repo: string): Promise<Record<string, string>> {
  const docs = join(repo, 'docs')
  const names = (await readdir(docs, { recursive: true })).filter((name) => /\.(yaml|md)$/.test(name)).sort()
  return Object.fromEntries(await Promise.all(names.map(async (n) => [n, await Bun.file(join(docs, n)).text()])))
}

const read = async (repo: string, path: string): Promise<unknown> =>
  parse(await Bun.file(join(repo, 'docs', 'plan', path)).text())

const PLAN = `# Header line
# second line
version: 1
rows:
  - key: ab-old
    issue: 41
  - key: ab-next
    title: Next
    after: [ab-old]
    facts: {why: x}
  - key: cd-shipped
    title: Shipped
    after: [ab-old, 'split-edges:ab-next']
    after_needs: shipped
    facts: {why: x}
  - key: cd-days
    title: Days
    after: ['split-edges:ab-old']
    after_days: 7
    checkpoint: spec
    not_before: 2027-01-05
    facts:
      why: |-
        two
        lines
`

describe('factory plan split', () => {
  test("this repo's plan splits by prefix with 0 mismatches, and the folder passes plan check", async () => {
    const source = await Bun.file(join(ROOT, 'docs', 'plan.yaml')).text()
    const parsed = parsePlan(parse(source), null)
    if (!parsed.ok) throw new Error(parsed.message)
    const rows = parsed.plan.rows.length
    const repo = await repoWith('software-factory', source)
    const result = await cli(['plan', 'split', '--by-prefix', '--verify'], repo)
    expect(result.err).toBe('')
    expect(result.code).toBe(0)
    expect(result.out).toContain(`verify: ${rows} rows, 0 mismatches`)
    expect(await Bun.file(join(repo, 'docs', 'plan.yaml')).text()).toBe('version: 1\nrows: []\n')
    const check = await cli(['plan', 'check'], repo)
    expect(check.err).toBe('')
    expect(check.code).toBe(0)
    const written = await treeOf(repo)
    expect(Object.keys(written).filter((n) => n.startsWith('plan/') && n.endsWith('.yaml'))).toHaveLength(rows)
  })

  test('splitting twice changes nothing', async () => {
    const repo = await repoWith('split-twice', PLAN)
    expect((await cli(['plan', 'split'], repo)).code).toBe(0)
    const first = await treeOf(repo)
    const again = await cli(['plan', 'split', '--verify'], repo)
    expect(again.code).toBe(0)
    expect(await treeOf(repo)).toEqual(first)
  })

  test('a stub becomes a done file and an edge to it names its Issue', async () => {
    const repo = await repoWith('split-edges', PLAN)
    expect((await cli(['plan', 'split', '--by-prefix', '--verify'], repo)).code).toBe(0)
    expect(await read(repo, 'ab/done/ab-old.yaml')).toEqual({ issue: 41 })
    expect(await read(repo, 'ab/ab-next.yaml')).toMatchObject({ after: ['#41'] })
    expect(await read(repo, 'cd/cd-shipped.yaml')).toMatchObject({ needs: ['#41', 'ab-next'] })
    expect(await read(repo, 'cd/cd-days.yaml')).toMatchObject({
      needs: [{ row: '#41', days: 7, closed: true }],
      gates: [{ date: '2027-01-05' }],
    })
    expect(await Bun.file(join(repo, 'docs', 'plan', 'cd', 'plan.md')).text()).toBe(
      '---\nproduct: split-edges\ntitle: cd\n---\n\nHeader line\nsecond line\n',
    )
  })

  test('--plan puts every row in one plan', async () => {
    const repo = await repoWith('split-one', PLAN)
    const result = await cli(['plan', 'split', '--plan', 'all', '--format', 'json'], repo)
    expect(JSON.parse(result.out)).toMatchObject({ plans: ['all'], open: 3, done: 1 })
  })

  test('a folder that fails the check keeps the plan file and nothing new', async () => {
    const repo = await repoWith('split-broken', PLAN)
    await mkdir(join(repo, 'docs', 'plan', 'x'), { recursive: true })
    await writeFile(join(repo, 'docs', 'plan', 'x', 'other.yaml'), 'nonsense: true\n')
    const before = await treeOf(repo)
    const result = await cli(['plan', 'split'], repo)
    expect(result.code).toBe(2)
    expect(await treeOf(repo)).toEqual(before)
  })

  test('a folder elsewhere is a trial run: the plan file keeps its rows', async () => {
    const repo = await repoWith('split-trial', PLAN)
    expect((await cli(['plan', 'split', '--out', 'trial', '--verify'], repo)).code).toBe(0)
    expect(await Bun.file(join(repo, 'docs', 'plan.yaml')).text()).toBe(PLAN)
    expect(await Bun.file(join(repo, 'trial', 'ab', 'done', 'ab-old.yaml')).exists()).toBe(true)
  })

  test('a key the folder already holds with another text stops the split with nothing written', async () => {
    const repo = await repoWith('split-clash', PLAN)
    await mkdir(join(repo, 'docs', 'plan', 'x'), { recursive: true })
    await writeFile(join(repo, 'docs', 'plan', 'x', 'ab-next.yaml'), 'title: other\nfacts: {}\n')
    const before = await treeOf(repo)
    const result = await cli(['plan', 'split'], repo)
    expect(result.code).toBe(2)
    expect(await treeOf(repo)).toEqual(before)
  })
})
