import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { RoadmapFront } from '@software-factory/contract/roadmap-file'
import { run } from '../src/run.ts'

let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-roadmap-')
  await mkdir(join(dir, 'roots', 'argo', '.git'), { recursive: true })
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const initiative = (refs: readonly string[], outcome = 'It runs'): string =>
  ['---', 'name: Own roadmap', `outcome: ${outcome}`, 'plans:', ...refs.map((r) => `  - ${r}`), '---', ''].join('\n')

const HELD = ['software-factory/demo', 'argo/web']

/** A repo with one plan folder, `demo`, and the given initiative files; `plan check` of `path` in it. */
async function check(files: Record<string, string>, path = 'docs/plan') {
  const repo = await mkdtemp(join(dir, 'repo-'))
  const all = {
    'project.yaml': 'name: software-factory\n',
    'docs/plan/demo/plan.md': '---\nproduct: software-factory\ntitle: Demo\n---\n',
    ...Object.fromEntries(Object.entries(files).map(([name, text]) => [`docs/roadmap/${name}`, text])),
  }
  for (const [name, text] of Object.entries(all)) {
    await mkdir(dirname(join(repo, name)), { recursive: true })
    await writeFile(join(repo, name), text)
  }
  let out = ''
  const code = await run(['plan', 'check', path], {
    env: { FACTORY_REPO_ROOTS: join(dir, 'roots') },
    out: (text) => {
      out += text
    },
    err: () => {},
    stdin: () => Promise.resolve(''),
    readFile: (file) => Bun.file(file).text(),
    cwd: () => repo,
  })
  return { code, out }
}

describe('factory plan check: initiatives', () => {
  test('a whole initiative says nothing', async () => {
    const { code, out } = await check({ 'own.md': initiative(HELD) })
    expect(code).toBe(0)
    expect(out).not.toContain('docs/roadmap')
  })

  test.each([
    ['a file that does not parse', 'own.md', initiative(['software-factory/demo']), 'plans'],
    ['a file name that is no slug', 'Own_1.md', initiative(HELD), 'is not a slug'],
    ['two sentences of outcome', 'own.md', initiative(HELD, 'It runs. It holds.'), 'outcome is one sentence'],
  ])('%s is an error, also for one plan', async (_, name, text, said) => {
    for (const path of ['docs/plan', 'docs/plan/demo']) {
      const { code, out } = await check({ [name]: text }, path)
      expect(code).toBe(2)
      expect(out).toContain(`docs/roadmap/${name}:1:1: `)
      expect(out).toContain(said)
    }
  })

  test.each([
    ['this project has no such plan folder', ['software-factory/gone', 'argo/web'], 'has no plan folder'],
    ['the host holds no such repo', ['software-factory/demo', 'ghost/web'], 'no repo ghost on this host'],
  ])('warns where %s, for the whole folder only', async (_, refs, said) => {
    const whole = await check({ 'own.md': initiative(refs) })
    expect(whole.code).toBe(0)
    expect(whole.out).toContain(`docs/roadmap/own.md:1:1: warning: plans.`)
    expect(whole.out).toContain(said)
    expect((await check({ 'own.md': initiative(refs) }, 'docs/plan/demo')).out).not.toContain(said)
  })

  test('warns where two initiatives name one plan', async () => {
    const { code, out } = await check({ 'a.md': initiative(HELD), 'b.md': initiative(HELD) })
    expect(code).toBe(0)
    expect(out).toContain('docs/roadmap/b.md:1:1: warning: plans.0: software-factory/demo is also in a.md')
  })
})

describe('an initiative file', () => {
  const plans = (count: number) => ({
    name: 'The cleanup',
    outcome: 'Every repo is read once',
    plans: Array.from({ length: count }, (_, index) => `app/sweep-${index}`),
  })

  test('holds up to 200 plans', () => {
    expect(RoadmapFront.safeParse(plans(200)).success).toBe(true)
    expect(RoadmapFront.safeParse(plans(201)).success).toBe(false)
  })
})
