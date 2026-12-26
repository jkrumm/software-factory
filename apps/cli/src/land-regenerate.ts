// Generated files across a land's rebase. A repo names them with the `merge=generated` attribute in .gitattributes and
// rebuilds them with `make merge-regenerate`. The rebase takes the base's side of each (merge driver `true`), the rule
// runs, and what it changed is committed on top. The review stands while only generated files tell the head from the
// reviewed change replayed on the base. basalt-ui's record (`.basalt/record.txt`) needs neither the attribute nor the
// rule: where both sides of the rebase changed it, the app's own `basalt-ui lint --stats` rewrites it the same way.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  type AcceptedReview,
  blocksOnlyAmong,
  generatedAmong,
  hasRegenerateTarget,
  isBasaltRecord,
  makefileIn,
  REGENERATE_SUBJECT,
} from '@software-factory/contract'

interface Output {
  code: number
  out: string
  err: string
}

/** The two ways a land runs a command: all of its output, or its trimmed stdout (null when it failed). */
export interface Git {
  run(command: string[]): Promise<Output>
  read(command: string[]): Promise<string | null>
}

/** The reviewed range (`from..tip`), the head land made of it by rebases and regeneration, and the migration renames on the way. */
export interface Regenerated {
  from: string
  tip: string
  head: string
  renames: [string, string][]
}

export function hasRegenerateRule(root: string): boolean {
  const makefile = makefileIn((name) => existsSync(join(root, name)))
  return makefile !== undefined && hasRegenerateTarget(readFileSync(join(root, makefile), 'utf8'))
}

/** A basalt record both sides of a rebase changed: the install root that holds it, and the CLI that rewrites it. */
export interface BasaltRecord {
  path: string
  /** the directory holding `.basalt/`, from the repo root; empty at the root, else ending in `/` */
  app: string
  /** unset when no basalt-ui is installed: the record then conflicts as any file does */
  bin: string | undefined
}

const RECORD = '.basalt/record.txt'
const BIN = 'node_modules/.bin/basalt-ui'

/** The app's own CLI: in its install root or above, else in the workspace package that depends on basalt-ui. */
async function basaltBin(git: Git, root: string, app: string): Promise<string | undefined> {
  const parts = app.split('/').filter(Boolean)
  const above = parts.map((_, i) => parts.slice(0, parts.length - i).join('/'))
  const packages = (await git.read(['git', '-C', root, 'ls-files', '--', `${app}*package.json`])) ?? ''
  const dirs = [...above, '', ...packages.split('\n').filter(Boolean).map(dirname)]
  return dirs.map((dir) => join(root, dir, BIN)).find((bin) => existsSync(bin))
}

/** The records the range (`from..old`) and the base it moves onto (`from..onto`) both changed. */
export async function recordsInConflict(
  git: Git,
  root: string,
  { from, old, onto }: { from: string; old: string; onto: string },
): Promise<BasaltRecord[]> {
  const changed = async (tip: string) => {
    const names = await git.read(['git', '-C', root, 'diff', '--no-renames', '--name-only', from, tip])
    return (names ?? '').split('\n').filter(isBasaltRecord)
  }
  const base = new Set(await changed(onto))
  const both = (await changed(old)).filter((path) => base.has(path))
  return Promise.all(
    both.map(async (path) => {
      const app = path.slice(0, -RECORD.length)
      return { path, app, bin: await basaltBin(git, root, app) }
    }),
  )
}

/**
 * What the rebase is told so these records never stop it. A driver of its own: `merge=generated` here would also take the
 * base's side of a marked file in a repo with no rule to rebuild it. A repo's own `.gitattributes` still wins.
 */
export async function recordDriver(git: Git, root: string, records: readonly BasaltRecord[]): Promise<string[]> {
  const path = await git.read([
    'git',
    '-C',
    root,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'factory-basalt-attributes',
  ])
  if (!path) return []
  // each by its own path: a record with no CLI to rewrite it must still conflict
  writeFileSync(path, records.map((record) => `${record.path} merge=basalt-record\n`).join(''))
  return ['-c', `core.attributesFile=${path}`, '-c', 'merge.basalt-record.driver=true']
}

const tail = (ran: Output): string => (ran.err || ran.out).trim().split('\n').slice(-8).join('\n')

