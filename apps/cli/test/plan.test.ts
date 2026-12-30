import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { PLAN_LIMITS } from '@software-factory/contract'
import { artifactListPlain, issueListPlain, projectPlanPlain, projectShowPlain } from '../src/plain-forms.ts'
import { parse } from 'yaml'
import { run } from '../src/run.ts'

const ROOT = join(import.meta.dir, '..', '..', '..')
let dir: string
let stdinText = ''

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-plan-')
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function cli(argv: string[], env: Record<string, string> = {}, cwd?: string) {
  let out = ''
  let err = ''
  const code = await run(argv, {
    env,
    out: (text) => {
      out += text
    },
    err: (text) => {
      err += text
    },
    stdin: () => Promise.resolve(stdinText),
    readFile: (path) => Bun.file(path).text(),
    cwd: () => cwd,
  })
  return { code, out, err }
}

const facts = [
  '    facts:',
  '      why: because',
  '      what: src/a.ts',
  "      acceptance: '`make check` passes'",
  '      not: nothing',
]
const row = (key: string, extra: string[] = []) => [`  - key: ${key}`, `    title: ${key}`, ...facts, ...extra]
const file = (...rows: string[][]) => ['version: 1', 'rows:', ...rows.flat(), ''].join('\n')

async function checkText(text: string, name = 'plan.yaml') {
  const path = join(dir, name)
  await writeFile(path, text)
  return { ...(await cli(['plan', 'check', path])), path }
}

/** the line numbers a plain run reports for a file */
const linesOf = (out: string, path: string) =>
  out
    .split('\n')
    .filter((l) => l.startsWith(`${path}:`))
    .map((l) => Number(l.slice(path.length + 1).split(':')[0]))

/** A checkout whose one plan file holds a home path: the public scan's warning is the only thing wrong with it. */
async function publicRepo(name: string): Promise<{ repo: string; home: string }> {
  const repo = join(dir, name)
  await mkdir(join(repo, '.git'), { recursive: true })
  await mkdir(join(repo, 'scripts'), { recursive: true })
  await mkdir(join(repo, 'docs', 'plan', 'demo'), { recursive: true })
  // a copy: a symlinked script would take this repository for its root
  await writeFile(
    join(repo, 'scripts', 'public-scan.ts'),
    await Bun.file(join(ROOT, 'scripts', 'public-scan.ts')).text(),
  )
  await writeFile(join(repo, 'docs', 'plan.yaml'), 'version: 1\nrows: []\n')
  // joined here so this file holds no home path of its own
  const home = ['', 'home', 'jdoe'].join('/')
  await writeFile(join(repo, 'docs', 'plan', 'demo', 'a.yaml'), `title: A at ${home}\n`)
  return { repo, home }
}

