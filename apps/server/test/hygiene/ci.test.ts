import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import type { PrivacyLookup } from '../../src/adapters/github/privacy.ts'
import { ciProbe, pinBreach, runnerBreach, runsMake } from '../../src/adapters/hygiene/probes/ci.ts'
import { githubRepoOf } from '../../src/adapters/hygiene/probes/github-repo.ts'
import { batchSignalText, probeSection } from '../../src/domains/hygiene/hygiene.ts'

let base: string
let counter = 0

function git(cwd: string, args: string[]): void {
  const result = Bun.spawnSync(['git', ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'T',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 'T',
      GIT_COMMITTER_EMAIL: 't@example.com',
    },
  })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
}

function repo(
  files: Record<string, string>,
  origin: string | undefined = 'https://github.com/owner-a/repo-a.git',
): string {
  const dir = join(base, `repo-${++counter}`)
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'master'])
  if (origin) git(dir, ['remote', 'add', 'origin', origin])
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'c'])
  return dir
}

const workflow = (runsOn: string, steps: string): string =>
  `name: ci\non: push\njobs:\n  build:\n    runs-on: ${runsOn}\n    timeout-minutes: 5\n    steps:\n${steps}`

const CALLER = (inputs: string): string =>
  `name: ci\non: push\njobs:\n  check:\n    uses: jkrumm/basalt-server/.github/workflows/check.yml@${'b'.repeat(40)}\n${inputs}`

const GOOD = `      - uses: actions/checkout@v4\n      - run: make check\n`
const priv: PrivacyLookup = async () => true
const pub: PrivacyLookup = async () => false
const unknown: PrivacyLookup = async () => undefined

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'hygiene-ci-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('rules', () => {
  test('the runner by privacy', () => {
    expect(runnerBreach(['self-hosted', 'vps'], true)).toBeUndefined()
    expect(runnerBreach('ubuntu-latest', true)).toContain('[self-hosted, vps]')
    expect(runnerBreach('ubuntu-latest', false)).toBeUndefined()
    expect(runnerBreach(['self-hosted', 'vps'], false)).toContain('public repo')
    expect(runnerBreach(['$', '{{ matrix.os }}'].join(''), true)).toBeUndefined()
    expect(runnerBreach({ group: 'g', labels: ['macos-14'] }, true)).toContain('macos-14')
  })

  test('pins', () => {
    for (const ok of ['actions/checkout@v4', 'a/b@v4.2.1', `a/b/sub@${'a'.repeat(40)}`, './local', 'docker://alpine:3'])
      expect(pinBreach(ok)).toBeUndefined()
    for (const bad of ['a/b@main', 'a/b@master', 'a/b@latest', 'a/b']) expect(pinBreach(bad)).toBeDefined()
  })

  test('a privileged job pins a third-party action by commit', () => {
    const sha = 'a'.repeat(40)
    expect(pinBreach('a/b@v4', 'reads a secret')).toContain('reads a secret')
    for (const ok of [
      `a/b@${sha}`,
      'actions/checkout@v4',
      'github/codeql-action/init@v3',
      './local',
      'docker://alpine:3',
    ])
      expect(pinBreach(ok, 'reads a secret')).toBeUndefined()
  })

  test('make target is a whole word', () => {
    expect(runsMake('make check', 'check')).toBe(true)
    expect(runsMake('make -C app check', 'check')).toBe(true)
    expect(runsMake('echo hi && make check\n', 'check')).toBe(true)
    expect(runsMake('make check-fast', 'check')).toBe(false)
  })

  test('github remotes', () => {
    expect(githubRepoOf('git@github.com:o/r.git')).toEqual({ owner: 'o', repo: 'r' })
    expect(githubRepoOf('https://github.com/o/r')).toEqual({ owner: 'o', repo: 'r' })
    expect(githubRepoOf('https://gitlab.example.com/o/r.git')).toBeUndefined()
  })
})

