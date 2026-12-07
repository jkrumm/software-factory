// Generated files across a land's rebase. A repo names them with the `merge=generated` attribute in .gitattributes and
// rebuilds them with `make merge-regenerate`. The rebase takes the base's side of each (merge driver `true`), the rule
// runs, and what it changed is committed on top. The review stands while only generated files tell the head from the
// reviewed change replayed on the base.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { makefileIn } from '@software-factory/contract'

/** What `git rebase` and `git merge-tree` are told so a generated file never stops them. */
export const GENERATED_DRIVER = ['-c', 'merge.generated.driver=true']

export const REGENERATE_SUBJECT = 'chore: regenerate after rebase'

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
  return makefile !== undefined && /^merge-regenerate:/m.test(readFileSync(join(root, makefile), 'utf8'))
}

export async function generatedAmong(git: Git, root: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const ran = await git.run(['git', '-C', root, 'check-attr', '-z', 'merge', '--', ...paths])
  const fields = ran.code === 0 ? ran.out.split('\0') : []
  const found = new Set<string>()
  for (let at = 0; at + 2 < fields.length; at += 3) if (fields[at + 2] === 'generated') found.add(fields[at] as string)
  return found
}

/** Runs the repo's rule and commits the generated files it changed. `failed` says why nothing could be committed. */
export async function regenerate(git: Git, root: string): Promise<{ files: string[] } | { failed: string }> {
  const ran = await git.run(['make', '-C', root, '-s', 'merge-regenerate'])
  if (ran.code !== 0)
    return { failed: `make merge-regenerate failed: ${(ran.err || ran.out).trim().split('\n').slice(-8).join('\n')}` }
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
  const strays = entries.filter((entry) => !entry.untracked && !generated.has(entry.path))
  if (strays.length > 0)
    return {
      failed: `make merge-regenerate changed files .gitattributes does not mark merge=generated: ${strays.map((entry) => entry.path).join(', ')}`,
    }
  const files = entries.filter((entry) => generated.has(entry.path)).map((entry) => entry.path)
  if (files.length === 0) return { files }
  const added = await git.run(['git', '-C', root, 'add', '--', ...files])
  const committed =
    added.code === 0 ? await git.run(['git', '-C', root, 'commit', '--quiet', '-m', REGENERATE_SUBJECT]) : added
  if (committed.code !== 0) return { failed: `the regenerated files cannot be committed: ${committed.err.trim()}` }
  return { files }
}

/**
 * Whether `head` is the reviewed change replayed on `base`, apart from generated files and the recorded migration renames.
 * The caller has already asked agw whether `from..tip` is covered.
 */
export async function differsByGeneratedOnly(
  git: Git,
  root: string,
  base: string,
  kept: Regenerated,
): Promise<boolean> {
  const merged = await git.run([
    'git',
    ...GENERATED_DRIVER,
    '-C',
    root,
    'merge-tree',
    '--write-tree',
    '--no-messages',
    `--merge-base=${kept.from}`,
    base,
    kept.tip,
  ])
  // exit 1 is a conflict: its markers differ from the head, so only one in a generated file passes below
  const tree = merged.code === 0 || merged.code === 1 ? merged.out.split('\n')[0] : undefined
  if (!tree) return false
  const diff = await git.run(['git', '-C', root, 'diff', '-z', '--name-status', '--find-renames=100%', tree, kept.head])
  if (diff.code !== 0) return false
  const parts = diff.out.split('\0').filter(Boolean)
  const renames = new Set(kept.renames.map(([from, to]) => `${from}\0${to}`))
  const others: string[] = []
  for (let at = 0; at < parts.length;) {
    const status = parts[at++] as string
    if (!status.startsWith('R')) {
      others.push(parts[at++] ?? '')
      continue
    }
    const [from, to] = [parts[at++] ?? '', parts[at++] ?? '']
    if (status !== 'R100' || !renames.has(`${from}\0${to}`)) others.push(from, to)
  }
  const generated = await generatedAmong(git, root, others)
  return others.every((path) => generated.has(path))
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
