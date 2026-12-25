import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { HYGIENE_DEFAULTS } from '@software-factory/contract'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import { foldDependencies } from '../../src/domains/hygiene/dependency-refresh.ts'
import type { ProbeRun } from '../../src/domains/hygiene/hygiene-model.ts'
import {
  actionUses,
  cargoDependencies,
  depsProbe as probeWithDates,
  dockerImages,
  gap,
  lowerBound,
  type Lookup,
  newestRelease,
  newestSameShape,
  pythonDependencies,
  swiftPackages,
} from '../../src/adapters/hygiene/probes/deps.ts'

/** No registry is asked for a publish date: the plan's cooldown has its own tests. */
const depsProbe = (tools: Parameters<typeof probeWithDates>[0], dir: string, lookup: Lookup) =>
  probeWithDates(tools, dir, lookup, async () => undefined)

let base: string
let counter = 0

function repo(files: Record<string, string>): string {
  const dir = join(base, `repo-${++counter}`)
  mkdirSync(dir, { recursive: true })
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'T',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 'T',
        GIT_COMMITTER_EMAIL: 't@example.com',
      },
    })
    if (r.exitCode !== 0) throw new Error(r.stderr.toString())
  }
  git('init', '-q', '-b', 'master')
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  git('add', '-A')
  git('commit', '-q', '-m', 'c')
  return dir
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'hygiene-deps-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('parsers', () => {
  test('lowerBound', () => {
    expect(lowerBound('^1.2')).toBe('1.2')
    expect(lowerBound('1.2.3')).toBe('1.2.3')
    expect(lowerBound('>=1.2,<2')).toBe('1.2')
    expect(lowerBound('~=1.2')).toBe('1.2')
    expect(lowerBound('==v3.0')).toBe('3.0')
    expect(lowerBound('<2')).toBeUndefined()
    expect(lowerBound('*')).toBeUndefined()
  })

  test('cargo', () => {
    const toml = `[package]\nname = "x"\n[dependencies]\nserde = "1.0"\ntokio = { version = "1.30", features = ["full"] }\nlocal = { path = "../local", version = "0.1" }\ng = { git = "https://example.com/g.git" }\nrenamed = { package = "real", version = "^2" }\n[dev-dependencies]\ncriterion = ">=0.5, <1"\n[target.'cfg(unix)'.dependencies]\nlibc = "0.2"\n`
    expect(cargoDependencies(toml)).toEqual([
      { name: 'serde', current: '1.0' },
      { name: 'tokio', current: '1.30' },
      { name: 'real', current: '2' },
      { name: 'criterion', current: '0.5', dev: true },
      { name: 'libc', current: '0.2' },
    ])
    expect(cargoDependencies('not = [toml')).toEqual([])
  })

  test('python: dependency groups, Poetry groups and development requirements files are dev', () => {
    const toml = `[project]\ndependencies = ["requests>=2.30"]\n[dependency-groups]\ndev = ["pytest>=8.0"]\n[tool.poetry.group.lint.dependencies]\nruff = "^0.5"\n`
    expect(pythonDependencies(toml)).toEqual([
      { name: 'requests', current: '2.30' },
      { name: 'pytest', current: '8.0', dev: true },
      { name: 'ruff', current: '0.5', dev: true },
    ])
    expect(pythonDependencies('pytest>=8\n', 'requirements-dev.txt')).toEqual([
      { name: 'pytest', current: '8', dev: true },
    ])
    expect(pythonDependencies('flask>=2\n', 'requirements.txt')).toEqual([{ name: 'flask', current: '2' }])
  })

  test('python', () => {
    const toml = `[project]\nname = "x"\ndependencies = ["requests>=2.30", "httpx[http2]~=0.24; python_version>'3.8'", "bare", "pkg @ https://example.com/p.zip"]\n[project.optional-dependencies]\ndev = ["pytest==8.0.0"]\n[tool.poetry.dependencies]\npython = "^3.11"\nflask = "^2.0"\n`
    expect(pythonDependencies(toml)).toEqual([
      { name: 'requests', current: '2.30' },
      { name: 'httpx', current: '0.24' },
      { name: 'pytest', current: '8.0.0' },
      { name: 'flask', current: '2.0' },
    ])
    expect(pythonDependencies('# c\nrequests==2.31.0\n-r other.txt\nfoo>=1 # note\nbar\n', 'requirements.txt')).toEqual(
      [
        { name: 'requests', current: '2.31.0' },
        { name: 'foo', current: '1' },
      ],
    )
  })

  test('swift', () => {
    const text = `dependencies: [\n.package(url: "https://github.com/a/b.git", from: "1.2.0"),\n.package(url: "https://github.com/c/d", .upToNextMinor(from: "0.5.1")),\n.package(url: "https://github.com/e/f", exact: "2.0.0"),\n.package(url: "https://github.com/g/h", "3.0.0"..<"4.0.0"),\n.package(path: "../local"),\n]`
    expect(swiftPackages(text).map((d) => `${d.name} ${d.current}`)).toEqual([
      'https://github.com/a/b.git 1.2.0',
      'https://github.com/c/d 0.5.1',
      'https://github.com/e/f 2.0.0',
      'https://github.com/g/h 3.0.0',
    ])
  })

  test('docker', () => {
    const dockerfile = `FROM --platform=linux/amd64 postgres:15-alpine AS build\nFROM build AS test\nFROM scratch\nFROM alpine\nFROM busybox:latest\nFROM debian@sha256:abc\nFROM ghcr.io/o/i:1.2.3\nFROM base:\${V}\nFROM python:3.12-slim@sha256:abc\n`
    expect(dockerImages(dockerfile)).toEqual([
      { name: 'postgres', current: '15-alpine' },
      { name: 'ghcr.io/o/i', current: '1.2.3' },
      { name: 'python', current: '3.12-slim' },
    ])
    expect(dockerImages('services:\n  a:\n    image: "postgres:16"\n  b:\n    image: redis\n', 'compose.yaml')).toEqual(
      [{ name: 'postgres', current: '16' }],
    )
  })

  test('actions', () => {
    const text = `steps:\n  - uses: actions/checkout@v4\n  - uses: actions/cache/restore@v3.2.1 # c\n  - uses: a/b@main\n  - uses: c/d@${'a'.repeat(40)}\n  - uses: ./local\n`
    expect(actionUses(text)).toEqual([
      { name: 'actions/checkout', current: '4' },
      { name: 'actions/cache', current: '3.2.1' },
    ])
  })

  test('actions: a commit pin is read at the version its comment states', () => {
    const sha = 'a'.repeat(40)
    const text = `  - uses: a/b@${sha} # v1.2.3\n  - uses: c/d/sub@${sha} # 2.0 pinned\n  - uses: e/f@${sha} # 3 retries\n`
    expect(actionUses(text)).toEqual([
      { name: 'a/b', current: '1.2.3' },
      { name: 'c/d', current: '2.0', imprecise: true },
    ])
  })

  test('gap judges down to the precision of current', () => {
    expect(gap('4', '5.1.0')).toBe('major')
    expect(gap('4', '4.9.9')).toBeUndefined()
    expect(gap('1.2', '1.3.0')).toBe('minor')
    expect(gap('1.2.3', '1.2.9')).toBeUndefined()
    expect(gap('2.0', '1.9')).toBeUndefined()
  })

  test('newest release and shape', () => {
    expect(newestRelease(['v1.2.0', 'v1.10.0', 'v2.0.0-rc1', 'latest', 'v1.9'])).toBe('1.10.0')
    expect(newestSameShape('20-alpine', ['22-alpine', '22', '24-slim', '23.1-alpine', '23-alpine'])).toBe('23-alpine')
    expect(newestSameShape('latest', ['1'])).toBeUndefined()
  })

  test('a bare tag with no patch tag under it is a pre-release line, not an upgrade', () => {
    // valkey: 9.2 holds a release candidate; only 9.2.0-rc2 exists below it
    expect(newestSameShape('9.1', ['9.2', '9.2.0-rc2', '9.1', '9.1.3', '9.0.3', '9.0'])).toBe('9.1')
    expect(newestSameShape('9.1', ['9.2', '9.2.0', '9.1.3'])).toBe('9.2')
    // an image with no patch tags at all keeps its newest tag
    expect(newestSameShape('22.04', ['24.04', '22.04', '20.04'])).toBe('24.04')
  })

  test('a version prefix is kept and does not make a major of a minor line', () => {
    expect(newestSameShape('v3.7', ['v3.7', 'v3.7.19', 'v3.6', 'v3.6.2', '3.7'])).toBe('v3.7')
    expect(gap('v3.7', 'v3.7')).toBeUndefined()
    expect(gap('v3.7', 'v3.8')).toBe('minor')
    expect(gap('v3.7', 'v4.0')).toBe('major')
  })
})