describe('ciProbe', () => {
  const run = (dir: string, privacy = priv) => ciProbe(defaultTools(), dir, privacy)

  test('red: hosted runner on a private repo and a branch pin, one finding per workflow', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': workflow(
        'ubuntu-latest',
        `      - uses: actions/checkout@main\n      - run: make check\n`,
      ),
    })
    const out = await run(dir)
    expect(out.outcome).toBe('found')
    expect(out.findings).toHaveLength(1)
    const [f] = out.findings
    expect(f?.key).toBe('ci:.github/workflows/ci.yml')
    expect(f?.title).toBe("Hygiene: CI workflow .github/workflows/ci.yml breaks the repo's rules")
    expect(f?.lines.join('\n')).toContain('[self-hosted, vps]')
    expect(f?.lines.join('\n')).toContain('actions/checkout@main')
  })

  test('red: a self-hosted runner in a public repo', async () => {
    const dir = repo({ '.github/workflows/ci.yml': workflow('[self-hosted, vps]', GOOD) })
    const out = await run(dir, pub)
    expect(out.findings[0]?.lines.join('\n')).toContain('public repo')
  })

  test('red: the gate target is not run', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': workflow(
        '[self-hosted, vps]',
        `      - uses: actions/checkout@v4\n      - run: make check-fast\n`,
      ),
      'project.yaml': 'checks:\n  fast: make check-fast\n  full: make check\n  ci: true\n',
    })
    const out = await run(dir)
    expect(out.findings.map((f) => f.key)).toEqual(['ci:gate'])
  })

  describe('a gate split into lane jobs', () => {
    const MAKEFILE = [
      '.PHONY: check check-full check-js check-go e2e image-smoke',
      'check: check-js check-go ## the local gate',
      '',
      'check-full: check image-smoke e2e ## everything',
      '',
      'check-js: ## lane js',
      '\tbun test',
      'check-go:',
      '\tgo test ./...',
      'e2e:',
      '\tbun run e2e',
      'image-smoke: image',
      '\tdocker run image',
      '',
    ].join('\n')
    const PROJECT = 'checks:\n  fast: make check\n  full: make check-full\n  ci: true\n'
    const lane = (...targets: string[]): string =>
      workflow('[self-hosted, vps]', targets.map((target) => `      - run: make ${target}\n`).join(''))

    test('green: every part of the full target runs in some step', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js', 'check-go', 'image-smoke', 'e2e'),
        Makefile: MAKEFILE,
        'project.yaml': PROJECT,
      })
      expect((await run(dir)).outcome).toBe('clean')
    })

    test('red: names the part no step runs', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js', 'check-go', 'e2e'),
        Makefile: MAKEFILE,
        'project.yaml': PROJECT,
      })
      const out = await run(dir)
      expect(out.findings.map((f) => f.key)).toEqual(['ci:gate'])
      expect(out.findings[0]?.lines.join('\n')).toContain('not run: `make image-smoke`')
      expect(out.findings[0]?.lines.join('\n')).not.toContain('make e2e')
    })

    test('red: a target with a recipe is not judged by its prerequisites', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js', 'check-go', 'e2e', 'image'),
        Makefile: MAKEFILE,
        'project.yaml': PROJECT,
      })
      expect((await run(dir)).findings[0]?.lines.join('\n')).toContain('not run: `make image-smoke`')
    })

    test('unjudged: the full target comes from an include', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js'),
        Makefile: 'include mk/checks.mk\n',
        'project.yaml': PROJECT,
      })
      const out = await run(dir)
      expect(out.findings).toEqual([])
      expect(out.unjudged).toContain('ci:gate')
    })

    test('unjudged: a sinclude may define the full target', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js'),
        Makefile: 'sinclude mk/checks.mk\n',
        'project.yaml': PROJECT,
      })
      const out = await run(dir)
      expect(out.findings).toEqual([])
      expect(out.unjudged).toContain('ci:gate')
    })

    test('unjudged: a prerequisite written as a variable', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js'),
        Makefile: 'check-full: $(LANES) check-js\n',
        'project.yaml': PROJECT,
      })
      const out = await run(dir)
      expect(out.findings).toEqual([])
      expect(out.unjudged).toContain('ci:gate')
    })

    test('unjudged: a function call in the prerequisites is one unknown part, never a word of it', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js', 'check-go', 'e2e'),
        Makefile: 'check-full: $(addprefix check-, js go) e2e\n',
        'project.yaml': PROJECT,
      })
      const out = await run(dir)
      expect(out.findings).toEqual([])
      expect(out.unjudged).toContain('ci:gate')
    })

    test('red: a variable prerequisite does not hide a part no step runs', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js'),
        Makefile: 'check-full: $(LANES) check-js e2e\n',
        'project.yaml': PROJECT,
      })
      const out = await run(dir)
      expect(out.findings[0]?.lines.join('\n')).toContain('not run: `make e2e`')
      expect(out.unjudged).toContain('ci:gate')
    })

    test('red: without a Makefile rule the target itself is named', async () => {
      const dir = repo({
        '.github/workflows/ci.yml': lane('check-js'),
        'project.yaml': PROJECT,
      })
      expect((await run(dir)).findings[0]?.lines).toEqual([
        'project.yaml says CI runs `make check-full`, but no workflow step does',
      ])
    })
  })

  test('green: a caller of the reusable check workflow runs the default command', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': CALLER(''),
      'project.yaml': 'checks:\n  fast: make check-fast\n  full: make check\n  ci: true\n',
    })
    expect((await run(dir)).outcome).toBe('clean')
  })

  test('red: a caller of the reusable check workflow whose command omits the gate', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': CALLER('    with:\n      command: make check-fast\n'),
      'project.yaml': 'checks:\n  fast: make check-fast\n  full: make check\n  ci: true\n',
    })
    expect((await run(dir)).findings.map((f) => f.key)).toEqual(['ci:gate'])
  })

  test('green: the reusable workflow is matched in any case of its owner', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': CALLER('').replace('jkrumm/', 'JKrumm/'),
      'project.yaml': 'checks:\n  fast: make check-fast\n  full: make check\n  ci: true\n',
    })
    expect((await run(dir)).outcome).toBe('clean')
  })

  test('red: a workflow path of another case is not the reusable workflow', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': CALLER('').replace('check.yml', 'Check.yml'),
      'project.yaml': 'checks:\n  fast: make check-fast\n  full: make check\n  ci: true\n',
    })
    expect((await run(dir)).findings.map((f) => f.key)).toEqual(['ci:gate'])
  })

  test('unjudged: a reusable command that is a templated expression', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': CALLER(`    with:\n      command: ${['$', '{{ matrix.cmd }}'].join('')}\n`),
      'project.yaml': 'checks:\n  fast: make check-fast\n  full: make check\n  ci: true\n',
    })
    const out = await run(dir)
    expect(out.findings).toEqual([])
    expect(out.unjudged).toEqual(['ci:gate'])
  })

  test('green', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': workflow('[self-hosted, vps]', GOOD),
      'project.yaml': 'checks:\n  fast: make check-fast\n  full: make check\n  ci: true\n',
    })
    const out = await run(dir)
    expect(out.outcome).toBe('clean')
  })

  test('skip: no workflow files', async () => {
    expect((await run(repo({ 'a.txt': 'x' }))).outcome).toBe('skipped')
  })

  test('unknown privacy skips only the runner rule; a broken workflow is noted, not a crash', async () => {
    const dir = repo({
      '.github/workflows/ci.yml': workflow('ubuntu-latest', `      - uses: a/b@main\n`),
      '.github/workflows/broken.yml': 'jobs: [unclosed\n',
    })
    const out = await run(dir, unknown)
    expect(out.outcome).toBe('found')
    expect(out.findings[0]?.lines.join('\n')).not.toContain('runs-on')
    expect(out.detail).toContain('runner rule skipped')
    expect(out.detail).toContain('not valid YAML')
  })

  test('no GitHub origin skips the runner rule', async () => {
    const dir = repo(
      { '.github/workflows/ci.yml': workflow('ubuntu-latest', GOOD) },
      'https://gitlab.example.com/o/r.git',
    )
    const out = await run(dir, async () => {
      throw new Error('must not be asked')
    })
    expect(out.outcome).toBe('clean')
    expect(out.detail).toContain('no GitHub origin')
    // the runner rule was not judged, so a workflow's key is not green; the gate rule was judged
    expect(out.unjudged).toEqual(['ci:.github/workflows/ci.yml'])
  })
})