describe('factory plan check', () => {
  test('a checkout with scripts/public-scan.ts prints its lines for every plan file, and exits as before', async () => {
    const { repo, home } = await publicRepo('public-repo')

    const result = await cli(['plan', 'check', 'docs/plan.yaml'], {}, repo)

    expect(result.err).toContain(`public scan: docs/plan/demo/a.yaml:1: home-path "${home}"`)
    expect(result.out).toContain('ok: docs/plan.yaml, 0 rows')
    expect(result.code).toBe(0)
  })

  test('plan check --format json: the public scan warning is a notice of the answer, and stderr is empty', async () => {
    const { repo, home } = await publicRepo('public-json')

    const result = await cli(['plan', 'check', 'docs/plan.yaml', '--format', 'json'], {}, repo)

    expect(result.err).toBe('')
    expect(result.code).toBe(0)
    expect(JSON.parse(result.out)).toMatchObject({
      ok: true,
      notices: [{ message: expect.stringContaining(`public scan: docs/plan/demo/a.yaml:1: home-path "${home}"`) }],
    })
  })

  test('a plan whose done rows are all pruned is valid: rows: [] checks ok, 0 rows', async () => {
    const result = await checkText('version: 1\nrows: []\n')
    expect(result.code).toBe(0)
    expect(result.err).toBe('')
    expect(result.out).toContain(`ok: ${result.path}, 0 rows`)
  })

  test('the example in docs/plan.md and the factory plan pass, exit 0 and nothing on stderr', async () => {
    const doc = await Bun.file(join(ROOT, 'docs', 'plan.md')).text()
    const example = /```yaml\n([\s\S]*?)```/.exec(doc)?.[1] ?? ''
    const result = await checkText(example, 'example.yaml')
    expect(result.code).toBe(0)
    expect(result.err).toBe('')
    expect(result.out).toContain(`ok: ${result.path}, 4 rows`)
    // the live folder is held to its exit code only: a plan is pushed without this test, and a warning refuses no one
    const own = await cli(['plan', 'check', join(ROOT, 'docs', 'plan')])
    expect(own.code).toBe(0)
  })

  test('a one-line fact with a colon is a syntax error at its line, with the quoting hint', async () => {
    const text = [
      'version: 1',
      'rows:',
      '  - key: a',
      '    title: A',
      '    facts:',
      '      why: Fix the thing: now',
      '',
    ].join('\n')
    const result = await checkText(text)
    expect(result.code).toBe(2)
    expect(linesOf(result.out, result.path)).toContain(6)
    expect(result.out).toContain('block scalar')
    expect(JSON.parse(result.err).error.message).toBe(`${result.path}: 1 problem(s)`)
  })

  test('an unknown key on a row is named at its line', async () => {
    const text = file(row('a'), row('b', ['    bogus: 1']), row('c'))
    const result = await checkText(text)
    expect(result.code).toBe(2)
    const line = text.split('\n').indexOf('    bogus: 1') + 1
    expect(linesOf(result.out, result.path)).toEqual([line])
    expect(result.out).toContain('unknown key bogus')
  })

  test('a fragment resolves its after keys against --home; an unknown one is still named', async () => {
    const home = join(dir, 'home-plan.yaml')
    await writeFile(home, file(row('a'), row('b')))
    const fragment = join(dir, 'fragment.yaml')
    const text = file(row('c', ['    after: [a, ghost]']))
    await writeFile(fragment, text)
    const bare = await cli(['plan', 'check', fragment])
    expect(bare.code).toBe(2)
    const withHome = await cli(['plan', 'check', fragment, '--home', home])
    expect(withHome.code).toBe(2)
    expect(linesOf(withHome.out, fragment)).toEqual([text.split('\n').indexOf('    after: [a, ghost]') + 1])
    expect(withHome.out).toContain('unknown key ghost')
    expect(withHome.out).not.toContain('unknown key a')
  })

  test('a fragment with only home keys checks ok and graphs with its home edges external', async () => {
    const home = join(dir, 'home-graph.yaml')
    await writeFile(home, file(row('a'), row('b')))
    const fragment = join(dir, 'fragment-graph.yaml')
    await writeFile(fragment, file(row('c', ['    after: [a, b]'])))
    const checked = await cli(['plan', 'check', fragment, '--home', home, '--format', 'json'])
    expect(checked.code).toBe(0)
    const graph = await cli(['plan', 'graph', fragment, '--home', home, '--format', 'json'])
    expect(graph.code).toBe(0)
    const edges = JSON.parse(graph.out).edges.map((edge: { from: string; external: boolean }) => [
      edge.from,
      edge.external,
    ])
    expect(edges).toEqual([
      ['a', true],
      ['b', true],
    ])
  })

  test('--home names a plan file that exists, and a folder is refused with --home', async () => {
    const fragment = join(dir, 'fragment-missing.yaml')
    await writeFile(fragment, file(row('c')))
    const missing = await cli(['plan', 'check', fragment, '--home', join(dir, 'no-such-plan.yaml')])
    expect(missing.code).toBe(2)
    expect(missing.err).toContain('cannot read --home')
    const folder = join(dir, 'folder-guard', 'docs', 'plan')
    await mkdir(folder, { recursive: true })
    const refused = await cli(['plan', 'check', folder, '--home', join(dir, 'no-such-plan.yaml')])
    expect(refused.code).toBe(2)
    expect(`${refused.out}${refused.err}`).toContain('takes a plan file, not a folder')
  })

  test('an unknown after key is reported at the entry', async () => {
    const text = file(row('a'), row('b', ['    after:', '      - a', '      - ghost']))
    const result = await checkText(text)
    expect(result.code).toBe(2)
    expect(linesOf(result.out, result.path)).toEqual([text.split('\n').indexOf('      - ghost') + 1])
  })

  test('a cycle is reported at the after of its first row', async () => {
    const text = file(row('a', ['    after: [b]']), row('b', ['    after: [a]']))
    const result = await checkText(text)
    expect(result.code).toBe(2)
    expect(linesOf(result.out, result.path)).toEqual([text.split('\n').indexOf('    after: [b]') + 1])
    expect(result.out).toContain('after forms a cycle: a -> b -> a')
  })

  test('a row that waits for itself through its own project prefix is refused at its after', async () => {
    const root = join(dir, 'prefixed-self')
    await mkdir(join(root, 'docs'), { recursive: true })
    await writeFile(join(root, 'project.yaml'), 'name: p\n')
    const path = join(root, 'docs', 'plan.yaml')
    const text = file(row('a', ['    after: [p:a]']))
    await writeFile(path, text)
    const result = await cli(['plan', 'check', path])
    expect(result.code).toBe(2)
    expect(linesOf(result.out, path)).toEqual([text.split('\n').indexOf('    after: [p:a]') + 1])
    expect(result.out).toContain('row a waits for itself')
  })

  test('without a project file the own prefix is the checkout directory name', async () => {
    const root = join(dir, 'unnamed')
    await mkdir(join(root, '.git'), { recursive: true })
    await mkdir(join(root, 'docs'), { recursive: true })
    const path = join(root, 'docs', 'plan.yaml')
    await writeFile(path, file(row('a', ['    after: [unnamed:a]'])))
    const result = await cli(['plan', 'check', path])
    expect(result.code).toBe(2)
    expect(result.out).toContain('row a waits for itself')
  })

  test('a two-row cycle through a project prefix is refused', async () => {
    const root = join(dir, 'prefixed-cycle')
    await mkdir(join(root, 'docs'), { recursive: true })
    await writeFile(join(root, 'project.yaml'), 'name: p\n')
    const path = join(root, 'docs', 'plan.yaml')
    await writeFile(path, file(row('a', ['    after: [p:b]']), row('b', ['    after: [a]'])))
    const result = await cli(['plan', 'check', path])
    expect(result.code).toBe(2)
    expect(result.out).toContain('after forms a cycle: a -> b -> a')
  })

  test('a missing title is reported at the row', async () => {
    const text = ['version: 1', 'rows:', '  - key: a', ...facts, ''].join('\n')
    const result = await checkText(text)
    expect(result.code).toBe(2)
    expect(linesOf(result.out, result.path)).toEqual([3])
  })

  test('a file over the byte limit is an error and is not parsed', async () => {
    const result = await checkText(`# ${'x'.repeat(PLAN_LIMITS.maxBytes)}\n${file(row('a'))}`)
    expect(result.code).toBe(2)
    expect(result.out).toContain('larger than')
  })

  test('more than 20 after keys is an error at the row', async () => {
    const after = Array.from({ length: 21 }, (_, i) => `other:r${i}`).join(', ')
    const text = file(row('a'), row('b', [`    after: [${after}]`]))
    const result = await checkText(text)
    expect(result.code).toBe(2)
    expect(linesOf(result.out, result.path)).toEqual([text.split('\n').indexOf('  - key: b') + 1])
    expect(result.out).toContain('21 after keys')
  })

  test('--format json prints the verdict and the problems with line, column and path', async () => {
    const text = file(row('a', ['    after: [ghost]']))
    const path = join(dir, 'json.yaml')
    await writeFile(path, text)
    const result = await cli(['plan', 'check', path, '--format', 'json'])
    expect(result.code).toBe(2)
    const body = JSON.parse(result.out)
    expect(body).toMatchObject({ ok: false, file: path, rows: 0, warnings: [], seats: [] })
    expect(body).not.toHaveProperty('summary')
    expect(body.errors[0]).toMatchObject({ line: 10, path: ['rows', 0, 'after', 0] })
    expect(typeof body.errors[0].column).toBe('number')
  })

  test('stdin is read for -', async () => {
    stdinText = file(row('a'))
    const result = await cli(['plan', 'check', '-'])
    expect(result.code).toBe(0)
    expect(result.out).toContain('ok: <stdin>, 1 rows\n')
    expect(result.out).toContain('width at landing: 1 free (<plan> 1)')
  })

  test('an undeclared lane warns when project.yaml is beside docs/, and not when it is unknown', async () => {
    await mkdir(join(dir, 'repo', 'docs'), { recursive: true })
    await writeFile(join(dir, 'repo', 'project.yaml'), 'lanes:\n  apple: 1\n')
    const path = join(dir, 'repo', 'docs', 'plan.yaml')
    await writeFile(path, file(row('a', ['    lane: web'])))
    const known = await cli(['plan', 'check', path])
    expect(known.code).toBe(0)
    expect(known.out).toContain(`${path}: warning: row a: lane web is not declared`)
    stdinText = file(row('a', ['    lane: web']))
    expect((await cli(['plan', 'check', '-'])).out).not.toContain('warning')
  })

  test('a plan row with opus and no why files on the lead row, and plan check warns naming the row', async () => {
    const opus = ['    seat:', '      tier: opus', '      effort: high']
    const said = await checkText(
      file(
        row('a', opus),
        row('b', [...opus, '      why: a schema the next rows build on']),
        row('c', ['    seat:', '      role: lead', '      moveUp: true']),
      ),
      'seat.yaml',
    )
    expect(said.code).toBe(0)
    expect(said.out).toContain(
      `${said.path}: warning: row a: a seat above the lead row has no seat.why, so the row files on the lead row with move-up`,
    )
    expect(said.out).toContain('{role: lead, moveUp: true}')
    expect(said.out.match(/warning/g)).toHaveLength(2)
    expect(said.out).toContain('ok: ')
  })

  test('the Elysia rehearsal reports seats and three free rows by repo', async () => {
    const path = join(ROOT, 'apps/cli/test/fixtures/elysia-plan.yaml')
    const plain = await cli(['plan', 'check', path])
    expect(plain.code).toBe(0)
    expect(plain.out).toContain(
      'seats: 12 rows: light 5, lead 7, opus 0; width at landing: 3 free (basalt-server 1, home 1, free-planning-poker 1)',
    )
    expect(plain.out).toContain('row es2-pilot: seat lead as filed')
    const json = JSON.parse((await cli(['plan', 'check', path, '--format', 'json'])).out)
    expect(json.rows).toBe(12)
    expect(json.summary).toEqual({
      rows: 12,
      light: 5,
      lead: 7,
      opus: 0,
      width: { free: 3, byRepo: { 'basalt-server': 1, home: 1, 'free-planning-poker': 1 } },
    })
    expect(json.seats).toHaveLength(12)
    expect(json.seats.find((seat: { key: string }) => seat.key === 'es2-pilot')).toEqual({
      key: 'es2-pilot',
      seat: 'lead',
      misses: [],
      filed: 'lead',
    })
  })

  test('two opus seats in ten warn without failing', async () => {
    const opus = ['    seat:', '      tier: opus', '      effort: high', '      why: difficult design']
    const text = file(...Array.from({ length: 10 }, (_, i) => row(`r${i}`, i < 2 ? opus : [])))
    const result = await checkText(text, 'opus.yaml')
    expect(result.code).toBe(0)
    expect(result.out).toContain("opus 2 of 10 rows: one in ten is the plan's limit; say why in each seat.why")
    const json = JSON.parse((await cli(['plan', 'check', result.path, '--format', 'json'])).out)
    expect(json.summary).toMatchObject({ rows: 10, light: 8, lead: 0, opus: 2 })
    expect(json.warnings).toContain("opus 2 of 10 rows: one in ten is the plan's limit; say why in each seat.why")
  })

  test('offline seat and width cases are explicit', async () => {
    stdinText = file(
      ['  - key: adopted', '    issue: 123'],
      row('docs', ['    kind: docs']).filter((line) => !line.includes('not:')),
      row('incident', ['    kind: incident']),
      row('misses').filter((line) => !line.includes('not:')),
      row('custom', ['    seat:', '      role: custom']),
      row('haiku', ['    seat:', '      tier: haiku', '      effort: high']),
      row('later', ['    after: [adopted]', '    repo: other']),
      row('dated', ['    not_before: 2099-01-01']),
      row('role-haiku', ['    seat:', '      role: haiku']),
      row('role-opus', ['    seat:', '      role: opus']),
    )
    const plain = await cli(['plan', 'check', '-'])
    expect(plain.out).toContain('row incident: starts on the lead row, kind incident')
    expect(plain.out).toContain('row misses: starts on the lead row, misses not')
    expect(plain.out).toContain('row custom: seat custom as filed')
    const json = JSON.parse((await cli(['plan', 'check', '-', '--format', 'json'])).out)
    expect(json.summary).toEqual({ rows: 10, light: 5, lead: 5, opus: 0, width: { free: 8, byRepo: { '<plan>': 8 } } })
    expect(json.seats[0]).toEqual({ key: 'adopted', seat: 'light', misses: ['paths', 'check', 'not'], filed: null })
    expect(json.seats[1]).toEqual({ key: 'docs', seat: 'light', misses: ['not'], filed: null })
    expect(json.seats[4]).toEqual({ key: 'custom', seat: 'lead', misses: [], filed: 'custom' })
    expect(json.seats[8]).toMatchObject({ seat: 'lead', filed: 'haiku' })
    expect(json.seats[9]).toMatchObject({ seat: 'lead', filed: 'opus' })
  })

  test('a row whose what names no path is a warning, exit 0', async () => {
    const said = await checkText(file(row('a')).replace('what: src/a.ts', 'what: the export button'), 'thin.yaml')
    expect(said.code).toBe(0)
    expect(said.out).toContain(`${said.path}: warning: row a: what names no path`)
    expect(said.out).toContain('row a: one edit from the light seat: name one to five files')
    expect(said.out.match(/warning/g)).toHaveLength(2)
  })

  describe('rows aimed at the wrong repo', () => {
    let root: string
    let second: string
    const where = (path: string) => join(root, path)
    const planAt = async (rows: string[][]) => {
      const path = where('own/docs/plan.yaml')
      await writeFile(path, file(...rows))
      return { path, ...(await cli(['plan', 'check', path], { FACTORY_REPO_ROOTS: `${root}:${second}:relative/dir` })) }
    }
    const named = (key: string, what: string, extra: string[] = []) =>
      row(key, extra).map((line) => (line.startsWith('      what:') ? `      what: ${what}` : line))

    beforeAll(async () => {
      root = await mkdtemp(join(dir, 'roots-'))
      second = await mkdtemp(join(dir, 'roots-'))
      for (const repo of ['own', 'other']) await mkdir(where(`${repo}/.git`), { recursive: true })
      await mkdir(join(second, 'third', '.git'), { recursive: true })
      await mkdir(where('own/docs'), { recursive: true })
      await mkdir(where('other/docs'), { recursive: true })
      await mkdir(where('own/src'), { recursive: true })
      await mkdir(where('other/src'), { recursive: true })
      await mkdir(join(second, 'third', 'src'), { recursive: true })
      await mkdir(where('notes/src'), { recursive: true })
      await Promise.all([
        writeFile(where('own/src/mine.ts'), ''),
        writeFile(where('own/docs/plan.yaml'), ''),
        writeFile(where('other/src/theirs.ts'), ''),
        writeFile(where('other/src/more.ts'), ''),
        writeFile(join(second, 'third', 'src', 'theirs.ts'), ''),
        writeFile(where('other/docs/plan.yaml'), ''),
        writeFile(where('notes/src/lonely.ts'), ''),
      ])
    })

    test('a row whose paths are only in another repo is a warning that names it, exit 0', async () => {
      const said = await planAt([named('a', 'src/theirs.ts and src/more.ts, src/new.ts (new)')])
      expect(said.code).toBe(0)
      expect(said.out).toContain(
        `${said.path}: warning: row a: what and change name no path that exists in own, but 2 of 3 exist in other (src/theirs.ts, src/more.ts): add repo: other`,
      )
    })

    test('a repo key, a path of its own, a shared path, an adopted row or a non-checkout is not warned about', async () => {
      const said = await planAt([
        named('keyed', 'src/theirs.ts', ['    repo: other']),
        named('mixed', 'src/mine.ts and src/theirs.ts'),
        named('shared', 'docs/plan.yaml'),
        named('fresh', 'src/brand-new.ts (new)'),
        named('plain', 'src/lonely.ts'),
        ['  - key: adopted', '    issue: 12'],
      ])
      expect(said.code).toBe(0)
      expect(said.out).not.toContain('exist in')
    })

    test('a repo key that holds none of the paths names the one that does', async () => {
      const said = await planAt([named('wrong', 'src/more.ts', ['    repo: third'])])
      expect(said.out).toContain(
        'row wrong: what and change name no path that exists in third, but 1 of 1 exist in other',
      )
      expect(said.out).toContain('repo: third may be wrong, or name other')
    })

    test('a plan folder row naming package.json and Makefile beside paths only another repo holds is warned about that repo', async () => {
      const sf = await mkdtemp(join(dir, 'sf-'))
      const agw = await mkdtemp(join(dir, 'agw-'))
      const own = join(sf, 'software-factory')
      const other = join(agw, 'agent-workflows')
      await mkdir(join(own, '.git'), { recursive: true })
      await mkdir(join(own, 'docs', 'plan', 'ag'), { recursive: true })
      await writeFile(
        join(own, 'docs', 'plan', 'ag', 'plan.md'),
        '---\nproduct: software-factory\ntitle: ag\nname: Effect entry\nabout: [software-factory]\noutcome: It runs.\n---\n',
      )
      await writeFile(join(own, 'docs', 'plan.yaml'), 'version: 1\nrows: []\n')
      await writeFile(join(own, 'package.json'), '')
      await writeFile(join(own, 'Makefile'), '')
      await mkdir(join(other, '.git'), { recursive: true })
      await mkdir(join(other, 'packages', 'audio', 'src', 'media'), { recursive: true })
      await writeFile(join(other, 'package.json'), '')
      await writeFile(join(other, 'Makefile'), '')
      await writeFile(join(other, 'packages', 'audio', 'package.json'), '')
      await writeFile(join(other, 'packages', 'audio', 'src', 'media', 'audio.test.ts'), '')
      const rowFile = join(own, 'docs', 'plan', 'ag', 'ag-eff-agw-prep.yaml')
      await writeFile(
        rowFile,
        [
          'title: ag-eff-agw-prep',
          'facts:',
          '  why: because',
          '  what: packages/audio/package.json and packages/audio/src/media/audio.test.ts',
          '  change: package.json and Makefile, plus packages/audio/src/media/new.ts (new)',
          '  not: nothing',
          '',
        ].join('\n'),
      )
      const said = await cli(['plan', 'check', join(own, 'docs', 'plan')], { FACTORY_REPO_ROOTS: `${sf}:${agw}` })
      expect(said.code).toBe(0)
      expect(said.out).toContain(
        `${rowFile}: warning: row ag-eff-agw-prep: what and change name no path that exists in software-factory, but 2 of 3 exist in agent-workflows (packages/audio/package.json, packages/audio/src/media/audio.test.ts): add repo: agent-workflows`,
      )
    })

    test('with no FACTORY_REPO_ROOTS the roots are $HOME/SourceRoot', async () => {
      const home = await mkdtemp(join(dir, 'home-'))
      for (const repo of ['own', 'other']) await mkdir(join(home, 'SourceRoot', repo, '.git'), { recursive: true })
      await mkdir(join(home, 'SourceRoot', 'own', 'docs'), { recursive: true })
      await mkdir(join(home, 'SourceRoot', 'other', 'src'), { recursive: true })
      await writeFile(join(home, 'SourceRoot', 'other', 'src', 'theirs.ts'), '')
      const path = join(home, 'SourceRoot', 'own', 'docs', 'plan.yaml')
      await writeFile(path, file(named('a', 'src/theirs.ts')))
      expect((await cli(['plan', 'check', path], { HOME: home })).out).toContain('exist in other')
    })

    test('without repo roots in the environment, or on stdin, the check stays silent', async () => {
      const text = file(named('a', 'src/theirs.ts'))
      const path = where('own/docs/plan.yaml')
      await writeFile(path, text)
      expect((await cli(['plan', 'check', path])).out).not.toContain('exist in')
      stdinText = text
      expect((await cli(['plan', 'check', '-'], { FACTORY_REPO_ROOTS: root })).out).not.toContain('exist in')
    })
  })

  test('a missing file is exit 2 and never throws', async () => {
    const result = await cli(['plan', 'check', join(dir, 'nope.yaml')])
    expect(result.code).toBe(2)
  })
})

