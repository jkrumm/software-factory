// The one rule for "a hand resolution of a rebase conflict added nothing". `factory land` keeps a review on it, and the
// ship's review read asks it again from the record the land left. No I/O of its own: the caller runs git.
import {
  type DriftGit,
  generatedAmong,
  hasRegenerateTarget,
  isBasaltRecord,
  REGENERATE_SUBJECT,
} from './generated-drift.ts'
import { makefileIn, MAKEFILE_NAMES } from './landing.ts'

/** One piece of a merge with conflict markers: text the merge settled, or a conflict between two sides. */
type Segment = string | { ours: string; theirs: string }

/** The text of a merge-file output split into settled text and conflicts; `size` is the marker length it was run with. */
function segmentsOf(merged: string, size: number): Segment[] {
  const open = `${'<'.repeat(size)} `
  const middle = '='.repeat(size)
  const close = `${'>'.repeat(size)} `
  const segments: Segment[] = []
  let settled = ''
  let conflict: { ours: string; theirs: string } | undefined
  let side: 'ours' | 'theirs' = 'ours'
  for (const line of merged.split(/(?<=\n)/)) {
    if (!conflict && line.startsWith(open)) {
      if (settled) segments.push(settled)
      settled = ''
      conflict = { ours: '', theirs: '' }
      side = 'ours'
    } else if (conflict && line.trimEnd() === middle) side = 'theirs'
    else if (conflict && line.startsWith(close)) {
      segments.push(conflict)
      conflict = undefined
    } else if (conflict) conflict[side] += line
    else settled += line
  }
  if (settled) segments.push(settled)
  // a conflict never closed: the output is no merge to resolve, so it matches nothing
  if (conflict) segments.push({ ours: '\0', theirs: '\0' })
  return segments
}

/**
 * Whether `resolved` is what a hand resolution of `merged` (a `git merge-file` output with markers of `size`) can be: the
 * settled text as it is, and each conflict as one side, or both sides' lines in any order. Any other text in a conflict is
 * the resolver's own change. `conflicts` counts the conflicts, so a clean merge is told from a resolved one.
 */
export function resolution(merged: string, resolved: string, size: number): { conflicts: number; ok: boolean } {
  const segments = segmentsOf(merged, size)
  const failed = new Set<string>()
  const match = (i: number, at: number): boolean => {
    if (i === segments.length) return at === resolved.length
    const key = `${i}:${at}`
    if (failed.has(key)) return false
    const segment = segments[i] as Segment
    const options =
      typeof segment === 'string'
        ? [segment]
        : [segment.ours, segment.theirs, segment.ours + segment.theirs, segment.theirs + segment.ours]
    let found = options.some((text) => resolved.startsWith(text, at) && match(i + 1, at + text.length))
    if (!found && typeof segment !== 'string') {
      const both = segment.ours + segment.theirs
      const lines = (text: string) =>
        text
          .split(/(?<=\n)/)
          .filter(Boolean)
          .sort()
      const candidate = resolved.slice(at, at + both.length)
      found =
        candidate.length === both.length &&
        JSON.stringify(lines(candidate)) === JSON.stringify(lines(both)) &&
        match(i + 1, at + both.length)
    }
    if (!found) failed.add(key)
    return found
  }
  return { conflicts: segments.filter((segment) => typeof segment !== 'string').length, ok: match(0, 0) }
}

/** Longer than any conflict marker a file under review holds of its own. */
const MARKER_SIZE = 31

/** A range that is a reviewed one with only conflicts settled by hand. */
export interface ConflictOnly {
  /** where the reviewed range (`mb..tip`) starts: the caller asks agw about it */
  mb: string
  /** the files that needed a resolution */
  files: string[]
  /** whether `base..head` holds more than one commit: only the final tree was compared, which is what a squash lands */
  several: boolean
}

/**
 * Whether `base..head` is the reviewed range (merge base of `tip` and `base`, to `tip`) with only rebase conflicts
 * settled: the same commit subjects in order, and every file of `head` the reviewed change replayed on `base` with each
 * conflict taken as one side or both. Land's own regenerate commit and the generated files are no part of what was
 * resolved: the repo's check holds them. Null when it is anything else, when no file needed a resolution, or when git
 * cannot say.
 */
