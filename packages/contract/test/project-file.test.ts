// scans: packages/contract/test/fixtures/projects/
import { describe, expect, test } from 'bun:test'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import Ajv from 'ajv'
import { parse } from 'yaml'
import { parseYamlText } from '../src/plan-file.ts'
import { ProjectFile, projectJsonSchema, projectMerger, StoredProjectFile } from '../src/project-file.ts'

const FIXTURES = join(import.meta.dir, 'fixtures', 'projects')
const ROOT = join(import.meta.dir, '..', '..', '..')

/** The JSON Schema as an editor reads it: `consumer` is ours, so the validator is told it is a keyword. */
function validator() {
  const ajv = new Ajv({ allErrors: true, strict: true })
  ajv.addKeyword({ keyword: 'consumer', schemaType: 'string' })
  return ajv.compile(projectJsonSchema())
}

const fixtures = async (): Promise<{ name: string; value: unknown }[]> => {
  const names = (await readdir(FIXTURES)).filter((name) => name.endsWith('.yaml')).sort()
  return Promise.all(
    names.map(async (name) => {
      const read = parseYamlText(await readFile(join(FIXTURES, name), 'utf8'))
      if (!read.ok) throw new Error(`${name}: ${read.message}`)
      return { name, value: read.value }
    }),
  )
}

describe('views', () => {
  const file = { apiVersion: 'factory/v2', name: 'p' }

  test('parses a list of globs and leaves a file without it alone', () => {
    const views = ['App/Sources/History*.swift']
    expect(ProjectFile.parse({ ...file, views }).views).toEqual(views)
    expect('views' in ProjectFile.parse(file)).toBe(false)
    expect(ProjectFile.safeParse({ ...file, views: [''] }).success).toBe(false)
  })
})

describe('a step that may run natively off the mini', () => {
  const parsed = (step: Record<string, unknown>) =>
    ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'p', steps: { build: { make: 'build', ...step } } })

  test('needs mac and nothing else that keeps a step on the mini', () => {
    expect(parsed({ needs: ['mac'], native: true }).success).toBe(true)
    expect(parsed({ needs: ['mac', 'network'], native: true }).success).toBe(true)
    for (const step of [
      { native: true },
      { needs: ['mac', 'apple'], native: true },
      { needs: ['mac', 'secrets'], native: true },
      { needs: ['mac', 'services'], native: true },
      { needs: ['mac'], native: true, remote: false },
      { needs: ['mac'], native: true, dockerfile: 'Dockerfile' },
    ])
      expect(parsed(step).success).toBe(false)
  })
})

