import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { livingDocs, trackedPublished } from '../../src/adapters/hygiene/docs.ts'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import { needProbe } from '../../src/adapters/hygiene/probes/need.ts'

const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
}
const tools = defaultTools()
let base: string
let counter = 0

function git(cwd: string, args: string[]): void {
  const result = Bun.spawnSync(['git', ...args], { cwd, env: { ...process.env, ...ID } })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
}

/** A committed repo with `files`; the probe reads its tracked published files. */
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

/** The probe as the sweep runs it: the published files of the checkout, the archive directories left out. */
const run = async (dir: string) => needProbe(dir, livingDocs(await trackedPublished(tools, dir)))

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'factory-hygiene-need-'))
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

describe('need probe', () => {
  test('red: a published README holding the mark is one finding for that file', async () => {
    const out = await run(repo({ 'README.md': '# Demo\n\n[NEED: licence holder]\n' }))
    expect(out.outcome).toBe('found')
    expect(out.findings).toEqual([
      {
        probe: 'need',
        key: 'need:README.md',
        title: 'Hygiene: [NEED marks in README.md',
        lines: ['3: [NEED: licence holder]'],
        count: 1,
      },
    ])
  })

  test('green: the mark in a code span or a fence is a mention', async () => {
    const dir = repo({ 'README.md': 'Write `[NEED: x]` for a gap.\n\n```md\n[NEED: y]\n```\n' })
    expect((await run(dir)).outcome).toBe('clean')
  })

  test('MDX and llms.txt are read; a research note and app code are not', async () => {
    const dir = repo({
      'README.md': 'ok\n',
      'site/page.mdx': '[NEED: a]\n',
      'public/llms.txt': '[NEED: b]\n',
      'docs/llms-draft.txt': '[NEED: z]\n',
      'docs/research/a.md': '[NEED: c]\n',
      'src/app.ts': '[NEED: d]\n',
    })
    expect((await run(dir)).findings.map((f) => f.key)).toEqual(['need:public/llms.txt', 'need:site/page.mdx'])
  })

  test('a fence indented under a list item passes', async () => {
    expect((await run(repo({ 'README.md': '- step\n\n    ```md\n    [NEED: x]\n    ```\n' }))).outcome).toBe('clean')
  })

  test('a closer more than three spaces past its opener does not end the fence: an indented line inside a top-level fence stays in it', async () => {
    expect((await run(repo({ 'README.md': '```md\nexample:\n    ```\n[NEED: x]\n```\n' }))).outcome).toBe('clean')
  })

  test('a closer three spaces past its opener ends it, as links.ts reads it: the mark after it is filed', async () => {
    const out = await run(repo({ 'README.md': '  ```md\n     ```\n[NEED: x]\n  ```\n' }))
    expect(out.findings.map((f) => f.key)).toEqual(['need:README.md'])
  })

  test('a line with an info string does not close a fence', async () => {
    expect((await run(repo({ 'README.md': '```\n```md\n[NEED: x]\n```\n' }))).outcome).toBe('clean')
  })

  test('an Astro site is gated by its config and its pages are read', async () => {
    const dir = repo({ 'astro.config.mjs': 'export default {}\n', 'src/pages/index.astro': '<p>[NEED: a]</p>\n' })
    expect((await run(dir)).findings.map((f) => f.key)).toEqual(['need:src/pages/index.astro'])
  })

  test('skipped: a repo with only a notes file publishes nothing this probe reads', async () => {
    expect((await run(repo({ 'notes/a.md': '[NEED: x]\n' }))).outcome).toBe('skipped')
  })
})