export async function conflictOnly(
  git: DriftGit,
  root: string,
  { base, tip, head }: { base: string; tip: string; head: string },
): Promise<ConflictOnly | null> {
  const read = async (...args: string[]) => {
    const ran = await git.run(['git', '-C', root, '-c', 'core.quotepath=off', ...args])
    return ran.code === 0 ? ran.out.trim() : null
  }
  const mb = await read('merge-base', tip, base)
  if (!mb) return null
  const makefiles = (await read('ls-tree', '--name-only', head, '--', ...MAKEFILE_NAMES))?.split('\n') ?? []
  const rule = makefileIn((name) => makefiles.includes(name))
  const regenerates = rule !== undefined && hasRegenerateTarget((await read('show', `${head}:${rule}`)) ?? '')
  const [then, now] = [
    await read('log', '--format=%s', `${mb}..${tip}`),
    await read('log', '--format=%s', `${base}..${head}`),
  ]
  const names = async (a: string, b: string) =>
    (await read('diff', '--no-renames', '--name-only', a, b))?.split('\n').filter(Boolean)
  const [before, after] = [await names(mb, tip), await names(base, head)]
  if (!before || !after) return null
  const all = [...new Set([...before, ...after])]
  // a basalt record is land's to rebuild in a repo with no rule too, so its regenerate commit can sit in this range
  const authored = (log: string) =>
    log
      .split('\n')
      .filter((subject) => !(regenerates || all.some(isBasaltRecord)) || subject !== REGENERATE_SUBJECT)
      .join('\n')
  if (!then || !now || authored(then) !== authored(now)) return null
  const generated = regenerates ? await generatedAmong(git, root, all) : new Set(all.filter(isBasaltRecord))
  const files: string[] = []
  for (const file of all.filter((name) => !generated.has(name))) {
    const verdict = await resolvedFile(git, root, file, [mb, base, tip, head])
    if (verdict === null) return null
    if (verdict) files.push(file)
  }
  return files.length === 0 ? null : { mb, files, several: now.includes('\n') }
}

/**
 * One file of a resolved range: the reviewed change (merge base to tip) replayed on the base, as `git merge-file` does
 * it. The head's file must be that merge with each conflict taken as one side or both. True when it needed a resolution,
 * false when the head has the replay with no conflict in it, null when the head's file is anything else: text added by the
 * resolver, a settled hunk dropped, or a file that is binary, added, deleted or renamed and not simply the one side that
 * changed it.
 */
async function resolvedFile(
  git: DriftGit,
  root: string,
  file: string,
  revs: [mb: string, base: string, tip: string, head: string],
): Promise<boolean | null> {
  const at = ['git', '-C', root]
  // the tree entry, mode, type and blob id: a mode-only change is a change
  const entries: (string | null)[] = []
  for (const rev of revs) {
    const ran = await git.run([...at, '--literal-pathspecs', 'ls-tree', rev, '--', file])
    entries.push((ran.code === 0 && ran.out.split('\t')[0]) || null)
  }
  const [m, b, t, r] = entries
  // a file one side did not change is the other side's: the head has it as it is
  if (r === t && b === m) return false
  if (r === b && t === m) return false
  const blobs = entries.map((entry) => entry?.split(' ')[2])
  const texts: string[] = []
  for (const blob of blobs) {
    if (!blob) return null
    const [text, size] = [
      await git.run([...at, 'cat-file', 'blob', blob]),
      await git.run([...at, 'cat-file', '-s', blob]),
    ]
    // a byte that is no UTF-8 reads as U+FFFD, and two different ones would compare equal. The decoder also drops a leading
    // BOM and replaces a bad byte, so a text whose UTF-8 length is not its blob's size is refused: that is any BOM, one or two.
    if (
      text.code !== 0 ||
      size.code !== 0 ||
      text.out.includes('\0') ||
      text.out.includes('\uFFFD') ||
      size.out.trim() !== String(new TextEncoder().encode(text.out).length)
    )
      return null
    texts.push(text.out)
  }
  // the replay's mode: the reviewed change's when it changed the mode, else the base's
  const mode = (entry: string | null | undefined) => entry?.split(' ')[0]
  if (mode(r) !== (mode(t) === mode(m) ? mode(b) : mode(t))) return null
  const [mbBlob, baseBlob, tipBlob] = blobs as [string, string, string]
  // git merge-file <current> <common> <other>: the base takes the reviewed change
  const merge = await git.run([
    ...at,
    'merge-file',
    '-p',
    '--object-id',
    `--marker-size=${MARKER_SIZE}`,
    baseBlob,
    mbBlob,
    tipBlob,
  ])
  // the exit code counts the conflicts; a negative one (255 and up) is an error
  if (merge.code < 0 || merge.code > 127) return null
  const verdict = resolution(merge.out, texts[3] as string, MARKER_SIZE)
  return verdict.ok ? verdict.conflicts > 0 : null
}