describe('privileged jobs', () => {
  const expression = (inner: string): string => ['$', `{{ ${inner} }}`].join('')
  const breaches = async (head: string, job: string): Promise<string> => {
    const dir = repo({
      '.github/workflows/ci.yml': `on: push\n${head}jobs:\n  build:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n${job}`,
    })
    const out = await ciProbe(defaultTools(), dir, pub)
    return out.findings.flatMap((f) => f.lines).join('\n')
  }
  const steps = '    steps:\n      - uses: a/b@v1\n'
  const withEnv = (value: string): string => `${steps}        env:\n          T: ${value}\n`

  test('a tag beside a secret is a breach, the same tag without one is not', async () => {
    for (const read of ['secrets.NPM_TOKEN', "secrets['NPM_TOKEN']", 'toJSON(secrets)'])
      expect(await breaches('', withEnv(expression(read)))).toContain('reads a secret')
    expect(await breaches('', steps)).toBe('')
    for (const none of ['secrets.GITHUB_TOKEN', 'inputs.secrets', "hashFiles('secrets/**')"])
      expect(await breaches('', withEnv(expression(none)))).toBe('')
    expect(await breaches('', `${steps}      - run: cat secrets.env\n`)).toBe('')
    expect(await breaches(`env:\n  T: ${expression('secrets.X')}\n`, steps)).toContain('reads a secret')
    expect(await breaches('', '    uses: a/b/.github/workflows/r.yml@v1\n    secrets: inherit\n')).toContain('a/b/')
  })

  test('write permissions count, the workflow’s where the job names none', async () => {
    for (const scope of ['id-token', 'contents', 'packages'])
      expect(await breaches(`permissions:\n  ${scope}: write\n`, steps)).toContain(`${scope}: write`)
    expect(await breaches('permissions: write-all\n', steps)).toContain('write-all')
    expect(await breaches('', `    permissions:\n      contents: write\n${steps}`)).toContain('contents: write')
    expect(await breaches('permissions: write-all\n', `    permissions:\n      contents: read\n${steps}`)).toBe('')
    expect(await breaches('permissions:\n  issues: write\n', steps)).toBe('')
  })
})

