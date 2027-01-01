import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { licenceOf } from '@software-factory/contract'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'

const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
}
const tools = defaultTools()
let base: string
let counter = 0

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  const result = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, ...ID, ...env } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
  return result.stdout.toString()
}

/** A committed repo with `files`; the probe reads the tracked files of this directory. */
function repo(files: Record<string, string>): string {
  const dir = join(base, `repo-${++counter}`)
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'master'])
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'factory-hygiene-probe-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

import {
  type AboutLookup,
  badgeLicence,
  commandClaims,
  makeTargets,
  pathClaim,
  readmeClaims,
  readmeProbe,
  readmeShape,
  siblingNames,
} from '../../src/adapters/hygiene/probes/readme.ts'

describe('claims', () => {
  test('commands: make, scripts, files; builtins and flags are not claims', () => {
    expect(commandClaims('make check && bun run lint', 1).map((c) => `${c.kind}:${c.value}`)).toEqual([
      'make:check',
      'script:lint',
    ])
    expect(commandClaims('FOO=1 bun scripts/x.ts --flag', 1).map((c) => `${c.kind}:${c.value}`)).toEqual([
      'file:scripts/x.ts',
    ])
    expect(commandClaims('bun install', 1)).toEqual([])
    expect(commandClaims('make -C sub build', 1)).toEqual([])
    expect(commandClaims('bun run --filter x build', 1)).toEqual([])
  })

  test('Bun 1.5 built-in check, lint and fmt are not script claims; an explicit run still is', () => {
    expect(commandClaims('bun check --no-script && bun lint --no-script && bun fmt --no-script', 1)).toEqual([])
    expect(commandClaims('bun run check', 1).map((c) => `${c.kind}:${c.value}`)).toEqual(['script:check'])
  })

  test('paths: only clear repo paths', () => {
    expect(pathClaim('apps/x/src/y.ts')).toBe('apps/x/src/y.ts')
    expect(pathClaim('docs/')).toBe('docs/')
    for (const no of [
      'src/*.ts',
      'apps/<name>/x.ts',
      '$HOME/x.ts',
      '~/x.ts',
      '/etc/x.conf',
      'https://example.com/a.md',
      'text/plain',
      'a/b',
      'example.com/x.js',
    ]) {
      expect(pathClaim(no)).toBeUndefined()
    }
  })

  test('code blocks: shell fences count, output fences and prose paragraphs about other repos do not', () => {
    const text = [
      '```sh',
      'make one',
      '```',
      '```text output',
      'make two',
      '```',
      'Other repo `make three`.',
      '',
      'Run `make four`.',
    ].join('\n')
    expect(readmeClaims(text).map((c) => c.value)).toEqual(['one', 'four'])
  })

  test('a fence indented under a list item is code at that indent: shell claims count, the rest does not, and it closes at its own indent', () => {
    const text = [
      '- item',
      '',
      '    ```text',
      '    `docs/missing.md`',
      '    ```',
      '    ```sh',
      '    make one',
      '    ```',
      '',
      'Run `make four`.',
    ].join('\n')
    expect(readmeClaims(text).map((c) => c.value)).toEqual(['one', 'four'])
  })

  test('a line with an info string inside a fence is code, not its closer: the paragraph after it is judged as prose', () => {
    const text = ['```sh', '```js', 'make one', '```', '', 'Another repo runs `make gone` for this.'].join('\n')
    expect(readmeClaims(text).map((c) => c.value)).toEqual(['one'])
  })
})

describe('makeTargets', () => {
  test('multi-target lines count; .PHONY, assignments, recipes and patterns do not', () => {
    const { targets } = makeTargets('.PHONY: ghost\nVAR := a:b\nbuild test: dep\n\techo lint: x\n%.o: %.c\ncheck:\n')
    expect([...targets].sort()).toEqual(['build', 'check', 'test'])
  })
})

