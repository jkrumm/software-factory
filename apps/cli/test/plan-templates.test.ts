import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PlanRowFile } from '@software-factory/contract/plan-folder'
import { parse } from 'yaml'
import { TEMPLATES } from '../src/plan-new.ts'
import { run } from '../src/run.ts'

let dir: string
const WORDS = ['--name', 'Demo plan', '--outcome', 'The demo runs']

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-templates-')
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

/** A template instantiated as the plan `demo`, checked; its rows by key. */
async function made(template: string, vars: string[]) {
  const repo = await mkdtemp(join(dir, 'repo-'))
  await writeFile(join(repo, 'project.yaml'), 'name: software-factory\n')
  const written = await cli(
    ['plan', 'new', 'software-factory/demo', ...WORDS, '--template', template, ...vars.flatMap((v) => ['--var', v])],
    repo,
  )
  expect(written.err).toBe('')
  expect(written.code).toBe(0)
  const check = await cli(['plan', 'check', '--format', 'json'], repo)
  expect(check.err).toBe('')
  expect(check.code).toBe(0)
  const checked = JSON.parse(check.out) as { errors: unknown[]; warnings: string[] }
  expect(checked.errors).toEqual([])
  // a template has no step that reads its outcome back: that one advice line is all it gets
  expect(checked.warnings).toEqual([expect.stringContaining('no step measures the outcome')])
  const folder = join(repo, 'docs', 'plan', 'demo')
  const names = (await readdir(folder)).filter((name) => name.endsWith('.yaml'))
  const rows = new Map<string, PlanRowFile>()
  for (const name of names)
    rows.set(name.replace(/\.yaml$/, ''), parse(await Bun.file(join(folder, name)).text()) as PlanRowFile)
  for (const row of rows.values())
    expect(Object.keys(row.facts)).toEqual(
      expect.arrayContaining(['why', 'what', 'change', 'acceptance', 'decided', 'not']),
    )
  return { rows, seats: (JSON.parse(check.out) as { seats: { misses: string[] }[] }).seats }
}

const RELEASE = [
  'library=basalt-ui',
  'version=3.0.0',
  'consumers=argo',
  'consumers=basalt-server',
  'consumers=free-planning-poker',
]

describe('plan templates', () => {
  test('the help of plan new and the format page name every template', async () => {
    const help = (await cli(['plan', 'new', '--help'], dir)).out
    const page = (await cli(['plan', 'schema'], dir)).out
    for (const name of Object.keys(TEMPLATES)) {
      expect(help).toContain(name)
      expect(page).toContain(`| \`${name}\` |`)
    }
  })

  test('library-release: the release, then one gated bump row per consumer', async () => {
    const { rows, seats } = await made('library-release', [...RELEASE, 'major=yes', 'by=2027-01-15'])
    expect([...rows.keys()].sort()).toEqual([
      'demo-bump-argo',
      'demo-bump-basalt-server',
      'demo-bump-free-planning-poker',
      'demo-release',
    ])
    expect(rows.get('demo-release')?.gates).toMatchObject([
      { owner: 'Release basalt-ui 3.0.0, a major that breaks its consumers?', default: 'hold it', by: '2027-01-15' },
    ])
    for (const consumer of ['argo', 'basalt-server', 'free-planning-poker'])
      expect(rows.get(`demo-bump-${consumer}`)).toMatchObject({
        repo: consumer,
        gates: [{ release: 'basalt-ui@>=3.0.0' }],
      })
    // the check names what the planner has left to fill
    expect(seats.some((seat) => seat.misses.length > 0)).toBe(true)
  })

  test('library-release: no consumers, the release row alone (the basalt libraries file their bumps)', async () => {
    const { rows } = await made('library-release', ['library=basalt-ui', 'version=3.0.0', 'major=no'])
    expect([...rows.keys()]).toEqual(['demo-release'])
    expect(rows.get('demo-release')?.gates).toBeUndefined()
  })

  test('library-release: no owner gate below a major, and major takes yes or no only', async () => {
    const { rows } = await made('library-release', [...RELEASE, 'major=no'])
    expect(rows.get('demo-release')?.gates).toBeUndefined()
    const repo = await mkdtemp(join(dir, 'repo-'))
    const vars = [...RELEASE, 'major=true'].flatMap((v) => ['--var', v])
    const refused = await cli(
      ['plan', 'new', 'software-factory/demo', ...WORDS, '--template', 'library-release', ...vars],
      repo,
    )
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('--var major takes yes or no')
    const twice = [...RELEASE, 'major=yes', 'major=no'].flatMap((v) => ['--var', v])
    const both = await cli(
      ['plan', 'new', 'software-factory/demo', ...WORDS, '--template', 'library-release', ...twice],
      repo,
    )
    expect(both.code).toBe(2)
    expect(both.err).toContain('--var major is given once')
  })

  test('expand-contract: a switch with its rollback, the contract 7 days behind it', async () => {
    const { rows } = await made('expand-contract', ['subject=the commits columns', 'repo=software-factory'])
    expect(rows.get('demo-switch')?.needs).toEqual(['demo-expand'])
    expect(rows.get('demo-switch')?.facts.rollback).toBeString()
    expect(rows.get('demo-contract')?.needs).toEqual([{ row: 'demo-switch', days: 7 }])
  })

  test('cutover: archive 7 days after the cutover, removal 30 days after the archive', async () => {
    const { rows } = await made('cutover', ['subject=v9', 'repo=free-planning-poker'])
    expect(rows.get('demo-cutover')?.needs).toEqual(['demo-runbook'])
    expect(rows.get('demo-cutover')?.facts.rollback).toBeString()
    expect(rows.get('demo-archive')?.needs).toEqual([{ row: 'demo-cutover', days: 7 }])
    expect(rows.get('demo-remove')?.needs).toEqual([{ row: 'demo-archive', days: 30 }])
  })
})
