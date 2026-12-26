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

/**
 * The `.gitattributes` value of a file a person writes that holds generated blocks: `<!-- <name>:start … -->` (or
 * `:begin`) to `<!-- <name>:end -->`, each marker on its own line.
 */
export const BLOCKS_ATTRIBUTE = 'generated-blocks'

const BLOCK_START = /^<!-- ([\w:-]+):(?:start|begin)(?: .*)?-->\s*$/

/** The text cut into what a person wrote and the blocks' insides; a block never closed is a person's text. */
function blocksOf(text: string): (string | { name: string; body: string })[] {
  const lines = text.split(/(?<=\n)/)
  const parts: (string | { name: string; body: string })[] = []
  let written = ''
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] as string
    written += line
    const name = BLOCK_START.exec(line)?.[1]
    if (name === undefined) continue
    const close = `<!-- ${name}:end -->`
    const end = lines.findIndex((other, i) => i > at && other.trimEnd() === close)
    if (end === -1) continue
    parts.push(written, { name, body: lines.slice(at + 1, end).join('') })
    written = lines[end] as string
    at = end
  }
  parts.push(written)
  return parts
}

/** `text` with every block's inside replaced by what `body` gives for its name. */
export function withBlockBodies(text: string, body: (name: string, own: string) => string): string {
  return blocksOf(text)
    .map((part) => (typeof part === 'string' ? part : body(part.name, part.body)))
    .join('')
}

/** What a person wrote of a file with generated blocks: every block emptied. */
export const writtenText = (text: string): string => withBlockBodies(text, () => '')

/** The name and inside of every block of a file. */
export const blockBodies = (text: string): Map<string, string> =>
  new Map(blocksOf(text).flatMap((part) => (typeof part === 'string' ? [] : [[part.name, part.body]])))

/** The paths among `paths` that `.gitattributes` gives this `merge` value. */
async function marked(git: DriftGit, root: string, paths: readonly string[], value: string): Promise<string[]> {
  if (paths.length === 0) return []
  const ran = await git.run(['git', '-C', root, 'check-attr', '-z', 'merge', '--', ...paths])
  const fields = ran.code === 0 ? ran.out.split('\0') : []
  const found: string[] = []
  for (let at = 0; at + 2 < fields.length; at += 3) if (fields[at + 2] === value) found.push(fields[at] as string)
  return found
}

export async function generatedAmong(git: DriftGit, root: string, paths: readonly string[]): Promise<Set<string>> {
  return new Set([...paths.filter(isBasaltRecord), ...(await marked(git, root, paths, 'generated'))])
}

/**
 * The paths among `paths`, marked `merge=generated-blocks`, where only the insides of the generated blocks tell `a`
 * from `b` (each a revision, or undefined for the work tree's file through `read`).
 */
export async function blocksOnlyAmong(
  git: DriftGit,
  root: string,
  paths: readonly string[],
  [a, b]: [string, string | undefined],
  read?: (path: string) => string | undefined,
): Promise<Set<string>> {
  const blob = async (rev: string, path: string) => {
    const ran = await git.run(['git', '-C', root, 'cat-file', 'blob', `${rev}:${path}`])
    return ran.code === 0 ? ran.out : undefined
  }
  const found = new Set<string>()
  for (const path of await marked(git, root, paths, BLOCKS_ATTRIBUTE)) {
    const one = await blob(a, path)
    const other = b === undefined ? read?.(path) : await blob(b, path)
    if (one !== undefined && other !== undefined && writtenText(one) === writtenText(other)) found.add(path)
  }
  return found
}

/**
 * Whether `head` is the reviewed change replayed on `base`, apart from generated files, generated blocks and the recorded migration renames.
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
  const rest = others.filter((path) => !generated.has(path))
  // without the driver a block both sides changed holds conflict markers in `tree`, inside the block
  const blocks = await blocksOnlyAmong(git, root, rest, [tree, kept.head])
  return rest.every((path) => blocks.has(path))
}