describe('readmeProbe', () => {
  const files = {
    Makefile: 'check:\n\ttrue\n',
    'package.json': '{"scripts":{"lint":"x"}}',
    'docs/a.md': 'a',
    'scripts/run.ts': '',
    '.gitignore': 'dist/\n',
  }

  test('red: missing target, script and path are one finding for the README', async () => {
    const dir = repo({
      ...files,
      'README.md': 'Use `make check`, `make ship`, `bun run lint`, `bun run nope`, `docs/a.md`, `docs/gone.md`.\n',
    })
    const out = await readmeProbe(tools, dir)
    expect(out.outcome).toBe('found')
    expect(out.findings.map((f) => [f.key, f.title])).toEqual([
      ['readme:README.md', 'Hygiene: README names things that do not exist in README.md'],
    ])
    expect(out.findings[0]?.lines).toEqual([
      '1: make ship (no such target)',
      '1: script nope (not in package.json)',
      '1: docs/gone.md (not in the repo)',
    ])
  })

  test('green: everything exists, ignored and unanchored paths are left alone', async () => {
    const dir = repo({
      ...files,
      'README.md': '`make check` `bun scripts/run.ts` `docs/a.md` `dist/out.js` `lib/unknown.ts`\n',
    })
    expect((await readmeProbe(tools, dir)).outcome).toBe('clean')
  })

  test('skipped: no README.md', async () => {
    expect((await readmeProbe(tools, repo({ 'a.txt': 'x' }))).outcome).toBe('skipped')
  })

  test('a nested README resolves beside itself, then the root', async () => {
    const dir = repo({
      ...files,
      'apps/x/README.md': '`make check` `make deep` `bun run build`\n',
      'apps/x/Makefile': 'deep:\n',
      'apps/x/package.json': '{"scripts":{"build":"x"}}',
    })
    expect((await readmeProbe(tools, dir)).outcome).toBe('clean')
  })

  test('a generator template Makefile: its READMEs and the section naming the generator; elsewhere a missing target stays', async () => {
    const dir = repo({
      Makefile: 'check:\n',
      'tools/new.ts': '',
      'tools/templates/shared/Makefile': 'app:\n\ttrue\nsnapshots:\n\ttrue\n',
      'tools/templates/ios/README.md': '`make app` `make snapshots`\n',
      'README.md': [
        '## Use',
        '',
        '`make snapshots`',
        '',
        '## Starting an app',
        '',
        '```sh',
        '# a comment, no heading',
        'bun tools/new.ts x',
        '```',
        '',
        'The app has `make app` and `make snapshots`.',
        '',
        '## Templates',
        '',
        'Under `tools/templates/ios`: `make app`.',
        '',
      ].join('\n'),
      'docs/README.md': '`make app`\n',
      'tools/README.md': '`new.ts` makes an app with `make app`.\n',
    })
    const out = await readmeProbe(tools, dir)
    expect(out.findings.map((f) => [f.key, f.lines])).toEqual([
      ['readme:README.md', ['3: make snapshots (no such target)']],
      ['readme:docs/README.md', ['1: make app (no such target)']],
    ])
  })

  test('a paragraph naming a directory beside the repo is about another repo', async () => {
    const parent = join(base, `pair-${++counter}`)
    const mk = (name: string, readme: string) => {
      const dir = join(parent, name)
      mkdirSync(dir, { recursive: true })
      git(dir, ['init', '-q', '-b', 'master'])
      writeFileSync(join(dir, 'README.md'), readme)
      writeFileSync(join(dir, 'Makefile'), 'check:\n')
      git(dir, ['add', '-A'])
      git(dir, ['commit', '-q', '-m', 'init'])
      return dir
    }
    const own = mk('repo-a', 'The sibling-tools repo runs `make gone` for this.\n\nSeparate: `make missing`.\n')
    mk('sibling-tools', 'x')
    expect(await siblingNames(tools, own)).toEqual(['sibling-tools'])
    const out = await readmeProbe(tools, own)
    expect(out.findings[0]?.lines).toEqual(['3: make missing (no such target)'])
  })
})

const MIT = 'MIT License\n\nCopyright (c) 2026 Example\n'
const GPL = '                    GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007\n'
const GRAPHIC = '![Screenshot](docs/shot.png)'
const BADGE = '[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)'
const publicAbout =
  (description: string): AboutLookup =>
  async () => ({ description, homepageUrl: '', topics: [], isPrivate: false })

/** A GitHub origin on a committed repo, so the About line is asked for. */
function withOrigin(dir: string): string {
  git(dir, ['remote', 'add', 'origin', 'git@github.com:example/demo.git'])
  return dir
}

describe('licences', () => {
  test('LICENSE: the first lines decide, other text is not judged', () => {
    expect(licenceOf(MIT)).toBe('MIT')
    expect(licenceOf(GPL)).toBe('GPL-3.0')
    expect(licenceOf('Apache License\nVersion 2.0, January 2004\n')).toBe('Apache-2.0')
    expect(licenceOf('GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3\n')).toBe('AGPL-3.0')
    expect(licenceOf('All rights reserved.')).toBeNull()
  })

  test('badge text: the licence it names', () => {
    expect(badgeLicence('License: MIT https://img.shields.io/badge/license-MIT-blue.svg')).toBe('MIT')
    expect(badgeLicence('https://img.shields.io/badge/License-GPL%203.0-blue')).toBe('GPL-3.0')
    expect(badgeLicence('https://img.shields.io/badge/license-GPLv3-blue')).toBe('GPL-3.0')
    expect(badgeLicence('https://img.shields.io/badge/License-Apache_2.0-blue')).toBe('Apache-2.0')
    expect(badgeLicence('https://img.shields.io/github/license/o/r')).toBeUndefined()
    expect(badgeLicence('https://img.shields.io/badge/license-AGPL--3.0-blue')).toBeUndefined()
  })
})