/** Runs `lint --stats` in each record's install root. It exits 1 on a finding, which the check and CI judge, not this. */
async function rewrite(git: Git, root: string, records: readonly BasaltRecord[]): Promise<string | undefined> {
  for (const { app, bin } of records) {
    if (!bin) continue
    const ran = await git.run(['sh', '-c', 'cd "$1" && "$2" lint --stats', 'sh', join(root, app), bin])
    if (!`${ran.out}${ran.err}`.includes(`${RECORD}: `))
      return `basalt-ui lint --stats wrote no ${app}${RECORD}: ${tail(ran)}`
    // the baseline it lowers on the way is the lead's to commit, not the rebase's
    await git.run(['git', '-C', root, 'checkout', '--quiet', '--', `${app}.basalt/baseline.json`])
  }
  return undefined
}

/**
 * Runs the repo's rule (where it has one) and rewrites the basalt records, then commits the generated files that changed.
 * `failed` says why nothing could be committed.
 */
export async function regenerate(
  git: Git,
  root: string,
  { rule, records }: { rule: boolean; records: readonly BasaltRecord[] },
): Promise<{ files: string[] } | { failed: string }> {
  if (rule) {
    const ran = await git.run(['make', '-C', root, '-s', 'merge-regenerate'])
    if (ran.code !== 0) return { failed: `make merge-regenerate failed: ${tail(ran)}` }
  }
  const failed = await rewrite(git, root, records)
  if (failed) return { failed }
  const status = await git.run([
    'git',
    '-C',
    root,
    'status',
    '--porcelain',
    '-z',
    '--no-renames',
    '--untracked-files=all',
  ])
  if (status.code !== 0) return { failed: 'git status cannot be read after make merge-regenerate' }
  const entries = status.out
    .split('\0')
    .filter(Boolean)
    .map((entry) => ({ untracked: entry.startsWith('??'), path: entry.slice(3) }))
  const generated = await generatedAmong(
    git,
    root,
    entries.map((entry) => entry.path),
  )
  const rest = entries.filter((entry) => !entry.untracked && !generated.has(entry.path)).map((entry) => entry.path)
  const blocks = await blocksOnlyAmong(git, root, rest, ['HEAD', undefined], (path) =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined,
  )
  const strays = rest.filter((path) => !blocks.has(path))
  if (strays.length > 0)
    return {
      failed: `make merge-regenerate changed files .gitattributes does not mark merge=generated, or text outside the blocks of a merge=generated-blocks file: ${strays.join(', ')}`,
    }
  const files = entries.map((entry) => entry.path).filter((path) => generated.has(path) || blocks.has(path))
  if (files.length === 0) return { files }
  const added = await git.run(['git', '-C', root, 'add', '--', ...files])
  const committed =
    added.code === 0 ? await git.run(['git', '-C', root, 'commit', '--quiet', '-m', REGENERATE_SUBJECT]) : added
  if (committed.code !== 0) return { failed: `the regenerated files cannot be committed: ${committed.err.trim()}` }
  return { files }
}

/** Renames of an earlier rebase followed by those of this one, each from the reviewed name to the name it has now. */
export function chainRenames(
  earlier: readonly [string, string][],
  later: readonly [string, string][],
): [string, string][] {
  const chained = earlier.map(([from, to]): [string, string] => [from, later.find(([next]) => next === to)?.[1] ?? to])
  const taken = new Set(earlier.map(([, to]) => to))
  return [...chained, ...later.filter(([from]) => !taken.has(from))]
}

/** The record an earlier run left (a land run again after a red CI or a refusal). */
export function readRegenerated(file: string | undefined): Regenerated | undefined {
  if (!file || !existsSync(file)) return undefined
  try {
    const { from, tip, head, renames } = JSON.parse(readFileSync(file, 'utf8')) as Partial<Regenerated>
    return typeof from === 'string' && typeof tip === 'string' && typeof head === 'string' && Array.isArray(renames)
      ? { from, tip, head, renames }
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Keeps, for the ship's review read, a review this land kept. Appended and never removed: a ship comes after the land
 * has dropped its own records.
 */
export function keepAccepted(file: string | undefined, record: AcceptedReview): void {
  if (!file) return
  const line = `${JSON.stringify(record)}\n`
  try {
    mkdirSync(dirname(file), { recursive: true })
    if (!existsSync(file) || !readFileSync(file, 'utf8').includes(line)) appendFileSync(file, line)
  } catch {
    // the ship then records the review as uncovered: fail closed
  }
}

export function writeRegenerated(file: string | undefined, record: Regenerated | undefined): void {
  if (!file) return
  try {
    if (!record) return rmSync(file, { force: true })
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(record)}\n`)
  } catch {
    // a run again then asks for the review it would have been spared: fail closed
  }
}