describe('factory plan schema', () => {
  test('prints docs/plan.md, or it as json', async () => {
    const doc = await Bun.file(join(ROOT, 'docs', 'plan.md')).text()
    const plain = await cli(['plan', 'schema'])
    expect(plain.code).toBe(0)
    expect(plain.out).toBe(doc)
    expect(JSON.parse((await cli(['plan', 'schema', '--format', 'json'])).out)).toEqual({ format: doc })
  })

  test('issue schema names the row files of a plan folder', async () => {
    expect((await cli(['issue', 'schema'])).out).toContain('docs/plan/<plan>/<key>.yaml')
    expect((await cli(['issue', 'new', '--help', '--full'])).out).toContain('factory plan check docs/plan`')
    expect(JSON.parse((await cli(['issue', 'schema', '--format', 'json'])).out).where.join('\n')).toContain(
      'factory plan new',
    )
  })
})

describe('plain forms', () => {
  test('issue list is one tab-separated line per Issue, and nothing for none', () => {
    const card = (
      ref: string,
      state: string,
      repoName: string,
      title: string,
      stands: { count: 'notStarted' | 'inWork' | 'checking'; reason: string } | null,
      outcome: string | null = null,
    ) => ({ ref, state, repoName, title, stands, outcome })
    const data = {
      issues: [
        card('issue_3', 'queued', 'argo', 'Wait', { count: 'notStarted', reason: 'the host' }),
        card('issue_2', 'working', 'argo', 'Fix it', { count: 'inWork', reason: 'running' }),
        card('issue_1', 'closed', 'chat', 'Other', null, 'done'),
      ],
    }
    expect(issueListPlain(data)).toBe(
      'issue_3\tqueued\tthe host\targo\tWait\nissue_2\tat work\trunning\targo\tFix it\nissue_1\tclosed\tdone\tchat\tOther',
    )
    expect(issueListPlain({ issues: [] })).toBe('')
  })

  test('artifact list is one tab-separated line per artifact, and nothing for none', () => {
    const artifact = (id: string, issueId: string, kind: string, title: string) => ({
      id,
      issueId,
      kind,
      title,
      createdAt: '2026-11-12T15:35:05.175Z',
    })
    const data = {
      artifacts: [
        artifact('artifact_2', 'issue_5', 'spec', 'A spec'),
        artifact('decision_1', 'issue_5', 'decision', 'Ask'),
      ],
    }
    expect(artifactListPlain(data)).toBe(
      'artifact_2\tissue_5\tspec\t2026-11-12\tA spec\ndecision_1\tissue_5\tdecision\t2026-11-12\tAsk',
    )
    expect(artifactListPlain({ artifacts: [] })).toBe('')
  })

  test('a done row whose Issue closed without shipping names how, in project show and plan show', () => {
    const rows = [
      { key: 'a', state: 'done', issue: 'issue_3', reason: null, outcome: 'cancelled', title: 'A' },
      { key: 'b', state: 'done', issue: 'issue_4', reason: null, outcome: 'done', title: 'B' },
    ]
    const base = { name: 'app', branch: 'main', leads: 2, syncedAt: null, planError: null }
    expect(projectShowPlain({ ...base, plan: { sha: null, warnings: [], rows } })).toContain(
      'a\tdone (cancelled)\tissue_3',
    )
    expect(projectShowPlain({ ...base, plan: { sha: null, warnings: [], rows } })).toContain('b\tdone\tissue_4')
    const document = { id: 'artifact_1', title: 'Findings', kind: 'report', how: 'title', at: '2026-12-25T10:00:00Z' }
    const filed = {
      key: 'a',
      state: 'done',
      issue: null,
      reason: null,
      title: 'A',
      plan: 'see',
      path: 'docs/plan/see/a.yaml',
    }
    const listed = projectPlanPlain({ project: 'app', error: null, warnings: [], rows: [filed], documents: [document] })
    expect(listed.split('\n')[0]).toBe('documents: 1 (factory artifact list --plan app/see --format plain)')
    expect(listed.split('\n').at(-1)).toBe('document\treport\t2026-12-25\ttitle\tartifact_1\tFindings')
    expect(projectPlanPlain({ error: null, warnings: [], rows })).toBe(
      ['a\tdone (cancelled)\tissue_3\t-\tA', 'b\tdone\tissue_4\t-\tB'].join('\n'),
    )
  })

  test('project show is a header, the plan error and warnings, then one line per row', () => {
    const base = { name: 'app', branch: 'main', leads: 2, syncedAt: '2026-11-10T09:00:00Z', planError: null }
    const rows = [
      { key: 'a', state: 'open', issue: 'issue_3', reason: null },
      { key: 'b', state: 'waiting', issue: null, reason: 'after app:a' },
    ]
    expect(projectShowPlain({ ...base, planError: 'bad', plan: { sha: null, warnings: ['w1'], rows } })).toBe(
      [
        'app branch=main leads=2 synced=2026-11-10T09:00:00Z',
        'planError: bad',
        'warning: w1',
        'a\topen\tissue_3\t-',
        'b\twaiting\t-\tafter app:a',
      ].join('\n'),
    )
    expect(
      projectShowPlain({ ...base, checks: { fast: 'make check-fast', full: 'make check', ci: true }, plan: null }),
    ).toBe(
      'app branch=main leads=2 synced=2026-11-10T09:00:00Z\nchecks: fast="make check-fast" full="make check" ci=true\nno plan',
    )
    expect(
      projectShowPlain({
        ...base,
        projectWarnings: ['leads is 100, above the most a repo or lane takes: clamped to 64'],
        plan: null,
      }),
    ).toBe(
      'app branch=main leads=2 synced=2026-11-10T09:00:00Z\nprojectWarning: leads is 100, above the most a repo or lane takes: clamped to 64\nno plan',
    )
    expect(projectShowPlain({ ...base, plan: null })).toBe(
      'app branch=main leads=2 synced=2026-11-10T09:00:00Z\nno plan',
    )
    expect(projectShowPlain({ ...base, ciAfterPush: true, plan: null })).toBe(
      'app branch=main leads=2 synced=2026-11-10T09:00:00Z\nCI after the push, no gate\nno plan',
    )
  })
})