describe('depsProbe', () => {
  const lookup =
    (table: Record<string, string | undefined>, fail: string[] = []): Lookup =>
    async ({ ecosystem, name }) => {
      if (fail.includes(name)) throw new Error('down')
      return table[`${ecosystem}:${name}`]
    }

  test('red: each ecosystem is its own finding, major first, patch ignored', async () => {
    const dir = repo({
      'Cargo.toml': '[dependencies]\nserde = "1.0"\nrand = "0.8"\nlog = "0.4.1"\nfoo = "1.0"\n',
      'pyproject.toml': '[project]\ndependencies = ["requests>=2.0"]\n',
      '.github/workflows/ci.yml': 'jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v3\n',
      Dockerfile: 'FROM postgres:15-alpine\n',
    })
    const out = await depsProbe(
      defaultTools(),
      dir,
      lookup(
        {
          'cargo:serde': '1.0.229',
          'cargo:rand': '0.9.2',
          'cargo:log': '0.4.9',
          'python:requests': '3.0.0',
          'actions:actions/checkout': '5.0.0',
          'docker:postgres': '17-alpine',
        },
        ['foo'],
      ),
    )
    expect(out.outcome).toBe('found')
    expect(out.findings.map((f) => f.key).sort()).toEqual(['deps:actions', 'deps:cargo', 'deps:docker', 'deps:python'])
    const cargo = out.findings.find((f) => f.key === 'deps:cargo')
    expect(cargo?.lines).toEqual(['rand 0.8 -> 0.9.2 (minor)'])
    expect(cargo?.rows).toMatchObject([{ ecosystem: 'cargo', name: 'rand', size: 'minor', dev: false }])
    // a workflow's actions run in CI, never in the product: they are tooling
    expect(out.findings.find((f) => f.key === 'deps:actions')?.rows?.map((row) => row.dev)).toEqual([true])
    expect(out.findings.find((f) => f.key === 'deps:docker')?.rows?.map((row) => row.dev)).toEqual([false])
    expect(out.detail).toContain('1 not looked up')
    expect(out.findings.find((f) => f.key === 'deps:docker')?.lines).toEqual([
      'postgres 15-alpine -> 17-alpine (major)',
    ])
  })

  test('a row carries the day its latest version was published, for the refresh to plan the cooldown', async () => {
    const dir = repo({ 'compose.yaml': 'services:\n  db:\n    image: mariadb:11.4\n' })
    const out = await probeWithDates(
      defaultTools(),
      dir,
      lookup({ 'docker:mariadb': '13.0' }),
      async ({ ecosystem, version }) =>
        ecosystem === 'docker' && version === '13.0' ? new Date('2026-11-12') : undefined,
    )
    expect(out.findings[0]?.rows).toMatchObject([
      { name: 'mariadb', latest: '13.0', size: 'major', releasedAt: new Date('2026-11-12') },
    ])
  })

  test('a found run with a look-up that failed leaves the key unjudged: it is no green verdict', async () => {
    const dir = repo({ 'Cargo.toml': '[dependencies]\nserde = "1.0"\nrand = "0.8"\n' })
    const out = await depsProbe(defaultTools(), dir, lookup({ 'cargo:serde': '2.0.0' }, ['rand']))
    expect(out.outcome).toBe('found')
    expect(out.unjudged).toEqual(['deps'])
  })

  test('a commit pin with an old comment is a row from that version, a bare one is counted and judged', async () => {
    const uses = (lines: string): Record<string, string> => ({
      '.github/workflows/ci.yml': `jobs:\n  a:\n    steps:\n${lines}`,
    })
    const pin = (name: string, comment = ''): string => `      - uses: ${name}@${'a'.repeat(40)}${comment}\n`
    const table = lookup({ 'actions:a/b': '2.1.0', 'actions:c/d': '1.0.0' })
    const behind = await depsProbe(defaultTools(), repo(uses(pin('a/b', ' # v1.0.0'))), table)
    expect(behind.findings[0]?.rows).toMatchObject([{ name: 'a/b', current: '1.0.0', latest: '2.1.0' }])
    const current = await depsProbe(defaultTools(), repo(uses(pin('a/b') + pin('c/d', ' # v1.0.0'))), table)
    expect(current.outcome).toBe('clean')
    expect(current.unjudged).toBeUndefined()
    expect(current.detail).toContain('1 commit pin without a version comment')
    const bare = await depsProbe(defaultTools(), repo(uses(pin('a/b'))), table)
    expect(bare.outcome).toBe('clean')
    expect(bare.unjudged).toBeUndefined()
  })

  test('a commit pin whose comment states only a major is a row at the newest release; a tag or a full comment is not', async () => {
    const sha = 'a'.repeat(40)
    const table = lookup({ 'actions:a/b': '1.9.0' })
    const run = (lines: string) =>
      depsProbe(defaultTools(), repo({ '.github/workflows/ci.yml': `jobs:\n  a:\n    steps:\n${lines}` }), table)
    const behind = await run(`      - uses: a/b@${sha} # v1\n`)
    expect(behind.findings[0]?.rows).toMatchObject([{ name: 'a/b', current: '1', latest: '1.9.0', size: 'minor' }])
    expect((await run('      - uses: a/b@v1\n')).outcome).toBe('clean')
    expect((await run(`      - uses: a/b@${sha} # v1.9.0\n`)).outcome).toBe('clean')
    // a tag and a commit of one action stay two entries: the commit's mark is not merged away
    const both = await run(`      - uses: a/b@v1\n      - uses: a/b@${sha} # v1\n`)
    expect(both.findings[0]?.rows).toMatchObject([{ name: 'a/b', current: '1', latest: '1.9.0' }])
  })

  test('green', async () => {
    const dir = repo({ 'Cargo.toml': '[dependencies]\nserde = "1.0"\n' })
    expect((await depsProbe(defaultTools(), dir, lookup({ 'cargo:serde': '1.0.229' }))).outcome).toBe('clean')
  })

  test('an image a compose service builds itself is not looked up, the same image pulled is', async () => {
    const compose = (build: string) =>
      `services:\n  agent:\n${build}    image: host-agent:1.2.3\n  again:\n    image: host-agent:1.2.3\n  db:\n    image: postgres:16\n`
    const hub = lookup({ 'docker:postgres': '16' }, ['host-agent'])
    const built = await depsProbe(defaultTools(), repo({ 'compose.yaml': compose('    build: .\n') }), hub)
    expect(built.outcome).toBe('clean')
    expect(built.unjudged).toBeUndefined()
    const pulled = await depsProbe(defaultTools(), repo({ 'compose.yaml': compose('') }), hub)
    expect(pulled.detail).toContain('1 not looked up')
    expect(pulled.unjudged).toEqual(['deps'])
  })

  test('a look-up that failed leaves its key unjudged, a green one does not', async () => {
    const dir = repo({
      'Cargo.toml': '[dependencies]\nserde = "1.0"\nrand = "0.8"\n',
      Dockerfile: 'FROM postgres:15-alpine\n',
    })
    const partial = await depsProbe(
      defaultTools(),
      dir,
      lookup({ 'cargo:serde': '1.0.229', 'docker:postgres': '15-alpine' }, ['rand']),
    )
    expect(partial.outcome).toBe('clean')
    expect(partial.unjudged).toEqual(['deps'])
    const whole = await depsProbe(
      defaultTools(),
      dir,
      lookup({ 'cargo:serde': '1.0.229', 'cargo:rand': '0.8.5', 'docker:postgres': '15-alpine' }),
    )
    expect(whole.outcome).toBe('clean')
    expect(whole.unjudged).toBeUndefined()
  })

  test('an image Docker Hub cannot judge is left out and counted: it leaves no key unjudged', async () => {
    const dir = repo({
      Dockerfile:
        'FROM postgres:15-alpine\nFROM mcr.microsoft.com/playwright:v1.65.2-noble\nFROM nginx:stable-alpine\n',
    })
    const out = await depsProbe(defaultTools(), dir, lookup({ 'docker:postgres': '15-alpine' }))
    expect(out.outcome).toBe('clean')
    expect(out.unjudged).toBeUndefined()
    expect(out.detail).toContain('2 not judged')
    expect(out.detail).not.toContain('not looked up')
    const down = await depsProbe(defaultTools(), dir, lookup({}, ['postgres']))
    expect(down.outcome).toBe('failed')
  })

  test('a frozen record under docs/evidence is not read, a package file elsewhere is', async () => {
    const dir = repo({
      'core/Cargo.toml': '[dependencies]\nserde = "1.0"\n',
      'docs/evidence/proto/Cargo.toml': '[dependencies]\nrand = "0.8"\n',
      'docs/evidence/proto/requirements.txt': 'requests==2.0\n',
      'docs/evidence/proto/Dockerfile': 'FROM postgres:15-alpine\n',
    })
    const out = await depsProbe(defaultTools(), dir, lookup({ 'cargo:serde': '2.0.0', 'cargo:rand': '0.9.0' }))
    expect(out.findings.map((f) => f.key)).toEqual(['deps:cargo'])
    expect(out.findings[0]?.lines).toEqual(['serde 1.0 -> 2.0.0 (major)'])
  })

  test('skip: no package file', async () => {
    const out = await depsProbe(defaultTools(), repo({ 'a.txt': 'x' }), lookup({}))
    expect(out).toMatchObject({ outcome: 'skipped', detail: 'no package file' })
  })

  test('failed only when every look-up failed; a broken package file is no crash', async () => {
    const dir = repo({ 'Cargo.toml': '[dependencies]\nserde = "1.0"\nrand = "0.8"\n', 'pyproject.toml': '= broken [' })
    const out = await depsProbe(defaultTools(), dir, lookup({}, ['serde', 'rand']))
    expect(out.outcome).toBe('failed')
    expect(out.detail).toContain('2 not looked up')
  })
})

