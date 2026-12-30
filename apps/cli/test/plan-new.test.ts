import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { instantiate, parseTemplate } from '@software-factory/contract/plan-template'
import { parse } from 'yaml'
import { stampOf, TEMPLATES } from '../src/plan-new.ts'
import { run } from '../src/run.ts'

let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-new-')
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

async function repoNamed(name: string): Promise<string> {
  const repo = await mkdtemp(join(dir, 'repo-'))
  await writeFile(join(repo, 'project.yaml'), `name: ${name}\n`)
  return repo
}

const read = async (repo: string, path: string): Promise<unknown> =>
  parse(await Bun.file(join(repo, 'docs', 'plan', path)).text())

const ADD = ['plan', 'new', 'software-factory/demo']
const WORDS = ['--name', 'Demo plan', '--outcome', 'The demo runs.']
const NEW = [...ADD, ...WORDS]
const FROM_READ = ['--template', 'read', '--var', 'build=demo-build', '--var', 'figure=lead time']
const READ = [...NEW, ...FROM_READ]
/** A read row into a plan that is there, which takes no words. */
const MORE = [...ADD, ...FROM_READ]

describe('factory plan new', () => {
  test('without a template writes plan.md alone, which passes the check', async () => {
    const repo = await repoNamed('software-factory')
    const made = await cli(NEW, repo)
    expect(made.err).toBe('')
    expect(made.out).toContain('wrote: docs/plan/demo/plan.md')
    expect((await cli(['plan', 'check'], repo)).code).toBe(0)
    expect((await cli(NEW, repo)).code).toBe(2)
    expect((await cli(ADD, repo)).code).toBe(2)
    const refused = await cli([...MORE, '--about', 'argo'], repo)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('are for a new plan')
  })

  test('a new plan.md names the project by default, and each named one once', async () => {
    const repo = await repoNamed('software-factory')
    await cli(NEW, repo)
    const md = await Bun.file(join(repo, 'docs', 'plan', 'demo', 'plan.md')).text()
    expect(parse(md.split('---')[1] ?? '')).toEqual({
      product: 'software-factory',
      name: 'Demo plan',
      about: ['software-factory'],
      outcome: 'The demo runs.',
      title: 'The demo runs.',
    })
    const other = await repoNamed('software-factory')
    await cli([...NEW, '--about', 'argo', '--about', 'argo', '--about', 'basalt-ui'], other)
    expect(await Bun.file(join(other, 'docs', 'plan', 'demo', 'plan.md')).text()).toContain(
      'about:\n  - argo\n  - basalt-ui\n',
    )
  })

  test('a new plan without name or outcome, or with more than one sentence, writes nothing', async () => {
    const repo = await repoNamed('software-factory')
    for (const words of [
      ['--outcome', 'The demo runs'],
      ['--name', 'Demo plan'],
      ['--name', 'Demo plan', '--outcome', 'The demo runs. And it stays.'],
      ['--name', 'A far too long name', '--outcome', 'The demo runs'],
    ])
      expect((await cli([...ADD, ...words, ...FROM_READ], repo)).code).toBe(2)
    expect(await Bun.file(join(repo, 'docs', 'plan', 'demo', 'demo-read.yaml')).exists()).toBe(false)
    expect(await Bun.file(join(repo, 'docs', 'plan', 'demo', 'plan.md')).exists()).toBe(false)
  })

  test('plan check asks a plan with open rows for name, about and outcome', async () => {
    const repo = await repoNamed('software-factory')
    const plan = join(repo, 'docs', 'plan', 'demo')
    await mkdir(join(plan, 'done'), { recursive: true })
    await writeFile(join(plan, 'done', 'demo-old.yaml'), 'issue: 4\n')
    const check = async (front: string) => {
      await writeFile(join(plan, 'plan.md'), `---\nproduct: software-factory\ntitle: T\n${front}---\n`)
      return cli(['plan', 'check'], repo)
    }
    const done = await check('')
    expect(done.code).toBe(0)
    expect(done.out).not.toContain('has no name, about or outcome')
    expect((await check('name: Demo\n')).code).toBe(0)
    await writeFile(join(plan, 'demo-next.yaml'), 'title: Next\nfacts: {}\n')
    const none = await check('')
    expect(none.code).toBe(2)
    expect(none.out).toContain('plan.md has no name, about or outcome')
    const partial = await check('name: Demo\n')
    expect(partial.code).toBe(2)
    expect(partial.out).toContain('plan.md names name but not about and outcome')
    const two = await check('name: Demo\nabout: [software-factory]\noutcome: It runs. It stays.\n')
    expect(two.code).toBe(2)
    expect(two.out).toContain('outcome is one sentence')
    const whole = await check('name: Demo\nabout: [software-factory]\noutcome: It runs.\n')
    expect(whole.code).toBe(0)
    expect(whole.out).not.toContain('has no name, about or outcome')
    expect(whole.out).toContain('warning: no step measures the outcome')
  })

  test('plan check asks a later plan for name, about and outcome without any row, and checks its after', async () => {
    const repo = await repoNamed('software-factory')
    const check = async (plan: string, front: string) => {
      const folder = join(repo, 'docs', 'plan', plan)
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'plan.md'), `---\nproduct: software-factory\ntitle: T\n${front}---\n`)
      return cli(['plan', 'check'], repo)
    }
    const words = 'name: Demo\nabout: [software-factory]\noutcome: It runs.\n'
    for (const front of ['later: {}\n', 'later: {}\nname: Demo\n']) expect((await check('demo', front)).code).toBe(2)
    expect((await check('demo', 'later: {}\n')).out).toContain('a later plan names name, about and outcome')
    expect((await check('demo', `${words}later: {}\n`)).code).toBe(0)

    const self = await check('demo', `${words}later: {after: [software-factory/demo]}\n`)
    expect(self.code).toBe(2)
    expect(self.out).toContain('names the plan itself')

    const absent = await check('demo', `${words}later: {after: [software-factory/gone, dotfiles/gone]}\n`)
    expect(absent.code).toBe(0)
    expect(absent.out).toContain('software-factory/gone, which has no plan.md here')
    expect(absent.out).not.toContain('dotfiles/gone')

    await check('demo', `${words}later: {after: [software-factory/next]}\n`)
    const cycle = await check('next', `${words}later: {after: [software-factory/demo]}\n`)
    expect(cycle.code).toBe(2)
    expect(cycle.out).toContain('later.after forms a cycle')
  })

  test('the read template writes a stamped row that passes the check', async () => {
    const repo = await repoNamed('software-factory')
    const made = await cli(READ, repo)
    expect(made.err).toBe('')
    expect(made.code).toBe(0)
    expect(await read(repo, 'demo/demo-read.yaml')).toMatchObject({
      needs: [{ row: 'demo-build', days: 7 }],
      template: stampOf('read', TEMPLATES.read ?? ''),
      measures: 'lead time',
      facts: { what: 'Figure: lead time' },
    })
    expect(stampOf('read', TEMPLATES.read ?? '')).toMatch(/^read@[0-9a-f]{7}$/)
    const check = await cli(['plan', 'check'], repo)
    expect(check.err).toBe('')
    expect(check.code).toBe(0)
  })

  test('a key used in the folder, in done/ or in docs/plan.yaml gets the next free suffix', async () => {
    const repo = await repoNamed('software-factory')
    await mkdir(join(repo, 'docs', 'plan', 'old', 'done'), { recursive: true })
    await writeFile(join(repo, 'docs', 'plan', 'old', 'done', 'demo-read.yaml'), 'issue: 4\n')
    await writeFile(join(repo, 'docs', 'plan.yaml'), 'version: 1\nrows:\n  - {key: demo-read-2, issue: 5}\n')
    const made = await cli(READ, repo)
    expect(made.out).toContain('key demo-read is taken: written as demo-read-3')
    const again = await cli(MORE, repo)
    expect(again.out).toContain('written as demo-read-4')
    expect((await cli(['plan', 'check'], repo)).code).toBe(0)
  })

  test('a build that waits for a read row warns', async () => {
    const repo = await repoNamed('software-factory')
    await cli(READ, repo)
    await writeFile(
      join(repo, 'docs', 'plan', 'demo', 'demo-next.yaml'),
      'title: Next\nafter: [demo-read]\nfacts: {}\n',
    )
    const check = await cli(['plan', 'check'], repo)
    expect(check.code).toBe(0)
    expect(check.out).toContain('row demo-next waits for read row demo-read')
  })

  test('a row that would close a cycle is not written', async () => {
    const repo = await repoNamed('software-factory')
    await mkdir(join(repo, 'docs', 'plan', 'demo'), { recursive: true })
    await writeFile(join(repo, 'docs', 'plan', 'demo', 'demo-build.yaml'), 'title: B\nafter: [demo-read]\nfacts: {}\n')
    const made = await cli(READ, repo)
    expect(made.code).toBe(2)
    expect(await Bun.file(join(repo, 'docs', 'plan', 'demo', 'demo-read.yaml')).exists()).toBe(false)
  })

  test('a missing or unknown var, an unknown template and another project write nothing', async () => {
    const repo = await repoNamed('software-factory')
    for (const argv of [
      [...NEW, '--template', 'read', '--var', 'build=demo-build'],
      [...READ, '--var', 'nope=1'],
      [...NEW, '--template', 'toString'],
      ['plan', 'new', 'other/demo', ...WORDS],
    ])
      expect((await cli(argv, repo)).code).toBe(2)
    expect(await Bun.file(join(repo, 'docs', 'plan', 'demo', 'plan.md')).exists()).toBe(false)
  })
})