describe('rebasing the plan file', () => {
  const DRIVER = `bun ${join(ROOT, 'apps/cli/bin/factory.ts')} plan merge %O %A %B`
  const git = (cwd: string, ...args: string[]) => {
    const result = Bun.spawnSync(
      ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd, stdout: 'pipe', stderr: 'pipe' },
    )
    return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() }
  }
  const rebase = (cwd: string) => git(cwd, '-c', `merge.plan.driver=${DRIVER}`, 'rebase', 'master')

  /** a repo with the base plan on master, `branch` with its text and master with its own after it */
  async function fork(name: string, texts: { base: string; branch: string; master: string }) {
    const repo = await mkdtemp(join(dir, `${name}-`))
    const path = join(repo, 'docs/plan.yaml')
    await mkdir(join(repo, 'docs'))
    await writeFile(join(repo, '.gitattributes'), await Bun.file(join(ROOT, '.gitattributes')).text())
    await writeFile(path, texts.base)
    git(repo, 'init', '-q', '-b', 'master')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'base')
    git(repo, 'checkout', '-qb', 'branch')
    await writeFile(path, texts.branch)
    git(repo, 'commit', '-qam', 'branch')
    git(repo, 'checkout', '-q', 'master')
    await writeFile(path, texts.master)
    git(repo, 'commit', '-qam', 'master')
    git(repo, 'checkout', '-q', 'branch')
    return { repo, path }
  }

  test('the repo declares docs/plan.yaml an append-only aggregator for the plan driver', async () => {
    const attributes = await Bun.file(join(ROOT, '.gitattributes')).text()
    expect(attributes).toMatch(/^docs\/plan\.yaml\s+merge=plan$/m)
  })

  test('two branches appending rows that share lines rebase clean and keep every row whole', async () => {
    const { repo, path } = await fork('append', {
      base: file(row('a')),
      branch: file(row('a'), row('b')),
      master: file(row('a'), row('c')),
    })
    expect(rebase(repo).code).toBe(0)
    expect(await Bun.file(path).text()).toBe(file(row('a'), row('c'), row('b')))
    expect((await cli(['plan', 'check', path])).code).toBe(0)
  })

  test('master editing an earlier row does not clash with the branch appending', async () => {
    const { repo, path } = await fork('edit-master', {
      base: file(row('a'), row('z')),
      branch: file(row('a'), row('z'), row('b')),
      master: file(row('a', ['    after: [z]']), row('z')),
    })
    expect(rebase(repo).code).toBe(0)
    expect(await Bun.file(path).text()).toBe(file(row('a', ['    after: [z]']), row('z'), row('b')))
  })

  test('master emptied the file and the branch appended a row: the rebase stops and names the folder', async () => {
    const { repo, path } = await fork('emptied', {
      base: file(row('a')),
      branch: file(row('a'), row('b')),
      master: 'version: 1\nrows: []\n',
    })
    const result = rebase(repo)
    expect(result.code).not.toBe(0)
    expect(result.out).toContain('docs/plan/<plan>/<key>.yaml')
    expect(await Bun.file(path).text()).not.toContain('- key: b')
  })

  test('both sides editing the same row stays a conflict', async () => {
    const { repo, path } = await fork('clash', {
      base: file(row('a', ['    after: [z]']), row('z')),
      branch: file(row('a', ['    after: [y]']), row('z')),
      master: file(row('a', ['    after: [x]']), row('z')),
    })
    expect(rebase(repo).code).not.toBe(0)
    expect(await Bun.file(path).text()).toContain('<<<<<<<')
  })
})

