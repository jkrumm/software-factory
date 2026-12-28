import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultTools } from '../../src/adapters/hygiene/git.ts'
import { candidates } from '../../src/adapters/hygiene/history.ts'

const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
}
const dir = mkdtempSync(join(tmpdir(), 'factory-hygiene-records-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function git(args: string[], date?: string): void {
  const env = { ...process.env, ...ID, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) }
  const result = Bun.spawnSync(['git', ...args], { cwd: dir, env })
  if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`)
}

function put(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), text)
  }
  git(['add', '-A'])
}

const RECORDS: Record<string, string> = {
  '.changes/1.0.0.md': '# Release\n',
  'CHANGELOG.md': '# Changes\n',
  'packages/a/docs/research/probe.md': '# Probe\n',
  'docs/2024-05-01-audit.md': '# Audit\n',
  'vendor/lib/README.md': '# Lib\n',
  'skills/VENDORED.md': '# Vendored\n',
  'skills/copy/LICENSE': 'MIT\n',
  'skills/copy/SKILL.md': '# Copy\n',
  'docs/old.md': '# Old design\n\n**Status:** superseded\n',
  'docs/spikes/s1/results/results.md': '## Summary\n',
  'docs/spikes/s2/evidence/recheck.table.md': '|a|\n',
  'docs/v3/spikes/census.md': '# Spike: census\n\nF1 passes.\n\nHarness: `bun tools/spikes/census/run.ts`.\n',
  'docs/v3/evidence/consumer.md': '# Consumer audit\n\nAudited 2026-11-09, read-only.\n',
  'docs/v3/evidence/bakeoff.md': '# Bake-off (built and measured, 2026-11-09)\n',
  'docs/v3/evidence/self-audit.md': '# Self audit\n\nScope: `src` at master `6f1007a8`.\n',
  'packages/a/test/fixtures/consumer/AGENTS.md': '# Host\n',
  'packages/a/__fixtures__/page.md': '# Page\n',
  'docs/v9/research/r01-engines.md': '# Engines\n\nResearch run of 2026-11-18 (`agw research`, depth deep).\n',
  'docs/v9/research/r28-landing.md': '# Landing\n\nResearch run 01a25c19-607a-7468-863b-6e1fb0881c8b, 2026-12-09.\n',
}
// Living documents that share a directory or a date with the records above.
const KEPT: Record<string, string> = {
  'docs/evidence/budgets.md': '# Budgets\n\nThe limits that fail a pull request.\n',
  'docs/spikes/s1/REPORT.md': '# Spike\n\nDate: 2026-10-27.\n',
  'docs/upkeep.md': '# Upkeep\n\nMeasured 2026-11-09.\n\nHarness: none.\n',
  'docs/v9/research/README.md': '# Research\n',
  'packages/a/test/fixtures/README.md': '# Fixtures\n',
}
// Sorted after every record above, so without the filter they fall below the cut.
const LIVING = Array.from({ length: 5 }, (_, i) => `zz/guide-${i}.md`)

describe('stale candidates', () => {
  test('records leave their places to living documents before the cut', async () => {
    git(['init', '-q', '-b', 'master'])
    const filler = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`yy/page-${i}.md`, '# Page\n']))
    put({ ...RECORDS, ...KEPT, ...filler, ...Object.fromEntries(LIVING.map((file) => [file, '# Guide\n'])) })
    git(['commit', '-q', '-m', 'docs'], '2024-01-01T00:00:00Z')
    for (let i = 0; i < 20; i++) {
      put({ 'src/a.ts': `export const a = ${i}\n` })
      git(['commit', '-q', '-m', `code ${i}`])
    }
    const docs = [...Object.keys(RECORDS), ...Object.keys(KEPT), ...Object.keys(filler), ...LIVING].filter((file) =>
      file.endsWith('.md'),
    )
    const { stale } = await candidates(defaultTools(), dir, docs)
    // skills/VENDORED.md is the list of the copies, a living document itself.
    expect(stale.map((c) => c.path)).toEqual([
      ...Object.keys(KEPT),
      'skills/VENDORED.md',
      ...Object.keys(filler),
      'zz/guide-0.md',
    ])
  })
})