describe('readmeShape', () => {
  test('images outside fences, badges apart; the first command; the words outside code', () => {
    const text = [
      BADGE,
      '',
      '# Demo',
      'A small tool that does one thing well.',
      '```sh',
      '# a comment',
      'make run',
      '![in a fence](x.png)',
      '```',
      '<img src="docs/b.png" alt="shot">',
    ].join('\n')
    const shape = readmeShape(text)
    expect(shape.pictures).toEqual([10])
    expect(shape.command).toBe(7)
    expect(shape.badges).toEqual([{ line: 1, names: 'MIT' }])
    expect(shape.words).toBe(9)
  })

  test('an inline make or bun command is the first command', () => {
    expect(readmeShape('# T\n\nRun `bun run dev`.\n').command).toBe(3)
  })
})

describe('readmeProbe: the front door', () => {
  const run = (dir: string, about = publicAbout('A demo'), sells = false) => readmeProbe(tools, dir, { about, sells })

  test('red: a licence badge against LICENSE; green once the badge agrees', async () => {
    const wrong = withOrigin(repo({ LICENSE: GPL, 'README.md': `# Demo\n${BADGE}\n` }))
    const out = await run(wrong)
    expect(out.outcome).toBe('found')
    expect(out.findings.map((f) => f.key)).toEqual(['readme:README.md'])
    expect(out.findings[0]?.lines).toEqual(['2: the licence badge says MIT, LICENSE says GPL-3.0: change the badge'])
    const fixed = withOrigin(
      repo({ LICENSE: GPL, 'README.md': '# Demo\n![License](https://img.shields.io/badge/license-GPL--3.0-blue)\n' }),
    )
    expect((await run(fixed)).outcome).toBe('clean')
  })

  test('no badge, a LICENSE of other text, or no LICENSE is no finding', async () => {
    expect((await run(withOrigin(repo({ LICENSE: GPL, 'README.md': '# Demo\n' })))).outcome).toBe('clean')
    expect((await run(withOrigin(repo({ LICENSE: 'Custom terms\n', 'README.md': `${BADGE}\n` })))).outcome).toBe(
      'clean',
    )
    expect((await run(withOrigin(repo({ 'README.md': `${BADGE}\n` })))).outcome).toBe('clean')
  })

  test('red: an empty About line on a public repo; green once set; private and unreachable are no finding', async () => {
    const dir = withOrigin(repo({ 'README.md': '# Demo\n' }))
    const empty = await run(dir, publicAbout('  '))
    expect(empty.outcome).toBe('found')
    expect(empty.findings[0]?.lines[0]).toMatch(/^1: the GitHub About line is empty/)
    expect((await run(dir, publicAbout('A demo'))).outcome).toBe('clean')
    expect(
      (await run(dir, async () => ({ description: '', homepageUrl: '', topics: [], isPrivate: true }))).outcome,
    ).toBe('clean')
    const dark = await run(dir, async () => undefined)
    expect(dark.outcome).toBe('clean')
    expect(dark.partlyRun).toBe(true)
    expect(dark.unjudged).toEqual(['readme:README.md'])
  })

  test('a repo with an about record is not asked for an About line: the about probe judges it', async () => {
    const about = {
      title: 'Demo',
      line: 'A demo that does one job.',
      text: 'A longer text about the demo.',
      state: 'live',
      group: 'product',
      topics: [],
      uses: [],
      facts: ['One.', 'Two.', 'Three.'],
    }
    const yaml = (record: object) => JSON.stringify({ apiVersion: 'factory/v2', name: 'demo', about: record })
    const dir = withOrigin(repo({ 'README.md': '# Demo\n', 'project.yaml': yaml(about) }))
    const out = await run(dir, async () => {
      throw new Error('asked')
    })
    expect(out.outcome).toBe('clean')
    expect(out.partlyRun).toBeUndefined()
    // a record that fails the schema judges nothing: the empty About line is still the readme probe's
    const broken = withOrigin(repo({ 'README.md': '# Demo\n', 'project.yaml': yaml({ title: 'Demo' }) }))
    expect((await run(broken, publicAbout(''))).findings[0]?.lines[0]).toMatch(/^1: the GitHub About line is empty/)
  })

  test('a repo with no GitHub origin is not asked for an About line', async () => {
    const out = await run(repo({ 'README.md': '# Demo\n' }), async () => {
      throw new Error('asked')
    })
    expect(out.outcome).toBe('clean')
    expect(out.partlyRun).toBeUndefined()
  })

  test('sells: red with the picture after the command or nowhere; green with it first', async () => {
    const after = withOrigin(repo({ 'README.md': `# Demo\n\n\`\`\`sh\nmake run\n\`\`\`\n\n${GRAPHIC}\n` }))
    const late = await run(after, publicAbout('A demo'), true)
    expect(late.findings[0]?.lines).toEqual([
      '7: the first image comes after the first command (line 4): move it above',
    ])
    const none = await run(withOrigin(repo({ 'README.md': 'Run `make run`.\n' })), publicAbout('A demo'), true)
    expect(none.findings[0]?.lines).toEqual([
      '1: no image before the first command: add a screenshot or diagram above line 1',
    ])
    const nowhere = await run(withOrigin(repo({ 'README.md': '# Demo\n\nSome words.\n' })), publicAbout('A demo'), true)
    expect(nowhere.findings[0]?.lines).toEqual(['1: no image: add a screenshot or diagram of the product'])
    const fixed = withOrigin(repo({ 'README.md': `# Demo\n\n${GRAPHIC}\n\n\`\`\`sh\nmake run\n\`\`\`\n` }))
    expect((await run(fixed, publicAbout('A demo'), true)).outcome).toBe('clean')
  })

  test('a dynamic licence badge is judged by its alt text, never by the owner or repo in its address', async () => {
    const dir = withOrigin(
      repo({
        LICENSE: MIT,
        'README.md': '[![License](https://img.shields.io/github/license/acme/apache-bridge)](LICENSE)\n',
      }),
    )
    expect((await run(dir)).outcome).toBe('clean')
  })

  test('a static/v1 licence badge is judged by its label and message', async () => {
    const wrong = withOrigin(
      repo({
        LICENSE: MIT,
        'README.md':
          '[![License](https://img.shields.io/static/v1?label=license&message=GPL-3.0-only&color=blue)](LICENSE)\n',
      }),
    )
    expect((await run(wrong)).findings[0]?.lines).toEqual([
      '1: the licence badge says GPL-3.0, LICENSE says MIT: change the badge',
    ])
    const right = withOrigin(
      repo({
        LICENSE: MIT,
        'README.md': '[![License](https://img.shields.io/static/v1?label=license&message=MIT&color=blue)](LICENSE)\n',
      }),
    )
    expect((await run(right)).outcome).toBe('clean')
  })

  test('npm and yarn spans are not the first command of the picture rule', async () => {
    const dir = withOrigin(repo({ 'README.md': `Install with \`npm install\`.\n\n${GRAPHIC}\n` }))
    expect((await run(dir, publicAbout('A demo'), true)).outcome).toBe('clean')
  })

  test('a missing command and a wrong badge share one finding with both kinds named', async () => {
    const dir = withOrigin(repo({ LICENSE: GPL, Makefile: 'check:\n', 'README.md': `${BADGE}\n\n\`make ship\`\n` }))
    const out = await run(dir)
    expect(out.findings).toHaveLength(1)
    expect(out.findings[0]?.title).toBe('Hygiene: README.md names things that do not exist and breaks the README rules')
    expect(out.findings[0]?.lines).toHaveLength(2)
  })

  test('a badge row is no picture', async () => {
    const dir = withOrigin(repo({ 'README.md': `${BADGE}\n\n\`make run\`\n` }))
    expect((await run(dir, publicAbout('A demo'), true)).outcome).toBe('found')
  })

  test('not sells: no picture is asked for', async () => {
    const dir = withOrigin(repo({ 'README.md': 'Run `make run`.\n' }))
    expect((await run(dir)).outcome).toBe('clean')
  })

  test('the detail line gives the words outside code per README; length is never a finding', async () => {
    const long = Array.from({ length: 400 }, () => 'word').join(' ')
    const out = await run(
      repo({ 'README.md': `${long}\n\`\`\`sh\nmake a b c d e f\n\`\`\`\n`, 'apps/x/README.md': 'Two words\n' }),
    )
    expect(out.outcome).toBe('clean')
    expect(out.detail).toBe('2 README files: README.md: 400 words, apps/x/README.md: 2 words')
  })
})