describe('factory plan check on a folder', () => {
  const rowFile = (extra: string[] = []) => ['title: A row', ...extra, 'facts:', '  why: because', ''].join('\n')
  const doneFile = (extra: string[] = []) => rowFile(['issue: 7', 'outcome: done', ...extra])
  const planMd = '---\nproduct: p\ntitle: t\nname: n\nabout: [p]\noutcome: o\n---\nbody\n'

  async function repo(name: string, files: Record<string, string>) {
    const root = join(dir, name)
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
    }
    return { root, folder: join(root, 'docs', 'plan') }
  }

  test('a plan with an open row and no name, about or outcome exits 2; one with only done rows exits 0', async () => {
    const { folder } = await repo('unnamed-open', {
      'docs/plan/one/plan.md': '---\nproduct: p\ntitle: t\n---\nbody\n',
      'docs/plan/one/one-a.yaml':
        'title: A row\nfacts:\n  why: because\n  what: src/a.ts\n  acceptance: ok\n  not: nothing\n',
    })
    const open = await cli(['plan', 'check', folder])
    expect(open.code).toBe(2)
    expect(open.out).toContain('plan.md has no name, about or outcome')
    const { folder: onlyDone } = await repo('unnamed-done', {
      'docs/plan/two/plan.md': '---\nproduct: p\ntitle: t\n---\nbody\n',
      'docs/plan/two/done/two-a.yaml': doneFile(),
    })
    const done = await cli(['plan', 'check', onlyDone])
    expect(done.code).toBe(0)
    expect(done.out).not.toContain('has no name, about or outcome')
    const { folder: noPlanMd } = await repo('no-plan-md', {
      'docs/plan/three/three-a.yaml':
        'title: A row\nfacts:\n  why: because\n  what: src/a.ts\n  acceptance: ok\n  not: nothing\n',
    })
    const bare = await cli(['plan', 'check', noPlanMd])
    expect(bare.code).toBe(2)
    expect(bare.out).toContain('plan.md has no name, about or outcome')
  })

  test('a bad key, a duplicate in done/ and a cycle each print with their file and line and exit 2', async () => {
    const { folder } = await repo('broken', {
      'docs/plan/one/Bad_Key.yaml': rowFile(),
      'docs/plan/loose.yaml': rowFile(),
      'docs/plan/one/twice.yaml': rowFile(),
      'docs/plan/one/done/twice.yaml': doneFile(),
      'docs/plan/one/a.yaml': rowFile(['after:', '  - b']),
      'docs/plan/two/b.yaml': rowFile(['needs: [a]']),
      'docs/plan/two/plan.md': '---\nproduct: p\nbogus: 1\n---\n',
      'docs/plan/one/plan.md': planMd,
    })
    const result = await cli(['plan', 'check', folder])
    expect(result.code).toBe(2)
    expect(result.out).toContain(`${folder}/one/Bad_Key.yaml:1:1: file name Bad_Key.yaml is not a key`)
    expect(result.out).toContain(`${folder}/loose.yaml:1:1: a row file lives in`)
    expect(result.out).toContain(`${folder}/one/twice.yaml:1:1: key twice is also in ${folder}/one/done/twice.yaml`)
    expect(result.out).toContain(`${folder}/one/a.yaml:3:5: after and needs form a cycle: a -> b -> a`)
    expect(linesOf(result.out, `${folder}/two/plan.md`)).toContain(3)
    expect(result.out).not.toContain('a second plan.md')
  })

  test('a row that does not fit its schema or its YAML is named at its line', async () => {
    const { folder } = await repo('unread', {
      'docs/plan/one/a.yaml': rowFile(['bogus: 1']),
      'docs/plan/one/b.yaml': 'title: B\nfacts:\n  why: Fix it: now\n',
      'docs/plan/one/done/c.yaml': rowFile(['issue: 7', 'outcome: nope']),
    })
    const result = await cli(['plan', 'check', folder])
    expect(result.code).toBe(2)
    expect(result.out).toContain(`${folder}/one/a.yaml:2:1: unknown key bogus`)
    expect(linesOf(result.out, `${folder}/one/b.yaml`)).toContain(3)
    expect(linesOf(result.out, `${folder}/one/done/c.yaml`)).toEqual([3])
  })

  test('a key in both layouts is an error, and the legacy file beside the folder is checked too', async () => {
    const { folder, root } = await repo('both', {
      'docs/plan.yaml': file(row('a'), row('b', ['    bogus: 1'])),
      'docs/plan/one/a.yaml': rowFile(),
    })
    const broken = await cli(['plan', 'check', folder])
    expect(broken.code).toBe(2)
    expect(broken.out).toContain('unknown key bogus')
    await writeFile(join(root, 'docs', 'plan.yaml'), file(row('a')))
    const both = await cli(['plan', 'check', folder])
    expect(both.out).toContain(`${folder}/one/a.yaml:1:1: key a is also in ${root}/docs/plan.yaml`)
  })

  test('an owner gate written as a bare title is refused; a question with its answers and a dated default passes', async () => {
    const { folder, root } = await repo('gates', {
      'docs/plan/one/plan.md': '---\nproduct: p\ntitle: t\nname: n\nabout: [p]\noutcome: o\n---\nbody\n',
      'docs/plan/one/a.yaml': rowFile(['gates:', '  - owner: Round 2 answer on the trial']),
      'docs/plan/one/done/z.yaml': doneFile(['gates:', '  - owner: an old title']),
    })
    const bare = await cli(['plan', 'check', folder])
    expect(bare.code).toBe(2)
    expect(bare.out).toContain(`${folder}/one/a.yaml:3:5: owner gate: \`owner\` is the question itself`)
    for (const said of ['at least two answers', 'is one of the `answers`', 'the date the default is taken'])
      expect(bare.out).toContain(said)
    expect(linesOf(bare.out, `${folder}/one/done/z.yaml`)).toEqual([])

    const whole = [
      'gates:',
      '  - owner: Run the trial?',
      '    answers: [{ answer: run it, does: the trial runs }, { answer: keep, does: nothing changes }]',
      '    default: run it',
      "    by: '2027-01-15'",
    ]
    await writeFile(join(root, 'docs/plan/one/a.yaml'), rowFile(whole))
    expect((await cli(['plan', 'check', folder])).code).toBe(0)
    await writeFile(
      join(root, 'docs/plan/one/a.yaml'),
      rowFile(whole.map((l) => l.replace('default: run it', 'default: later'))),
    )
    expect((await cli(['plan', 'check', folder])).out).toContain('`default` is one of the `answers`')
  })

  test('a folder row that waits for itself through its own project prefix is refused', async () => {
    const { folder } = await repo('prefixed-folder', {
      'project.yaml': 'name: p\n',
      'docs/plan/one/a.yaml': rowFile(['after: [p:a]']),
    })
    const result = await cli(['plan', 'check', folder])
    expect(result.code).toBe(2)
    expect(result.out).toContain('row a waits for itself')
  })

  test('a plan checked from inside its folder or from its done/ counts and warns as from the repo root', async () => {
    const { root } = await repo('inside', {
      'docs/plan/one/plan.md': planMd,
      'docs/plan/one/a.yaml': rowFile(['needs: [ghost]']),
      'docs/plan/one/done/z.yaml': doneFile(),
      'docs/plan/two/plan.md': planMd,
      'docs/plan/two/b.yaml': rowFile(),
    })
    const plan = join(root, 'docs', 'plan', 'one')
    const counts = async (arg: string, cwd?: string) => {
      const result = await cli(['plan', 'check', arg, '--format', 'json'], {}, cwd)
      return JSON.parse(result.out) as { rows: number; done: number; warnings: string[] }
    }
    const fromRoot = await counts(plan)
    expect(fromRoot).toMatchObject({ rows: 1, done: 1 })
    expect(fromRoot.warnings).toHaveLength(2)
    expect(fromRoot.warnings.some((w) => w.includes('no step measures the outcome'))).toBe(true)
    for (const cwd of [plan, join(plan, 'done')]) {
      const inside = await counts('.', cwd)
      expect(inside).toMatchObject({ rows: fromRoot.rows, done: fromRoot.done })
      expect(inside.warnings).toHaveLength(2)
      expect(inside.warnings[0]).toContain('names unknown key ghost')
    }
  })

  test('a row file whose change reads like a large one warns at its change, and the check passes', async () => {
    const big = [
      'title: A row',
      'repo: software-factory',
      'facts:',
      '  why: because',
      '  what: src/a.ts',
      '  acceptance: ok',
      '  not: nothing',
      `  change: ${'x'.repeat(1200)}`,
      '',
    ].join('\n')
    const { folder } = await repo('large', { 'docs/plan/one/plan.md': planMd, 'docs/plan/one/a.yaml': big })
    const result = await cli(['plan', 'check', folder])
    expect(result.code).toBe(0)
    expect(result.out).toContain(`${folder}/one/a.yaml:8:3: warning: row a: likely over 800 changed lines`)
  })

  test('a relative check names the paths in its messages relative too', async () => {
    const { root } = await repo('relmsg', {
      'docs/plan/one/a.yaml': rowFile(),
      'docs/plan/one/done/a.yaml': doneFile(),
    })
    const result = await cli(['plan', 'check', 'docs/plan'], {}, root)
    expect(result.code).toBe(2)
    expect(result.out).toContain('key a is also in docs/plan/one/a.yaml')
    expect(result.out).not.toContain(root)
  })

  test('a directory outside docs/plan is not read as a folder; a file that cannot be read is named', async () => {
    const { folder, root } = await repo('edges', { 'docs/plan/one/a.yaml': rowFile() })
    const outside = await cli(['plan', 'check', root])
    expect(outside.code).toBe(2)
    expect(outside.err).toContain(`cannot read ${root}`)
    await symlink(join(root, 'gone'), join(folder, 'one', 'b.yaml'))
    const dangling = await cli(['plan', 'check', folder])
    expect(dangling.code).toBe(2)
    expect(dangling.out).toContain(`${folder}/one/b.yaml:1:1: cannot read the file`)
  })

  test('a clean folder prints ok with the open and done counts; one plan and one row file check their plan', async () => {
    const { folder, root } = await repo('clean', {
      'docs/plan.yaml': file(row('old')),
      'docs/plan/one/plan.md': planMd,
      'docs/plan/one/a.yaml': rowFile(['needs: [old, ghost]']),
      'docs/plan/one/done/z.yaml': doneFile(),
      'docs/plan/two/plan.md': planMd,
      'docs/plan/two/b.yaml': rowFile(['after: [a]']),
    })
    const all = await cli(['plan', 'check', folder])
    expect(all.err).toBe('')
    expect(all.code).toBe(0)
    expect(all.out).toContain(`ok: ${folder}, 2 rows, 1 done`)
    expect(all.out).toContain(`${folder}/one/a.yaml:2:14: warning: row a names unknown key ghost`)
    const one = await cli(['plan', 'check', join(folder, 'two')])
    expect(one.out).toContain(`ok: ${folder}/two, 1 rows, 0 done`)
    expect(one.out).not.toContain('ghost')
    // from inside a plan folder the shown paths are shorter than the folder's: a row is still in its place
    expect((await cli(['plan', 'check', '.'], {}, join(folder, 'two'))).code).toBe(0)
    const rowPath = join(folder, 'two', 'b.yaml')
    expect((await cli(['plan', 'check', rowPath])).out).toContain(`ok: ${rowPath}, 1 rows, 0 done`)
    const json = JSON.parse((await cli(['plan', 'check', folder, '--format', 'json'])).out)
    expect(json).toMatchObject({ ok: true, rows: 2, done: 1, errors: [] })
    expect(json.seats.map((seat: { key: string }) => seat.key).sort()).toEqual(['a', 'b'])
    // no path: the folder when there is one, named relative to the caller
    const bare = await cli(['plan', 'check'], {}, root)
    expect(bare.out).toContain('ok: docs/plan.yaml, 1 rows')
    expect(bare.out).toContain('ok: docs/plan, 2 rows, 1 done')
  })
})

