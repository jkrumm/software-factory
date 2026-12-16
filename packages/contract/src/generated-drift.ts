// The one rule for "only generated files tell a landed head from the reviewed one". `factory land` keeps a review on it,
// and the ship's review read asks it again from the record the land left. No I/O of its own: the caller runs git.
import * as z from 'zod'

/** Where, in the common git dir, a land keeps what it knows of a review, one file (and its suffixes) per Issue. */
export const REVIEWED_TIP_DIR = 'factory-reviewed-tip'

/** The suffix of the reviews a land kept: one `AcceptedReview` per line, never removed. */
export const ACCEPTED_DRIFT_SUFFIX = '.accepted'

/** The commit `factory land` makes of the generated files it rebuilt after a rebase. */
export const REGENERATE_SUBJECT = 'chore: regenerate after rebase'

/** Whether a Makefile's text has the rule `factory land` rebuilds generated files with. */
export const hasRegenerateTarget = (makefile: string): boolean => /^merge-regenerate:/m.test(makefile)

/** What `git rebase` and `git merge-tree` are told so a generated file never stops them. */
export const GENERATED_DRIVER = ['-c', 'merge.generated.driver=true']

const Sha = z.string().regex(/^[0-9a-f]{40,64}$/)

/**
 * A review a land kept: the reviewed range (`from..tip`), the head land made of it on `base`, and the migration renames
 * on the way. A pointer, not a verdict: a reader asks agw about `from..tip` and runs `differsByGeneratedOnly` itself.
 */
export const AcceptedDrift = z.object({
  from: Sha,
  tip: Sha,
  head: Sha,
  base: Sha,
  renames: z.array(z.tuple([z.string(), z.string()])),
})
export type AcceptedDrift = z.infer<typeof AcceptedDrift>

/**
 * A review a land kept across hand-resolved conflicts: the reviewed tip, and the head on `base` that settles it. A
 * pointer too: a reader asks agw about the tip's range and runs `conflictOnly` itself.
 */
export const AcceptedResolution = z.object({ kind: z.literal('resolution'), tip: Sha, head: Sha, base: Sha })
export type AcceptedResolution = z.infer<typeof AcceptedResolution>

export const AcceptedReview = z.union([AcceptedResolution, AcceptedDrift])
export type AcceptedReview = z.infer<typeof AcceptedReview>

/** Runs a command and gives its exit code and all of its stdout. */
export interface DriftGit {
  run(command: string[]): Promise<{ code: number; out: string }>
}

/**
 * basalt-ui's record of waivers and seam uses. `basalt-ui lint --stats` writes all of it from the sources, so it is a
 * generated file in every repo, marked in `.gitattributes` or not.
 */
export const isBasaltRecord = (path: string): boolean => /(^|\/)\.basalt\/record\.txt$/.test(path)

export async function generatedAmong(git: DriftGit, root: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const ran = await git.run(['git', '-C', root, 'check-attr', '-z', 'merge', '--', ...paths])
  const fields = ran.code === 0 ? ran.out.split('\0') : []
  const found = new Set<string>(paths.filter(isBasaltRecord))
  for (let at = 0; at + 2 < fields.length; at += 3) if (fields[at + 2] === 'generated') found.add(fields[at] as string)
  return found
}

/**
 * Whether `head` is the reviewed change replayed on `base`, apart from generated files and the recorded migration renames.
 * The caller has already asked agw whether `from..tip` is covered.
 */
export async function differsByGeneratedOnly(
  git: DriftGit,
  root: string,
  base: string,
  kept: Pick<AcceptedDrift, 'from' | 'tip' | 'head' | 'renames'>,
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