describe('runtime pins', () => {
  const NOW = new Date('2026-12-09T12:00:00Z')
  const runtimeLookup: Lookup = async ({ ecosystem, name, current }) => {
    if (ecosystem !== 'runtime') return undefined
    return name === 'bun'
      ? '1.4.5'
      : current.startsWith('20') || current.startsWith('25') || current === ''
        ? '24.2.0'
        : '22.12.0'
  }
  const released = async ({ ecosystem, version }: { ecosystem: string; version: string }) =>
    ecosystem === 'runtime' && version.startsWith('1.4.5') ? new Date('2026-11-19') : undefined
  const probe = (dir: string, lookup: Lookup = runtimeLookup) => probeWithDates(defaultTools(), dir, lookup, released)

  const fixture = () =>
    repo({
      'package.json': JSON.stringify({ name: 'x', packageManager: 'bun@1.4.3' }),
      'bun.lock': '{"lockfileVersion":1,"workspaces":{"":{"name":"x"}},"packages":{}}',
      '.bun-version': '1.4.2\n',
      '.github/workflows/ci.yml':
        'jobs:\n  a:\n    steps:\n      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: 1.4.2\n',
      'compose.yaml': 'services:\n  a:\n    image: oven/bun:1.4.4\n',
      Dockerfile: 'FROM oven/bun:1-alpine\n',
    })

  test('one finding lists every pin of Bun with its file, the floating tag with the exact pin to use', async () => {
    const out = await probe(fixture())
    const runtime = out.findings.find((f) => f.key === 'deps:runtime')
    expect(out.findings.map((f) => f.key)).toEqual(['deps:runtime'])
    expect(runtime?.lines).toEqual([
      'bun 1.4.2 -> 1.4.5 (patch), in .bun-version',
      'bun 1.4.2 -> 1.4.5 (patch), in .github/workflows/ci.yml: bun-version',
      'bun 1.4.4 -> 1.4.5 (patch), in compose.yaml: oven/bun',
      'bun 1-alpine -> 1.4.5-alpine (patch), in Dockerfile: oven/bun, a tag that moves',
      'bun 1.4.3 -> 1.4.5 (patch), in package.json: packageManager',
    ])
    expect(runtime?.rows?.every((row) => row.ecosystem === 'runtime' && !row.dev && row.releasedAt)).toBe(true)
    expect(out.detail).toContain('Runtime pins, 5 behind (bun x5)')
  })

  test('the refresh plans all five pins as one batch once the bar is met; the compose image is no Docker row', async () => {
    const out = await probe(fixture())
    const bar = { ...HYGIENE_DEFAULTS.deps, behindRows: 5 }
    const run = { probe: 'deps' as const, outcome: out.outcome, detail: out.detail } as ProbeRun
    const folded = foldDependencies({ findings: out.findings, runs: [run], thresholds: bar, now: NOW })
    expect(folded.findings).toHaveLength(1)
    const [deps] = folded.findings
    expect(deps?.key).toBe('deps')
    expect(deps?.count).toBe(5)
    const plan = (deps?.plan ?? []).join('\n')
    expect(plan).toContain('## Runtime pins (')
    expect(plan).toContain('Batch 1 (bun; every pin of the runtime in this repo moves in one commit):')
    expect(plan.match(/^ {2}bun /gm)).toHaveLength(5)
    expect(plan).toContain(
      'bun 1-alpine -> 1.4.5-alpine (patch), in Dockerfile: oven/bun, a tag that moves: pin it exactly at 1.4.5-alpine',
    )
    expect(plan).not.toContain('## Docker')
    // under the default bar five patches are not enough: nothing is filed, the run names the pins
    const below = foldDependencies({ findings: out.findings, runs: [run], thresholds: HYGIENE_DEFAULTS.deps, now: NOW })
    expect(below.findings).toEqual([])
    expect(below.runs[0]?.detail).toContain('below the bar, not filed: 5 of 10 behind (5 runtime)')
    expect(below.runs[0]?.detail).toContain('bun x5')
  })

  test('a Node pin behind its own line is a minor; one on an end-of-life line is a major and files alone', async () => {
    const dir = repo({
      '.nvmrc': '20.1.0\n',
      '.github/workflows/ci.yml': 'steps:\n  - uses: actions/setup-node@v4\n    with:\n      node-version: 22.11.0\n',
    })
    const out = await probe(dir)
    expect(out.findings[0]?.lines).toEqual([
      'node 22.11.0 -> 22.12.0 (minor), in .github/workflows/ci.yml: node-version',
      'node 20.1.0 -> 24.2.0 (major), in .nvmrc',
    ])
    const run = { probe: 'deps' as const, outcome: out.outcome, detail: out.detail } as ProbeRun
    const folded = foldDependencies({
      findings: out.findings,
      runs: [run],
      thresholds: HYGIENE_DEFAULTS.deps,
      now: NOW,
    })
    expect(folded.findings[0]?.lines[0]).toBe('Why filed: 1 runtime major behind (node)')
  })

  test('a pin on a line newer than the judged release is no row, floating or exact', async () => {
    const newer = repo({ '.nvmrc': '25\n', Dockerfile: 'FROM node:25.1.0-slim\nFROM node:25-alpine\n' })
    expect((await probe(newer)).outcome).toBe('clean')
  })

  test('pins at the newest version are clean; a floating pin is always a row', async () => {
    const exact = repo({ '.bun-version': '1.4.5\n' })
    expect((await probe(exact)).outcome).toBe('clean')
    const floating = repo({ '.bun-version': '1.4\n' })
    const out = await probe(floating)
    expect(out.findings[0]?.rows).toMatchObject([{ name: 'bun', current: '1.4', latest: '1.4.5', floating: true }])
  })

  test('a look-up that fails is unjudged, not green; one that works for some pins judges those', async () => {
    const dir = repo({ '.bun-version': '1.4.2\n', '.nvmrc': '22.1.0\n' })
    const partial = await probe(dir, async ({ name }) => (name === 'bun' ? '1.4.5' : Promise.reject(new Error('down'))))
    expect(partial.outcome).toBe('found')
    expect(partial.unjudged).toEqual(['deps'])
    expect((await probe(dir, async () => undefined)).outcome).toBe('failed')
  })
})