describe('factory plan check on a folder: the outcome is measured by a step', () => {
  const rowFile = (extra: string[] = []) =>
    [
      'title: A row',
      ...extra,
      'facts:',
      '  why: because',
      '  what: src/a.ts',
      '  acceptance: ok',
      '  not: nothing',
      '',
    ].join('\n')
  const planMd = (extra: string[] = []) =>
    ['---', 'product: p', 'title: t', 'name: n', 'about: [p]', 'outcome: o', ...extra, '---', 'body', ''].join('\n')

  async function folderOf(name: string, files: Record<string, string>) {
    const root = join(dir, name)
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
    }
    return join(root, 'docs', 'plan')
  }

  const line = 'no step measures the outcome: add one with the template read'

  test('a plan with an outcome and only build rows gives the line once, exit 0', async () => {
    const folder = await folderOf('outcome-build', {
      'docs/plan/one/plan.md': planMd(),
      'docs/plan/one/one-a.yaml': rowFile(),
      'docs/plan/one/one-b.yaml': rowFile(),
    })
    const result = await cli(['plan', 'check', folder])
    expect(result.code).toBe(0)
    expect(result.out.split(line)).toHaveLength(2)
    expect(result.out).toContain(`${folder}/one/plan.md`)
  })

  test('a row of template read, one with measures, or a key ending in -walk or -read answers the line', async () => {
    const byTemplate = await folderOf('outcome-template', {
      'docs/plan/one/plan.md': planMd(),
      'docs/plan/one/one-a.yaml': rowFile(['template: read@abcdef1']),
    })
    expect((await cli(['plan', 'check', byTemplate])).out).not.toContain(line)
    const byMeasures = await folderOf('outcome-measures', {
      'docs/plan/one/plan.md': planMd(),
      'docs/plan/one/one-a.yaml': rowFile(['measures: the figure']),
    })
    expect((await cli(['plan', 'check', byMeasures])).out).not.toContain(line)
    const byWalk = await folderOf('outcome-walk', {
      'docs/plan/one/plan.md': planMd(),
      'docs/plan/one/one-walk.yaml': rowFile(),
    })
    expect((await cli(['plan', 'check', byWalk])).out).not.toContain(line)
    const byRead = await folderOf('outcome-read-key', {
      'docs/plan/one/plan.md': planMd(),
      'docs/plan/one/one-read.yaml': rowFile(),
    })
    expect((await cli(['plan', 'check', byRead])).out).not.toContain(line)
  })

  test('a done read row answers the line too, and a later plan or one without an open row is not asked', async () => {
    const doneRead = await folderOf('outcome-done-read', {
      'docs/plan/one/plan.md': planMd(),
      'docs/plan/one/one-a.yaml': rowFile(),
      'docs/plan/one/done/one-r.yaml': rowFile(['template: read@abcdef1', 'issue: 7', 'outcome: done']),
    })
    expect((await cli(['plan', 'check', doneRead])).out).not.toContain(line)
    const later = await folderOf('outcome-later', {
      'docs/plan/one/plan.md': planMd(['later: {}']),
      'docs/plan/one/one-a.yaml': rowFile(),
    })
    expect((await cli(['plan', 'check', later])).out).not.toContain(line)
    const onlyDone = await folderOf('outcome-only-done', {
      'docs/plan/one/plan.md': planMd(),
      'docs/plan/one/done/one-a.yaml': rowFile(['issue: 7', 'outcome: done']),
    })
    const result = await cli(['plan', 'check', onlyDone])
    expect(result.code).toBe(0)
    expect(result.out).not.toContain(line)
  })
})

