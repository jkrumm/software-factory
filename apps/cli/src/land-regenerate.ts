// Generated files across a land's rebase. A repo names them with the `merge=generated` attribute in .gitattributes and
// rebuilds them with `make merge-regenerate`. The rebase takes the base's side of each (merge driver `true`), the rule
// runs, and what it changed is committed on top. The review stands while only generated files tell the head from the
// reviewed change replayed on the base.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type AcceptedDrift, generatedAmong, makefileIn } from '@software-factory/contract'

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
 * Keeps, for the ship's review read, the review this land kept across generated files. Appended and never removed: a
 * ship comes after the land has dropped its own records.
 */
export function keepAccepted(file: string | undefined, record: AcceptedDrift): void {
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
