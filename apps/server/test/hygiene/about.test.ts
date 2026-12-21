import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { aboutRender } from '@software-factory/contract'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import type { AboutLookup, GithubAbout } from '../../src/adapters/hygiene/probes/about-lookup.ts'
import { aboutProbe } from '../../src/adapters/hygiene/probes/about.ts'

const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
}
const tools = defaultTools()
let base: string
let counter = 0

function git(cwd: string, args: string[]): string {
  const result = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, ...ID } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'factory-hygiene-about-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

const record = (over: Record<string, unknown> = {}) => ({
  title: 'Demo',
  line: 'A demo that does one job.',
  text: 'A longer text about the demo.',
  state: 'live',
  group: 'product',
  topics: ['demo', 'tool'],
  uses: [],
  facts: ['One.', 'Two.', 'Three.'],
  show: true,
  ...over,
})
const projectYaml = (name: string, about: Record<string, unknown> | null) =>
  JSON.stringify({ apiVersion: 'factory/v2', name, ...(about ? { about } : {}) })

/** A committed repo named `demo` in a directory of its own, with a GitHub origin, so siblings can sit beside it. */
function repo(files: Record<string, string>, about: Record<string, unknown> | null = record()): string {
  const root = join(base, `case-${++counter}`)
  const dir = join(root, 'demo')
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'master'])
  git(dir, ['remote', 'add', 'origin', 'git@github.com:example/demo.git'])
  for (const [file, text] of Object.entries({ 'project.yaml': projectYaml('demo', about), ...files })) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

/** A shown project beside `dir`, which `uses` can name. */
function sibling(dir: string, name: string, about: Record<string, unknown>): void {
  const own = join(dirname(dir), name)
  mkdirSync(own, { recursive: true })
  writeFileSync(join(own, 'project.yaml'), projectYaml(name, about))
}

const matching: GithubAbout = {
  description: 'A demo that does one job.',
  homepageUrl: '',
  topics: ['tool', 'demo'],
  isPrivate: false,
}
const lookup =
  (over: Partial<GithubAbout> = {}): AboutLookup =>
  async () => ({ ...matching, ...over })

/** The README the record writes, so a test starts from a repo with no difference. */
function writtenReadme(about: Record<string, unknown> = record()): string {
  const result = aboutRender({
    checkout: {
      dir: 'demo',
      document: JSON.parse(projectYaml('demo', about)),
      remote: 'git@github.com:example/demo.git',
      licenceText: undefined,
      changes: [],
    },
    workflows: [],
    siblings: [],
    readme: undefined,
    packageFiles: ((about.packages ?? []) as { name: string }[]).map(({ name }) => ({
      path: 'package.json',
      text: JSON.stringify({ name, version: '1.0.0' }),
    })),
  })
  if (!result.ok) throw new Error(result.problems.join('; '))
  return result.files.find((f) => f.path === 'README.md')?.text ?? ''
}

const keys = (outcome: { findings: { key: string }[] }) => outcome.findings.map((f) => f.key).sort()