describe('the landing rules', () => {
  const WF = '.github/workflows/'
  const job = (name: string, body = ''): string =>
    `  ${name}:\n    runs-on: ubuntu-latest\n${body}    steps:\n      - run: make ${name}\n`
  const wf = (on: string, ...jobs: string[]): string => `on: ${on}\njobs:\n${jobs.join('')}`
  const TIMED = '    timeout-minutes: 5\n'
  const landing = async (files: Record<string, string>) =>
    (await ciProbe(defaultTools(), repo(files), pub)).findings.find((entry) => entry.key === 'ci:landing')

  test('a job without a time limit is a fault in every repo; a reusable caller states none', async () => {
    const found = await landing({
      [`${WF}ci.yml`]: wf('push', job('a'), job('b', TIMED), job('c'), '  d:\n    uses: ./.github/workflows/x.yml\n'),
    })
    expect(found?.procedure).toEqual(['Every fault of ci:landing:', 'ci.yml: no `timeout-minutes` on a, c'])
    expect(found?.count).toBe(2)
  })

  test('a push is judged only where the project has a batch or a cadence', async () => {
    const files = {
      [`${WF}full.yml`]: wf('{ push: { branches: [master] } }', job('test', TIMED)),
      [`${WF}ship.yml`]: wf('[push]', job('deploy', TIMED)),
    }
    expect(await landing(files)).toBeUndefined()
    const outside = await landing({ ...files, 'project.yaml': 'batch: {}\ndeploy: { cadence: 2h }\n' })
    expect(outside?.procedure).toHaveLength(3)
    expect(outside?.procedure?.[1]).toContain('full.yml: the batch workflow is still started by a push')
    expect(outside?.procedure?.[2]).toContain('ship.yml job deploy: deploys on a push beside `deploy.cadence: 2h`')
  })

  test('the named batch workflow, tag pushes and a documents site', async () => {
    const files = {
      'project.yaml': 'batch: { workflow: apple.yml }\ndeploy: { cadence: 1h }\n',
      [`${WF}full.yml`]: wf('push', job('test', TIMED)),
      [`${WF}apple.yml`]: wf('{ workflow_dispatch: {} }', job('test', TIMED)),
      [`${WF}release.yml`]: wf('{ push: { tags: [v*] } }', job('deploy', TIMED)),
      [`${WF}pages.yml`]: wf(
        'push',
        `  site:\n${TIMED}    runs-on: x\n    steps:\n      - uses: actions/deploy-pages@v5\n`,
      ),
    }
    expect(await landing(files)).toBeUndefined()
    const named = await landing({ ...files, [`${WF}apple.yml`]: wf('push', job('test', TIMED)) })
    expect(named?.procedure).toHaveLength(2)
  })

  test('every fault is named, however many and however long', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 30 }, (_, n) => [
        `${WF}a-workflow-with-a-rather-long-name-${n}.yml`,
        wf('workflow_dispatch', job(`first-job-of-workflow-${n}`), job(`second-job-of-workflow-${n}`)),
      ]),
    )
    const found = await landing(files)
    expect(found?.count).toBe(60)
    if (!found) throw new Error('no finding')
    const filler = probeSection({
      probe: 'links',
      key: 'links:a.md',
      title: 'Hygiene: broken links',
      lines: ['a'],
      plan: Array.from({ length: 200 }, () => 'x'.repeat(100)),
      count: 1,
    })
    // the text of a full batch, where every section is cut to its share
    const sections = [probeSection(found), filler, filler, filler, filler]
    const text = batchSignalText(sections, { repo: 'app', ref: 'a'.repeat(40) })
    for (let n = 0; n < 30; n++) expect(text).toContain(`second-job-of-workflow-${n}`)
  })

  test('a file that does not read is no clean answer', async () => {
    const broken: Record<string, string>[] = [
      { [`${WF}ci.yml`]: 'jobs: [' },
      { [`${WF}ci.yml`]: wf('push', job('a', TIMED)), 'project.yaml': 'batch: [' },
      // a project file that is there and cannot be read
      { [`${WF}ci.yml`]: wf('push', job('a', TIMED)), 'project.yaml/a.txt': 'x' },
    ]
    for (const files of broken) {
      const outcome = await ciProbe(defaultTools(), repo(files), pub)
      expect(outcome.unjudged).toContain('ci:landing')
    }
  })
})