describe('project.yaml schema', () => {
  test('the JSON Schema and the zod schema both accept every repo file the factory reads (28, copied 2026-11-17)', async () => {
    const all = await fixtures()
    expect(all).toHaveLength(28)
    const validate = validator()
    for (const { name, value } of all) {
      expect({ name, valid: validate(value), errors: validate.errors ?? null }).toEqual({
        name,
        valid: true,
        errors: null,
      })
      expect({ name, ok: ProjectFile.safeParse(value).success }).toEqual({ name, ok: true })
    }
  })

  test("this repo's own project.yaml is valid by both", async () => {
    const value: unknown = parse(await readFile(join(ROOT, 'project.yaml'), 'utf8'))
    expect(validator()(value)).toBe(true)
    expect(ProjectFile.safeParse(value).success).toBe(true)
  })

  test('both refuse a typo, under signals too, and a value of the wrong form', () => {
    const validate = validator()
    const base = { apiVersion: 'factory/v2', name: 'lab' }
    for (const bad of [
      { ...base, signal: {} },
      { ...base, signals: { githb: { checks: true } } },
      { ...base, signals: { kuma: ['web'] } },
      { ...base, deploy: { hold: '30 minutes' } },
      { ...base, lanes: { Apple: 1 } },
      { ...base, checks: { fast: 'bun test' } },
    ]) {
      expect({ bad, json: validate(bad) }).toEqual({ bad, json: false })
      expect({ bad, zod: ProjectFile.safeParse(bad).success }).toEqual({ bad, zod: false })
    }
  })

  test('a cadence needs a deploy by make, and is absent where none is stated', () => {
    const of = (deploy: object) => ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', deploy })
    expect(of({ mode: 'make', cadence: '2h' }).data?.deploy.cadence).toBe('2h')
    expect(of({ mode: 'make' }).data?.deploy).not.toHaveProperty('cadence')
    for (const bad of [{ cadence: '2h' }, { mode: 'none', cadence: '2h' }, { mode: 'make', cadence: 'daily' }]) {
      expect({ bad, zod: of(bad).success }).toEqual({ bad, zod: false })
    }
  })

  test('both take a package script as a check, several joined by &&, and no free shell line', () => {
    const validate = validator()
    const of = (full: string) => ({ apiVersion: 'factory/v2', name: 'lab', checks: { fast: 'npm test', full } })
    for (const full of [
      'make check',
      'npm run typecheck && npm test',
      'bun run check:all',
      'make lint && pnpm run t',
    ]) {
      expect({ full, json: validate(of(full)) }).toEqual({ full, json: true })
      expect({ full, zod: ProjectFile.safeParse(of(full)).success }).toEqual({ full, zod: true })
    }
    for (const full of ['npm test; rm -rf x', 'npm test || true', 'npm test && ', 'npx tsc', 'npm run a -- --fix']) {
      expect({ full, json: validate(of(full)) }).toEqual({ full, json: false })
      expect({ full, zod: ProjectFile.safeParse(of(full)).success }).toEqual({ full, zod: false })
    }
  })

  test('retired keys are deprecated in the JSON Schema, accepted and dropped by the parse', () => {
    const schema = JSON.stringify(projectJsonSchema())
    expect(schema.match(/"deprecated":true/g)?.length).toBe(6)
    const parsed = ProjectFile.parse({
      apiVersion: 'factory/v2',
      name: 'lab',
      deploy: { migrations: ['db/'], targets: [{ name: 'mini', host: 'mini', verify: 'make verify' }] },
      ship: [{ paths: ['**'], via: 'pr' }],
    })
    expect(parsed.deploy).toEqual({
      mode: 'none',
      targets: [{ name: 'mini', host: 'mini', verify: 'make verify' }],
      hold: '0m',
      paths: [],
      probes: [],
    })
    expect(parsed.ship).toEqual([{ via: 'pr' }])
  })

  test('a stored project reads back through StoredProjectFile unchanged', () => {
    const parsed = ProjectFile.parse({
      apiVersion: 'factory/v2',
      name: 'lab',
      lanes: { apple: 1, round: { leads: 1, memory: '6GiB' } },
    })
    expect(parsed.lanes).toEqual({ apple: { leads: 1 }, round: { leads: 1 } })
    const stored: unknown = JSON.parse(JSON.stringify(parsed))
    expect(StoredProjectFile.parse(stored)).toEqual(parsed)
  })

  test('merge, accounts and rules parse by both schemas; a bad merger is refused by both and a bad merger, account or rules path by the parser', () => {
    const validate = validator()
    const base = { apiVersion: 'factory/v2', name: 'lab' }
    const set = { merge: 'factory', accounts: ['me2', 'me3'], rules: ['docs/rules.md', '/Users/x/rules.md'] }
    expect(validate({ ...base, ...set })).toBe(true)
    const parsed = ProjectFile.parse({ ...base, ...set })
    expect(parsed).toMatchObject(set)
    expect(StoredProjectFile.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed)
    expect(ProjectFile.parse(base)).not.toHaveProperty('merge')
    expect(validate({ ...base, merge: 'maybe' })).toBe(false)
    for (const bad of [
      { merge: 'maybe' },
      { accounts: ['Me2'] },
      { accounts: [1] },
      { rules: ['../outside.md'] },
      { rules: ['docs/../../x'] },
      { rules: ['docs/'] },
      { rules: Array.from({ length: 9 }, (_, i) => `docs/r${i}.md`) },
      { accounts: Array.from({ length: 9 }, (_, i) => `a${i}`) },
    ])
      expect({ bad, ok: ProjectFile.safeParse({ ...base, ...bad }).success }).toEqual({ bad, ok: false })
  })

  test('the project answers who merges: the key, else person for a host-local file and factory for a committed one', () => {
    expect(projectMerger({}, 'local')).toBe('person')
    expect(projectMerger({}, 'file')).toBe('factory')
    expect(projectMerger({}, 'defaults')).toBe('factory')
    expect(projectMerger({ merge: 'factory' }, 'local')).toBe('factory')
    expect(projectMerger({ merge: 'person' }, 'file')).toBe('person')
  })

  test('env is a map of one-line strings exported into a lead; a reserved name, a non-string, a long value and a bad name are refused by both schemas', () => {
    const validate = validator()
    const base = { apiVersion: 'factory/v2', name: 'lab' }
    expect(ProjectFile.parse({ ...base, env: { ORB_FORMAT: 'json' } }).env).toEqual({ ORB_FORMAT: 'json' })
    expect(ProjectFile.parse(base).env).toEqual({})
    expect(validate({ ...base, env: { ORB_FORMAT: 'json' } })).toBe(true)
    for (const env of [
      { FACTORY_TOKEN: 'x' },
      { CLAUDE_CONFIG_DIR: '/x' },
      { PATH: '/bin' },
      { DYLD_INSERT_LIBRARIES: 'x' },
      { ORB_FORMAT: 1 },
      { ORB_FORMAT: true },
      { ORB_FORMAT: 'a\nb' },
      { ORB_FORMAT: 'x'.repeat(501) },
      { '1ORB': 'x' },
      { 'ORB-FORMAT': 'x' },
      Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`V${i}`, 'x'])),
    ]) {
      expect({ env, zod: ProjectFile.safeParse({ ...base, env }).success }).toEqual({ env, zod: false })
    }
    // the schema an editor reads rejects the forms it can express (the reserved list lives in zod only)
    for (const env of [{ ORB_FORMAT: 1 }, { '1ORB': 'x' }]) {
      expect({ env, json: validate({ ...base, env }) }).toEqual({ env, json: false })
    }
  })

  test('a step declares its target, needs and whether it may leave the mini; no host is named in the file', () => {
    const parsed = ProjectFile.parse({
      apiVersion: 'factory/v2',
      name: 'lab',
      steps: { unit: { make: 'test', remote: true, carry: ['packages/x/dist'] }, lint: { make: 'lint' } },
    })
    expect(parsed.steps).toEqual({
      unit: { make: 'test', needs: [], remote: true, carry: ['packages/x/dist'] },
      // unset stays unset: the factory learns whether the step may leave the mini
      lint: { make: 'lint', needs: [], carry: [] },
    })
    expect(
      ProjectFile.parse({ apiVersion: 'factory/v2', name: 'lab', steps: { s: { remote: false } } }).steps.s?.remote,
    ).toBe(false)
    expect(ProjectFile.parse({ apiVersion: 'factory/v2', name: 'lab' }).steps).toEqual({})
  })

  test("basalt-ui's seven steps in the short form parse to the same steps as its file of 2026-12-24", () => {
    const image = 'tools/step-image/Dockerfile'
    const platforms = ['linux/amd64', 'linux/arm64']
    const lib = 'packages/basalt-ui/dist'
    const rows = [
      ['static', 'check-static', ['git'], [lib]],
      ['pack', 'check-pack', ['network'], [lib]],
      ['unit', 'test', ['browser', 'network'], [lib]],
      ['unit-fast', 'test-fast', ['browser', 'network', 'git'], [lib]],
      ['layout-fast', 'layout-fast', ['browser', 'network'], [lib, 'apps/playground/dist', 'apps/expression/dist']],
      [
        'quality-matrix',
        'quality-matrix',
        ['browser'],
        [lib, 'apps/playground/.basalt/sources.css', 'apps/expression/.basalt/sources.css'],
      ],
      [
        'astro-matrix',
        'astro-matrix',
        ['browser'],
        [lib, 'apps/playground-astro/dist', 'apps/playground-astro/dist-site'],
      ],
    ] as const
    const long = Object.fromEntries(
      rows.map(([name, make, needs, carry]) => [
        name,
        { make, needs, remote: true, dockerfile: image, platforms, carry },
      ]),
    )
    const short = Object.fromEntries(
      rows.map(([name, make, needs, carry]) => [
        name,
        {
          make,
          needs: needs.filter((need) => need === 'browser'),
          ...(needs.some((need) => need === 'network') && { network: true }),
          ...(needs.some((need) => need === 'git') && { git: true }),
          remote: true,
          carry,
        },
      ]),
    )
    const steps = (value: unknown) => ProjectFile.parse({ apiVersion: 'factory/v2', name: 'lab', steps: value }).steps
    expect(steps({ defaults: { image, platforms }, ...short })).toEqual(steps(long))
  })

  test("defaults fill only what a step leaves unset, and the new words are written as today's", () => {
    const parsed = ProjectFile.parse({
      apiVersion: 'factory/v2',
      name: 'lab',
      steps: {
        defaults: { image: 'a.Dockerfile', network: true, git: true, bun: '1.4.3' },
        own: { image: 'b.Dockerfile', network: false, needs: ['git'], bun: '1.5.0', writes: ['shots'] },
        sim: { where: 'mini', why: 'needs the simulator' },
      },
    })
    expect(parsed.steps).toEqual({
      own: { dockerfile: 'b.Dockerfile', needs: ['git'], bun: '1.5.0', returns: ['shots'], carry: [] },
      sim: { dockerfile: 'a.Dockerfile', needs: ['network', 'git'], bun: '1.4.3', remote: false, carry: [] },
    })
    const browser = { defaults: { image: 'a.Dockerfile' }, ui: { needs: ['browser'], remote: true } }
    expect(ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', steps: browser }).success).toBe(true)
  })

  test('steps.defaults `where: mini` holds every step that says nothing of where it runs, with its reason', () => {
    const { steps, stepDefaults } = ProjectFile.parse({
      apiVersion: 'factory/v2',
      name: 'lab',
      steps: {
        defaults: { where: 'mini', why: 'needs the NAS' },
        plain: {},
        own: { where: 'mini', why: 'needs the simulator' },
        away: { remote: true },
      },
    })
    expect(steps.plain?.remote).toBe(false)
    expect(steps.own?.remote).toBe(false)
    expect(steps.away?.remote).toBe(true)
    expect(stepDefaults).toEqual({ where: 'mini', why: 'needs the NAS' })
    const bare = { defaults: { where: 'mini' }, s: {} }
    expect(ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', steps: bare }).success).toBe(false)
  })

  test('where: mini without why, and an old word beside its new one, are refused with the line to write', () => {
    const refused = (step: unknown) =>
      ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', steps: { s: step } })
        .error?.issues.map((issue) => issue.message)
        .join('; ')
    expect(refused({ where: 'mini' })).toContain('write `why:')
    expect(refused({ why: 'x' })).toContain('write `where: mini`')
    expect(refused({ image: 'b', dockerfile: 'a' })).toContain('write `image: b`')
    expect(refused({ writes: ['a'], returns: ['a'] })).toContain('write `writes: [a]`')
    expect(refused({ network: true, needs: ['network'] })).toContain('write `network: true`')
    expect(refused({ git: true, needs: ['git'] })).toContain('write `git: true`')
    expect(refused({ where: 'mini', why: 'x', remote: false })).toContain('remove `remote`')
    expect(refused({ where: 'mini', why: 'x', needs: ['apple'] })).toContain('remove apple')
    expect(ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', steps: { 'a b': {} } }).success).toBe(false)
  })

  test('a step that needs what only the mini has cannot leave it, and a browser off the mini needs its own image', () => {
    const step = (value: unknown) =>
      ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', steps: { s: value } })
    for (const need of ['apple', 'mac', 'secrets', 'services']) {
      expect(step({ needs: [need], remote: true }).success).toBe(false)
      expect(step({ needs: [need] }).success).toBe(true)
    }
    expect(step({ needs: ['browser'], remote: true }).success).toBe(false)
    expect(step({ needs: ['browser'], remote: true, dockerfile: 'tests/step.Dockerfile' }).success).toBe(true)
    expect(step({ needs: ['git', 'network'], remote: true }).success).toBe(true)
    expect(step({ remote: true, carry: ['../outside'] }).success).toBe(false)
    expect(step({ runs: ['vps'] }).success).toBe(false)
  })

  test('a step returns only paths inside the worktree and never names a secret', () => {
    const step = (value: unknown) =>
      ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', steps: { s: value } })
    expect(step({}).data?.steps.s).not.toHaveProperty('returns')
    expect(step({}).data?.steps.s).not.toHaveProperty('vars')
    expect(step({ vars: ['STATES', 'UI_SWEEP'], returns: ['apps/room/ui-shots', 'a/b.png'] }).success).toBe(true)
    for (const name of ['NPM_TOKEN', 'db_password', 'API_KEY', 'Secret', 'CREDENTIALS', 'A-B', '1X', 'A=1'])
      expect({ name, ok: step({ vars: [name] }).success }).toEqual({ name, ok: false })
    for (const path of [
      '/tmp/x',
      '../x',
      'a/../x',
      '.git',
      'a/.GIT/hooks',
      '.',
      './a',
      'a/',
      'a b',
      'a/*',
      'node_modules/x',
    ])
      expect({ path, ok: step({ returns: [path] }).success }).toEqual({ path, ok: false })
  })

  test('a step stores no platforms unless the file names them', () => {
    const step = (value: unknown) =>
      ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', steps: { s: value } })
    // a release from before the key refuses a stored row that carries it, so an unnamed key stays unnamed
    expect(step({}).data?.steps.s).not.toHaveProperty('platforms')
    expect(step({ platforms: ['linux/arm64'] }).success).toBe(true)
    expect(step({ platforms: [] }).success).toBe(false)
    expect(step({ platforms: ['linux/amd64', 'linux/arm64'], dockerfile: 'step.Dockerfile' }).success).toBe(true)
  })

  describe('about', () => {
    const base = { apiVersion: 'factory/v2', name: 'lab' }
    const required = {
      title: 'Lab',
      line: 'Rolling zero-downtime Docker Compose deployments.',
      text: 'A small service on your own server. One binary, no config file.',
      state: 'live',
      group: 'product',
      topics: ['docker-compose', 'k8s'],
      uses: ['basalt-ui'],
      facts: ['One.', 'Two.', 'Three.'],
    }
    const figure = { label: 'users', url: 'https://example.com/api', path: 'data.0.user_count', floor: 1000 }
    const full = {
      ...required,
      parent: 'basalt-ui',
      site: 'https://example.com',
      docs: 'https://example.com/docs',
      packages: [{ registry: 'ghcr', name: 'ghcr.io/example/lab' }],
      figures: [figure],
      credit: 'apps/web/src/footer.tsx',
      private: true,
      show: true,
    }
    const chars = (length: number) => `${'x'.repeat(length - 1)}.`
    const many = (length: number) => Array.from({ length }, (_, i) => `t${i}`)

    test('a full record, one with the required keys only and every limit itself pass both schemas and the stored read', () => {
      const validate = validator()
      const limits = {
        ...full,
        title: 'x'.repeat(40),
        line: chars(100),
        text: chars(240),
        topics: ['x'.repeat(50), ...many(7)],
        facts: Array.from({ length: 5 }, () => chars(110)),
        figures: [figure, figure, { ...figure, path: 'count', floor: 1 }],
      }
      for (const record of [full, required, limits]) {
        expect(validate({ ...base, about: record })).toBe(true)
        const parsed = ProjectFile.parse({ ...base, about: record })
        expect(parsed.about).toEqual({ private: false, show: false, ...record } as never)
        expect(StoredProjectFile.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed)
      }
      // a release from before the key refuses a stored row that carries it, so a file without a record stores none
      expect(ProjectFile.parse(base)).not.toHaveProperty('about')
    })

    const refused: [why: string, change: Record<string, unknown>, path: string][] = [
      ['an unknown key', { image: 'docs/lab.png' }, ''],
      ['an empty title', { title: '' }, 'title'],
      ['a title of 41 characters', { title: 'x'.repeat(41) }, 'title'],
      ['a title of two lines', { title: 'a\nb' }, 'title'],
      ['a line of 101 characters', { line: chars(101) }, 'line'],
      ['a line with no full stop', { line: 'Rolling deployments' }, 'line'],
      ['a line of two lines', { line: 'Rolling.\nDeployments.' }, 'line'],
      ['a line that ends in a line break', { line: 'Rolling.\n' }, 'line'],
      ['a text of 241 characters', { text: chars(241) }, 'text'],
      ['a text with no full stop', { text: 'A small service' }, 'text'],
      ['a text of two lines', { text: 'A small service.\nOne binary.' }, 'text'],
      ['an unknown state', { state: 'dead' }, 'state'],
      ['an unknown group', { group: 'tool' }, 'group'],
      ['a parent that is no name', { parent: 'Basalt UI' }, 'parent'],
      ['a used project that is no name', { uses: ['Basalt UI'] }, 'uses.0'],
      ['a site that is no URL', { site: 'example.com' }, 'site'],
      ['a docs address that is no http URL', { docs: 'ftp://example.com' }, 'docs'],
      ['an unknown registry', { packages: [{ registry: 'cargo', name: 'lab' }] }, 'packages.0.registry'],
      ['a package with no name', { packages: [{ registry: 'npm', name: '' }] }, 'packages.0.name'],
      ['nine topics', { topics: many(9) }, 'topics'],
      ['a topic with a space', { topics: ['docker compose'] }, 'topics.0'],
      ['a topic with a capital', { topics: ['Docker'] }, 'topics.0'],
      ['a topic of 51 characters', { topics: ['x'.repeat(51)] }, 'topics.0'],
      ['a topic named twice', { topics: ['docker', 'docker'] }, 'topics'],
      ['two facts', { facts: ['One.', 'Two.'] }, 'facts'],
      ['six facts', { facts: many(6) }, 'facts'],
      ['a fact of 111 characters', { facts: ['One.', 'Two.', chars(111)] }, 'facts.2'],
      ['four figures', { figures: [figure, figure, figure, figure] }, 'figures'],
      ['a figure url that is no URL', { figures: [{ ...figure, url: '/api' }] }, 'figures.0.url'],
      ['a figure path that is no dotted keys', { figures: [{ ...figure, path: 'data[0].count' }] }, 'figures.0.path'],
      ['a figure path with an empty key', { figures: [{ ...figure, path: 'data..count' }] }, 'figures.0.path'],
      ['a floor below 1', { figures: [{ ...figure, floor: 0 }] }, 'figures.0.floor'],
      ['a credit outside the repo', { credit: '../site/footer.tsx' }, 'credit'],
      ...['parent', 'site', 'docs', 'packages', 'figures', 'credit', 'private', 'show'].map(
        (key): [string, Record<string, unknown>, string] => [`null for ${key}`, { [key]: null }, key],
      ),
      ...Object.keys(required).map((key): [string, Record<string, unknown>, string] => [
        `no ${key}`,
        { [key]: undefined },
        key,
      ]),
    ]
    test.each(refused)('both refuse %s', (_why, change, path) => {
      const file = { ...base, about: { ...full, ...change } }
      expect(validator()(JSON.parse(JSON.stringify(file)))).toBe(false)
      expect(ProjectFile.safeParse(file).error?.issues.map((issue) => issue.path.join('.'))).toEqual([
        path === '' ? 'about' : `about.${path}`,
      ])
    })

    test('the parser refuses a record that names its own project, and one beside work: true', () => {
      const paths = (file: object) => ProjectFile.safeParse(file).error?.issues.map((issue) => issue.path.join('.'))
      expect(paths({ ...base, about: { ...full, parent: 'lab' } })).toEqual(['about.parent'])
      expect(paths({ ...base, about: { ...full, uses: ['basalt-ui', 'lab'] } })).toEqual(['about.uses.1'])
      expect(paths({ ...base, work: true, about: full })).toEqual(['about'])
      expect(ProjectFile.safeParse({ ...base, work: false, about: full }).success).toBe(true)
    })
  })

  test('a row stored while signals was loose still reads back, its kuma and hyperdx dropped', () => {
    const row = {
      ...ProjectFile.parse({ apiVersion: 'factory/v2', name: 'lab' }),
      signals: { kuma: ['web'], hyperdx: {} },
    }
    expect(StoredProjectFile.parse(row).signals).toEqual({})
  })
})

test('a step that sets network to false keeps it through a stored read under steps.defaults', () => {
  const parsed = ProjectFile.parse({
    apiVersion: 'factory/v2',
    name: 'lab',
    steps: {
      defaults: { image: 'tools/step-image/Dockerfile', network: true },
      lint: { make: 'lint', network: false },
    },
  })
  expect(parsed.steps.lint?.needs).toEqual([])
  expect(StoredProjectFile.parse(JSON.parse(JSON.stringify(parsed))).steps.lint?.needs).toEqual([])
})

test('steps.defaults is read beside the steps, and a stored project keeps it', () => {
  const parsed = ProjectFile.parse({
    apiVersion: 'factory/v2',
    name: 'lab',
    steps: { defaults: { image: 'tools/step-image/Dockerfile' }, unit: { make: 'test' } },
  })
  expect(Object.keys(parsed.steps)).toEqual(['unit'])
  expect(parsed.stepDefaults?.image).toBe('tools/step-image/Dockerfile')
  expect(StoredProjectFile.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed)
  expect(ProjectFile.parse({ apiVersion: 'factory/v2', name: 'lab' }).stepDefaults).toBeUndefined()
})
