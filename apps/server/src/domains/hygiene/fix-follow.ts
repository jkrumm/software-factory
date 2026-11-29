// What a fix repaired. A fix or revert commit is blamed on the code lines it removed or rewrote; the commits those
// lines came from are linked to it. `read fix-follow` traces them to the Issues that shipped them. No model is asked.

/** One landed range of a ship, as its evidence names it. */
export interface ShipRange {
  evidenceId: string
  base: string
  head: string
}

/** The commits a landed range added, and the committer time of its head. */
export interface LandedRange {
  shas: string[]
  landedAt: Date
}

/** The old code lines a fix changed, per commit they came from. */
export interface FixBlame {
  /** every old code line the fix removed or rewrote */
  codeLines: number
  links: { sha: string; lines: number }[]
}

/** A blamed fix as stored (`migrations/1079_fix_follow.sql`). */
export interface FixScan extends FixBlame {
  repo: string
  sha: string
  committedAt: Date
  scannedAt: Date
}

const REVERT_SUBJECT = /^(?:revert(?:\([^)]*\))?!?:\s*\S|Revert ")/

/** A revert: a conventional `revert` subject or git's own `Revert "…"`. */
export const isRevertSubject = (subject: string): boolean => REVERT_SUBJECT.test(subject.trim())

const SLASH = /^\s*(?:\/\/|\/\*|\*(?:\s|\/|$))/
const HASH = /^\s*#/
const DASH = /^\s*--/
const MARKUP = /^\s*(?:<!--|\/\/|\/\*)/

/** The source files by extension, each with what a comment line looks like in it. */
const COMMENT_BY_EXTENSION: Record<string, RegExp> = {
  ...Object.fromEntries(
    [
      'ts',
      'tsx',
      'js',
      'jsx',
      'mjs',
      'cjs',
      'rs',
      'go',
      'swift',
      'kt',
      'java',
      'c',
      'h',
      'cc',
      'cpp',
      'hpp',
      'm',
      'mm',
      'css',
      'scss',
    ].map((extension) => [extension, SLASH]),
  ),
  ...Object.fromEntries(['py', 'rb', 'sh', 'bash', 'zsh', 'toml'].map((extension) => [extension, HASH])),
  ...Object.fromEntries(['sql', 'lua'].map((extension) => [extension, DASH])),
  ...Object.fromEntries(['svelte', 'vue', 'astro', 'html'].map((extension) => [extension, MARKUP])),
}

const GENERATED = /(^|\/)(generated|vendor|dist|node_modules)\/|\.gen\.|\.min\./
const SCRIPT_BY_NAME = /(^|\/)(Makefile|Dockerfile)$/

/** Whether a line of a file counts: a non-blank, non-comment line of a source file that no tool writes. */
export function isCodeLine(path: string, text: string): boolean {
  if (!text.trim() || GENERATED.test(path)) return false
  const comment = SCRIPT_BY_NAME.test(path) ? HASH : COMMENT_BY_EXTENSION[path.slice(path.lastIndexOf('.') + 1)]
  return comment !== undefined && !comment.test(text)
}

/** The old side of a unified diff (`-U0`): per file as it was, the numbers of its code lines the diff removes or rewrites. */
export function oldCodeLines(diff: string): { path: string; lines: number[] }[] {
  const files = new Map<string, number[]>()
  let path: string | null = null
  let next = 0
  let left = 0
  for (const line of diff.split('\n')) {
    if (left > 0 && line.startsWith('-')) {
      if (path !== null && isCodeLine(path, line.slice(1))) {
        const lines = files.get(path) ?? []
        lines.push(next)
        files.set(path, lines)
      }
      next++
      left--
    } else if (line.startsWith('diff --git ')) {
      path = null
      left = 0
    } else if (line.startsWith('--- ')) {
      // a path with a space ends in a tab; `/dev/null` is a file the fix added
      path = line.startsWith('--- a/') ? line.slice(6).replace(/\t$/, '') : null
    } else if (line.startsWith('@@ ')) {
      const match = /^@@ -(\d+)(?:,(\d+))? /.exec(line)
      next = Number(match?.[1] ?? 0)
      left = Number(match?.[2] ?? 1)
    }
  }
  return [...files].map(([file, lines]) => ({ path: file, lines }))
}