describe('factory plan check on a folder: the seats of its open rows', () => {
  const folderFacts = { why: 'because', what: 'src/a.ts', acceptance: '`make check` passes', not: 'nothing' }

  /** A folder plan under `root`: `plan.md` and one `<key>.yaml` per row, the key its file name. */
  async function folderPlan(root: string, name: string, rows: { key: string; [field: string]: unknown }[]) {
    const plan = join(root, 'docs', 'plan', name)
    await mkdir(plan, { recursive: true })
    await writeFile(
      join(plan, 'plan.md'),
      `---\nproduct: ${name}\ntitle: ${name}\nname: ${name}\nabout: [${name}]\noutcome: ${name}\n---\n`,
    )
    for (const { key, ...body } of rows) await writeFile(join(plan, `${key}.yaml`), JSON.stringify(body, null, 2))
    return plan
  }

  test('the Elysia rehearsal as a folder prints the seats and the three free rows of the legacy file', async () => {
    const legacyPath = join(ROOT, 'apps/cli/test/fixtures/elysia-plan.yaml')
    const legacy = parse(await Bun.file(legacyPath).text()) as { rows: { key: string; not_before?: unknown }[] }
    const rows = legacy.rows.map(({ not_before, ...row }) => ({
      ...row,
      ...(not_before === undefined ? {} : { gates: [{ date: String(not_before) }] }),
    }))
    const plan = await folderPlan(join(dir, 'elysia'), 'elysia', rows)
    const plain = await cli(['plan', 'check', plan])
    expect(plain.code).toBe(0)
    // the repos come in file order, which a folder reads by name: the counts are the contract
    expect(plain.out).toContain('seats (plan elysia): 12 rows: light 5, lead 7, opus 0; width at landing: 3 free (')
    expect(plain.out).toMatch(/basalt-server 1/)
    expect(plain.out).toMatch(/home 1/)
    expect(plain.out).toMatch(/free-planning-poker 1/)
    expect(plain.out).toContain('row es2-pilot: seat lead as filed')
    const json = JSON.parse((await cli(['plan', 'check', plan, '--format', 'json'])).out)
    const legacyJson = JSON.parse((await cli(['plan', 'check', legacyPath, '--format', 'json'])).out)
    // a folder reads its rows by file name, the legacy file in its own order: the same seats, sorted by key
    const byKey = (seats: { key: string }[]) => [...seats].sort((a, b) => a.key.localeCompare(b.key))
    expect(json.plans).toHaveLength(1)
    expect(json.plans[0].summary).toEqual(legacyJson.summary)
    expect(byKey(json.plans[0].seats)).toEqual(byKey(legacyJson.seats))
  })

  test('opus above one in ten warns on its plan and fails nothing', async () => {
    const opus = { seat: { tier: 'opus', effort: 'high', why: 'difficult design' } }
    const rows = Array.from({ length: 10 }, (_, i) => ({
      key: `r${i}`,
      title: `r${i}`,
      facts: folderFacts,
      ...(i < 2 ? opus : {}),
    }))
    const plan = await folderPlan(join(dir, 'opus'), 'opus', rows)
    const said = await cli(['plan', 'check', plan])
    expect(said.code).toBe(0)
    expect(said.out).toContain(
      `${plan}: warning: opus 2 of 10 rows: one in ten is the plan's limit; say why in each seat.why`,
    )
    const json = JSON.parse((await cli(['plan', 'check', plan, '--format', 'json'])).out)
    expect(json.plans[0].summary).toMatchObject({ rows: 10, light: 8, lead: 0, opus: 2 })
    expect(json.warnings).toContain("opus 2 of 10 rows: one in ten is the plan's limit; say why in each seat.why")
  })

  test('the opus warning is labelled when checked from inside its plan', async () => {
    const seat = { tier: 'opus', effort: 'high', why: 'hard' }
    const plan = await folderPlan(join(dir, 'opus-here'), 'one', [
      { key: 'big', title: 'big', seat, facts: folderFacts },
    ])
    const said = await cli(['plan', 'check', '.'], {}, plan)
    expect(said.out).toMatch(/^\.: warning: opus 1 of 1 rows/m)
  })

  test('six paths miss the path item; a needs or a date gate holds a row back from landing', async () => {
    const plan = await folderPlan(join(dir, 'holds'), 'holds', [
      { key: 'wide', title: 'wide', paths: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'], facts: folderFacts },
      { key: 'waits', title: 'waits', needs: ['wide'], facts: folderFacts },
      { key: 'dated', title: 'dated', gates: [{ date: '2099-01-01' }], facts: folderFacts },
      { key: 'plain', title: 'plain', facts: folderFacts },
    ])
    const json = JSON.parse((await cli(['plan', 'check', plan, '--format', 'json'])).out)
    expect(json.plans[0].summary).toMatchObject({ rows: 4, width: { free: 2 } })
    expect(json.seats.find((seat: { key: string }) => seat.key === 'wide')).toMatchObject({ misses: ['paths'] })
  })

  test('a row gated on a release or a pull request waits too: it is not free at landing', async () => {
    const plan = await folderPlan(join(dir, 'gated'), 'gated', [
      { key: 'released', title: 'released', gates: [{ release: 'pkg@>=2.0.0' }], facts: folderFacts },
      { key: 'reviewed', title: 'reviewed', gates: [{ pr: 'gh-1' }], facts: folderFacts },
      { key: 'plain', title: 'plain', facts: folderFacts },
    ])
    const json = JSON.parse((await cli(['plan', 'check', plan, '--format', 'json'])).out)
    expect(json.plans[0].summary).toMatchObject({ rows: 3, width: { free: 1 } })
  })
})
