import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setLater } from '../src/plan-later.ts'
import { laterBlockOf } from '../src/plan-new.ts'
import { run } from '../src/run.ts'

let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-later-')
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

async function repo(): Promise<string> {
  const made = await mkdtemp(join(dir, 'repo-'))
  await writeFile(join(made, 'project.yaml'), 'name: software-factory\n')
  return made
}

const NEW = ['plan', 'new', 'software-factory/demo', '--name', 'Demo plan', '--outcome', 'The demo runs.']
const PROMOTE = ['plan', 'promote', 'software-factory/demo']
const mdOf = (at: string) => join(at, 'docs', 'plan', 'demo', 'plan.md')
const textOf = (at: string) => Bun.file(mdOf(at)).text()

describe('factory plan new --later', () => {
  test('writes the block from the flags', async () => {
    const at = await repo()
    const flags = ['--later', '--window', '2027-03..2027-05', '--when', 'after v1', '--after', 'dotfiles/base']
    expect((await cli([...NEW, ...flags], at)).err).toBe('')
    expect(await textOf(at)).toContain(
      'later:\n  window:\n    from: 2027-03\n    to: 2027-05\n  when: after v1\n  after:\n    - dotfiles/base\n',
    )
    expect((await cli(['plan', 'check'], at)).code).toBe(0)
  })

  test('a bad window, a flag without --later and a plan.md that is there are refused', async () => {
    const at = await repo()
    for (const flags of [
      ['--later', '--window', '2027-13'],
      ['--later', '--window', '2027-05..2027-03'],
      ['--later', '--window', '2027-01..2027-02..2027-03'],
      ['--when', 'after v1'],
    ])
      expect((await cli([...NEW, ...flags], at)).code).toBe(2)
    expect(await Bun.file(mdOf(at)).exists()).toBe(false)
    await cli(NEW, at)
    const vars = ['--template', 'read', '--var', 'build=demo-build', '--var', 'figure=lead time']
    const refused = await cli(['plan', 'new', 'software-factory/demo', '--later', ...vars], at)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('are for a new plan')
  })
})

describe('factory plan promote', () => {
  test('drops the block and keeps every other line', async () => {
    const at = await repo()
    await cli(NEW, at)
    const plain = await textOf(at)
    await rm(mdOf(at))
    await cli([...NEW, '--later', '--window', '2027-03'], at)
    const made = await cli(PROMOTE, at)
    expect(made.err).toBe('')
    expect(made.out).toContain('wrote: docs/plan/demo/plan.md')
    expect(made.out).toContain('commit: git commit')
    expect(made.out).toContain('sync: factory project sync --fetch true')
    expect(await textOf(at)).toBe(plain)
  })

  test('a plan with no block, and no such plan, are refused with plan show', async () => {
    const at = await repo()
    await cli(NEW, at)
    for (const plan of ['demo', 'none']) {
      const refused = await cli(['plan', 'promote', `software-factory/${plan}`], at)
      expect(refused.code).toBe(2)
      expect(refused.err).toContain(`factory plan show software-factory/${plan}`)
    }
  })

  test('a check that fails writes nothing', async () => {
    const at = await repo()
    await cli([...NEW, '--later'], at)
    await mkdir(join(at, 'docs', 'plan', 'demo'), { recursive: true })
    await writeFile(join(at, 'docs', 'plan', 'demo', 'demo-bad.yaml'), 'title: B\nnonsense: 1\nfacts: {}\n')
    const before = await textOf(at)
    const refused = await cli(PROMOTE, at)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('nothing was written')
    expect(await textOf(at)).toBe(before)
  })
})

describe('factory plan shelve', () => {
  const SHELVE = ['plan', 'shelve', 'software-factory/demo']

  test('writes the block, replaces it on a re-shelve and prints the commit', async () => {
    const at = await repo()
    await cli(NEW, at)
    const plain = await textOf(at)
    const made = await cli([...SHELVE, '--window', '2027-03', '--after', 'dotfiles/base'], at)
    expect(made.err).toBe('')
    expect(made.out).toContain("commit: git commit -m 'docs(plan): shelve software-factory/demo'")
    expect(made.out).toContain('sync: factory project sync --fetch true')
    expect(await textOf(at)).toContain('later:\n  window:\n    from: 2027-03\n  after:\n    - dotfiles/base\n')
    expect((await cli([...SHELVE, '--when', 'after v1'], at)).code).toBe(0)
    expect(await textOf(at)).toContain('later:\n  when: after v1\n')
    expect(await textOf(at)).not.toContain('window:')
    expect((await cli(SHELVE, at)).code).toBe(0)
    expect(await textOf(at)).toContain('later: {}\n')
    const again = await cli(SHELVE, at)
    expect(again.code).toBe(2)
    expect(again.err).toContain('would not change')
    await cli(PROMOTE, at)
    expect(await textOf(at)).toBe(plain)
  })

  test('a missing plan, a bad window and a failing check write nothing', async () => {
    const at = await repo()
    await cli(NEW, at)
    const before = await textOf(at)
    const missing = await cli(['plan', 'shelve', 'software-factory/none'], at)
    expect(missing.code).toBe(2)
    expect(missing.err).toContain('no plan software-factory/none here')
    expect((await cli([...SHELVE, '--window', '2027-13'], at)).err).toContain('factory plan shelve')
    await writeFile(join(at, 'docs', 'plan', 'demo', 'demo-bad.yaml'), 'title: B\nnonsense: 1\nfacts: {}\n')
    const refused = await cli(SHELVE, at)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('nothing was written')
    expect(await textOf(at)).toBe(before)
  })
})

describe('laterBlockOf', () => {
  test('builds only what is given, one month being a window with no end', () => {
    expect(laterBlockOf({})).toEqual({})
    expect(laterBlockOf({ window: '2027-03' })).toEqual({ window: { from: '2027-03' } })
  })
})

describe('setLater', () => {
  const front = (later: string) => `---\nproduct: p # why\n${later}# decided: later\ntitle: t\n---\nbody\n`

  test('removes, replaces and adds the block, keeping the comments', () => {
    const block = 'later:\n  when: a\n  # inside\n  after: [p/x]\n'
    expect(setLater(front(block), null)).toBe(front(''))
    expect(setLater(front('later: {} # soon\n'), null)).toBe(front(''))
    expect(setLater(front(block), { when: 'b' })).toBe(front('later:\n  when: b\n'))
    expect(setLater(front(''), {})).toBe('---\nproduct: p # why\n# decided: later\ntitle: t\nlater: {}\n---\nbody\n')
  })
})
