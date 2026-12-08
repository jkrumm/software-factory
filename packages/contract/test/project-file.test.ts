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

  test('a step stores no platforms unless the file names them, and linux/arm64 needs its own image', () => {
    const step = (value: unknown) =>
      ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'lab', steps: { s: value } })
    // a release from before the key refuses a stored row that carries it, so an unnamed key stays unnamed
    expect(step({}).data?.steps.s).not.toHaveProperty('platforms')
    expect(step({ platforms: ['linux/arm64'] }).success).toBe(false)
    expect(step({ platforms: [] }).success).toBe(false)
    expect(step({ platforms: ['linux/amd64', 'linux/arm64'], dockerfile: 'step.Dockerfile' }).success).toBe(true)
  })

  test('a row stored while signals was loose still reads back, its kuma and hyperdx dropped', () => {
    const row = {
      ...ProjectFile.parse({ apiVersion: 'factory/v2', name: 'lab' }),
      signals: { kuma: ['web'], hyperdx: {} },
    }
    expect(StoredProjectFile.parse(row).signals).toEqual({})
  })
})