describe('about probe', () => {
  test('a project.yaml with no about block is skipped', async () => {
    expect((await aboutProbe(tools, repo({}, null), { about: lookup() })).outcome).toBe('skipped')
  })

  test('a repo that matches its record is clean', async () => {
    const out = await aboutProbe(tools, repo({ 'README.md': writtenReadme() }), { about: lookup() })
    expect(out.findings).toEqual([])
    expect(out.outcome).toBe('clean')
    expect(out.partlyRun).toBeUndefined()
  })

  test('about:readme: only where the README holds the two marker lines', async () => {
    const stale = writtenReadme().replace('# Demo', '# Old title')
    const out = await aboutProbe(tools, repo({ 'README.md': stale }), { about: lookup() })
    expect(keys(out)).toEqual(['about:readme'])
    expect(out.findings[0]?.lines.join('\n')).toContain('factory about render --write')
    expect((await aboutProbe(tools, repo({ 'README.md': '# Own words\n' }), { about: lookup() })).outcome).toBe('clean')
    expect((await aboutProbe(tools, repo({}), { about: lookup() })).outcome).toBe('clean')
    const lone = await aboutProbe(tools, repo({ 'README.md': '<!-- about:start -->\n# Demo\n' }), { about: lookup() })
    expect(keys(lone)).toEqual(['about:readme'])
  })

  test('about:package: every npm file in one finding', async () => {
    const about = record({ packages: [{ registry: 'npm', name: 'demo' }] })
    const files = { 'README.md': writtenReadme(about), 'package.json': '{"name":"demo","version":"1.0.0"}\n' }
    const out = await aboutProbe(tools, repo(files, about), { about: lookup() })
    expect(keys(out)).toEqual(['about:package'])
    expect(out.findings[0]?.lines.join('\n')).toContain('description is missing')
    const fixed = {
      ...files,
      'package.json':
        '{"name":"demo","version":"1.0.0","description":"A demo that does one job.","homepage":"https://github.com/example/demo","keywords":["demo","tool"]}\n',
    }
    expect((await aboutProbe(tools, repo(fixed, about), { about: lookup() })).outcome).toBe('clean')
  })

  test('about:github-line: wanted and found; an empty line is filed once, under this key', async () => {
    const dir = repo({ 'README.md': writtenReadme() })
    const out = await aboutProbe(tools, dir, { about: lookup({ description: '  ' }) })
    expect(keys(out)).toEqual(['about:github-line'])
    expect(out.findings[0]?.lines[0]).toBe('description: wanted "A demo that does one job.", found none')
    const other = await aboutProbe(tools, dir, { about: lookup({ description: 'Native demo.' }) })
    expect(keys(other)).toEqual(['about:github-line'])
  })

  test('about:github-homepage: an empty homepage is none', async () => {
    const dir = repo({ 'README.md': writtenReadme() })
    expect(keys(await aboutProbe(tools, dir, { about: lookup({ homepageUrl: 'https://old.example.com' }) }))).toEqual([
      'about:github-homepage',
    ])
    const about = record({ site: 'https://demo.example.com' })
    const withSite = repo({ 'README.md': writtenReadme(about) }, about)
    expect(keys(await aboutProbe(tools, withSite, { about: lookup() }))).toEqual(['about:github-homepage'])
    expect(
      (await aboutProbe(tools, withSite, { about: lookup({ homepageUrl: 'https://demo.example.com' }) })).outcome,
    ).toBe('clean')
  })

  test('about:github-topics: sets, so order does not matter, a missing or extra topic does', async () => {
    const dir = repo({ 'README.md': writtenReadme() })
    expect((await aboutProbe(tools, dir, { about: lookup({ topics: ['demo', 'tool'] }) })).outcome).toBe('clean')
    expect(keys(await aboutProbe(tools, dir, { about: lookup({ topics: ['demo'] }) }))).toEqual(['about:github-topics'])
    expect(keys(await aboutProbe(tools, dir, { about: lookup({ topics: ['demo', 'tool', 'x'] }) }))).toEqual([
      'about:github-topics',
    ])
    expect(keys(await aboutProbe(tools, dir, { about: lookup({ topics: [] }) }))).toEqual(['about:github-topics'])
  })

  test('about:visibility: private against the repo, both ways', async () => {
    const dir = repo({ 'README.md': writtenReadme() })
    const out = await aboutProbe(tools, dir, { about: lookup({ isPrivate: true }) })
    expect(keys(out)).toEqual(['about:visibility'])
    expect(out.findings[0]?.lines[0]).toBe('visibility: wanted public, found private')
    const secret = record({ private: true })
    const priv = repo({ 'README.md': writtenReadme(secret) }, secret)
    expect(keys(await aboutProbe(tools, priv, { about: lookup() }))).toEqual(['about:visibility'])
    expect((await aboutProbe(tools, priv, { about: lookup({ isPrivate: true }) })).outcome).toBe('clean')
  })

  test('about:credit: the file holds every title of the used siblings; a missing file is a difference', async () => {
    const about = record({ uses: ['lib'], credit: 'site/footer.html' })
    const lib = record({ title: 'Library Title', group: 'stack' })
    const files = {}
    const missingFile = repo(files, about)
    sibling(missingFile, 'lib', lib)
    const gone = await aboutProbe(tools, missingFile, { about: lookup() })
    expect(keys(gone)).toEqual(['about:credit'])
    expect(gone.findings[0]?.lines[0]).toBe('credit: site/footer.html is missing')

    const without = repo({ ...files, 'site/footer.html': '<footer>Nothing</footer>' }, about)
    sibling(without, 'lib', lib)
    const lacking = await aboutProbe(tools, without, { about: lookup() })
    expect(keys(lacking)).toEqual(['about:credit'])
    expect(lacking.findings[0]?.lines[0]).toBe('credit: site/footer.html lacks "Library Title"')

    const holds = repo({ ...files, 'site/footer.html': '<footer>Built with Library Title</footer>' }, about)
    sibling(holds, 'lib', lib)
    const ok = await aboutProbe(tools, holds, { about: lookup() })
    expect(ok.findings.filter((f) => f.key === 'about:credit')).toEqual([])
  })

  test('a used sibling under a second repo root is read: the credit kind is judged', async () => {
    const about = record({ uses: ['lib'], credit: 'site/footer.html' })
    const lib = record({ title: 'Library Title', group: 'stack' })
    const dir = repo({ 'site/footer.html': '<footer>Built with Nothing</footer>' }, about)
    // not beside the repo (the main checkout's directory holds none): only the second root has it
    const second = join(base, `second-${++counter}`)
    mkdirSync(join(second, 'lib'), { recursive: true })
    writeFileSync(join(second, 'lib', 'project.yaml'), projectYaml('lib', lib))
    const roots = [join(base, `first-${counter}`), second]
    const out = await aboutProbe(tools, dir, { about: lookup(), roots })
    expect(keys(out)).toEqual(['about:credit'])
    expect(out.findings[0]?.lines[0]).toBe('credit: site/footer.html lacks "Library Title"')
    expect(out.unjudged ?? []).not.toContain('about:credit')
    const holds = repo({ 'site/footer.html': '<footer>Built with Library Title</footer>' }, about)
    const heldRoots = [join(base, `held-${counter}`), join(base, `held-second-${counter}`)]
    mkdirSync(join(heldRoots[1] as string, 'lib'), { recursive: true })
    writeFileSync(join(heldRoots[1] as string, 'lib', 'project.yaml'), projectYaml('lib', lib))
    expect(keys(await aboutProbe(tools, holds, { about: lookup(), roots: heldRoots }))).toEqual([])
  })

  test('a used project with no checkout beside the repo leaves the credit, README and package unjudged', async () => {
    const about = record({ uses: ['lib'], credit: 'footer.html' })
    const out = await aboutProbe(tools, repo({ 'footer.html': 'x' }, about), { about: lookup() })
    expect(out.partlyRun).toBe(true)
    expect(out.unjudged?.sort()).toEqual(['about:credit', 'about:package', 'about:readme'])
  })

  test('a gh that does not answer judges nothing of GitHub: partlyRun, no finding', async () => {
    const dir = repo({ 'README.md': writtenReadme() })
    const out = await aboutProbe(tools, dir, { about: async () => undefined })
    expect(out.outcome).toBe('clean')
    expect(out.partlyRun).toBe(true)
    expect(out.unjudged?.sort()).toEqual([
      'about:github-homepage',
      'about:github-line',
      'about:github-topics',
      'about:visibility',
    ])
    const stale = repo({ 'README.md': writtenReadme().replace('# Demo', '# Old') })
    const found = await aboutProbe(tools, stale, { about: async () => undefined })
    expect(found.outcome).toBe('found')
    expect(keys(found)).toEqual(['about:readme'])
  })
})