describe('instantiate', () => {
  const TEMPLATE = `
vars:
  - {name: repo, required: true, description: the repos}
steps:
  - key: 'bump-{{repo}}'
    each: repo
    title: 'Bump {{repo}}'
    repo: '{{repo}}'
    facts: {why: x}
  - key: 'verify-{{repo}}'
    each: repo
    title: 'Verify {{repo}}'
    needs: ['bump-{{repo}}']
    facts: {why: x}
  - key: sum
    title: 'Sum of {{repo}}'
    after: ['verify-{{repo}}']
    facts: {why: x}
`

  test('a list variable repeats its step, and edges name the rows the steps made', () => {
    const parsed = parseTemplate(TEMPLATE)
    if (!parsed.ok) throw new Error(parsed.message)
    const made = instantiate({
      template: parsed.template,
      plan: 'p',
      stamp: 'x@0000000',
      vars: [
        ['repo', 'argo'],
        ['repo', 'basalt-ui'],
      ],
      taken: new Set(['p-bump-argo']),
    })
    if (!made.ok) throw new Error(made.message)
    expect(made.rows.map((row) => [row.key, row.file.repo, row.file.needs ?? row.file.after])).toEqual([
      ['p-bump-argo-2', 'argo', undefined],
      ['p-bump-basalt-ui', 'basalt-ui', undefined],
      ['p-verify-argo', undefined, ['p-bump-argo-2']],
      ['p-verify-basalt-ui', undefined, ['p-bump-basalt-ui']],
      ['p-sum', undefined, ['p-verify-argo', 'p-verify-basalt-ui']],
    ])
  })

  test('an edge to a step that made no rows is left out', () => {
    const parsed = parseTemplate(`
vars: [{name: repo, description: none}]
steps:
  - {key: 'bump-{{repo}}', each: repo, title: B, facts: {}}
  - {key: sum, title: S, needs: ['bump-{{repo}}'], facts: {}}
`)
    if (!parsed.ok) throw new Error(parsed.message)
    const made = instantiate({ template: parsed.template, plan: 'p', stamp: 'x@0000000', vars: [], taken: new Set() })
    if (!made.ok) throw new Error(made.message)
    expect(made.rows.map((row) => [row.key, row.file.needs])).toEqual([['p-sum', undefined]])
  })

  test('every bundled template reads', () => {
    for (const text of Object.values(TEMPLATES)) expect(parseTemplate(text)).toMatchObject({ ok: true })
  })
})
