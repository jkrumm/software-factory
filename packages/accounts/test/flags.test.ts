import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VERBS, declaredFlags, unknownFlag } from '../src/cli.ts'

const CLI = join(import.meta.dir, '..', 'bin', 'claude-account.ts')
const verb = (name: string) => VERBS.find((v) => v.name === name)!

/** A home with a registry that loads, so a verb that got past the check would answer and write. */
const home = mkdtempSync(join(tmpdir(), 'ca-flags-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))
const bin = join(home, 'bin')
mkdirSync(bin)
for (const b of ['claude', 'security', 'ssh', 'hc']) {
  writeFileSync(join(bin, b), `#!/bin/sh\ntouch ${join(home, `ran-${b}`)}\nexit 1\n`)
  chmodSync(join(bin, b), 0o755)
}
const registry = join(home, 'registry.json')
const account = { dir: null, plan: 'max20x', units: { session: 4, weekly: 2 }, enabled: true }
writeFileSync(registry, JSON.stringify({ accounts: { iu: { ...account, homeLanes: ['interactive', 'headless'] } } }))
const env: Record<string, string> = {
  ...(process.env as Record<string, string>),
  HOME: home,
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', // Bun would cache the transpiled CLI under HOME, which the tree check reads
  CLAUDE_ACCOUNTS_REGISTRY: registry,
  CLAUDE_ACCOUNTS_CACHE_DIR: join(home, 'cache'),
  CLAUDE_ACCOUNTS_PICKS: join(home, 'picks.jsonl'),
  CLAUDE_ACCOUNTS_SHADOW: join(home, 'shadow.jsonl'),
  CLAUDE_ACCOUNTS_HISTORY: join(home, 'history'),
  CLAUDE_ACCOUNTS_MODES: join(home, 'modes.json'),
  CLAUDE_ACCOUNTS_SECURITY_BIN: join(bin, 'security'),
  CLAUDE_ACCOUNTS_SSH: join(bin, 'ssh'),
  CLAUDE_ACCOUNTS_HC: join(bin, 'hc'),
  PATH: `${bin}:${process.env.PATH}`,
}
const cli = (args: string[]) => {
  const r = Bun.spawnSync([process.execPath, CLI, ...args], { env, stdout: 'pipe', stderr: 'pipe' })
  return { rc: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }
}
const tree = () =>
  readdirSync(home, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((f) => (statSync(join(home, f)).isFile() ? `${f}\n${readFileSync(join(home, f), 'utf8')}` : f))

describe('a flag its verb does not declare', () => {
  test.each(VERBS.map((v) => v.name))('%s refuses it with exit 2 and its usage, and writes nothing', (name) => {
    const before = tree()
    const r = cli([name, '--zz-unknown'])
    expect(r.rc).toBe(2)
    expect(r.out).toBe('')
    expect(r.err).toBe(`claude-account ${name}: unknown flag --zz-unknown; usage: claude-account ${verb(name).usage}\n`)
    expect(tree()).toEqual(before)
  })
  test('--format points to --json where the verb has it', () => {
    const r = cli(['usage', '--format', 'json'])
    expect(r.rc).toBe(2)
    expect(r.err).toEndWith('usage: claude-account usage [--json] (use --json)\n')
    expect(cli(['account', '--format', 'json']).err).not.toContain('use --json')
  })
  test('a flag behind declared ones is found', () => {
    expect(cli(['pick', '--lane', 'interactive', '--lanes', 'bulk']).rc).toBe(2)
  })
})

describe('a declared flag passes', () => {
  test.each(VERBS.map((v) => v.name))('%s accepts every flag it declares', (name) => {
    for (const flag of declaredFlags(verb(name))) expect(unknownFlag(verb(name), [flag]), flag).toBeNull()
  })
  test.each([
    'pick --lane interactive --why',
    'pick --lane bulk --dry',
    'usage --json',
    'status --json',
    'health --json',
    'poll --daemon',
    'exhausted --account x --until 1',
    'refresh --claimed a,b',
  ])('%s', (line) => {
    const [name, ...rest] = line.split(' ')
    expect(unknownFlag(verb(name), rest)).toBeNull()
  })
  test('every flag the source reads is declared by a verb', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'src', 'cli.ts'), 'utf8')
    const read = [...src.matchAll(/(?:(?:flag|num)\((?:rest|argv), |(?:rest|argv)\.includes\()'(--[a-z-]+)'/g)].map(
      (m) => m[1],
    )
    expect(read.length).toBeGreaterThan(30)
    const declared = new Set(VERBS.flatMap((v) => [...declaredFlags(v)]))
    expect(read.filter((f) => !declared.has(f))).toEqual([])
  })
})
