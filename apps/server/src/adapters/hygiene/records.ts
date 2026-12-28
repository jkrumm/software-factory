import { existsSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ARCHIVE_DIRS } from '../../domains/hygiene/hygiene-model.ts'

/** Paths that hold records or copies, by convention. `docs/` is required where the bare name is also a feature's. */
const RECORD_PATHS = [
  /(^|\/)(\.changes|vendor|vendored|third_party)\//,
  // `livingDocs` drops these at the root for every probe; a nested one, and `docs/audits`, is only no stale candidate.
  new RegExp(`(^|/)(${[...ARCHIVE_DIRS, 'docs/audits'].join('|')})/`),
  /(^|\/)(CHANGELOG|CHANGES|HISTORY|RELEASE[-_]NOTES)([-_.]v?\d[\w.-]*)?\.md$/i,
  // A test's input or copy, edited with its test and never to follow the code; a README there explains them.
  /(^|\/)(__fixtures__|tests?\/fixtures)\/(?!(.*\/)?README\.md$)/,
  // A dated file or directory is a snapshot of that day.
  /(^|\/)\d{4}-\d{2}-\d{2}[^/]*/,
  // What a spike's harness wrote: its results and tables. The report beside them is living.
  /(^|\/)docs\/spikes\/(.+\/)?(results\.md|evidence\/[^/]+\.table\.md)$/,
]

/** What a document says about itself in its first lines. Narrow on purpose: "Historical record of a connection" is living. */
const RECORD_MARKERS = [
  /^(>|#).*\bHISTORICAL\b/,
  /^>?\s*\*\*Historical\b/,
  /^>?\s*\**Status\**\s*:\**\s*(historical|superseded|archived)\b/i,
  /^Snapshot (for|before|of|\d{4}-\d{2}-\d{2})\b/,
  /^type:\s*Snapshot\s*$/,
  // A report of one `agw research` run, by date or by run id.
  /^Research run (of |[0-9a-f-]{36}, )\d{4}-\d{2}-\d{2}\b/,
  // Frontmatter of an upstream copy: `source: owner/repo@sha`.
  /^source:\s*[\w.-]+\/[\w.-]+@[0-9a-f]{7,}\b/,
]
/**
 * Read under `docs/**\/evidence/` only, where the directory name alone says nothing (a budgets page lives there too): the
 * first lines date the measurement or pin the commit it was read at.
 */
const EVIDENCE_PATH = /(^|\/)docs\/(.+\/)?evidence\//
const EVIDENCE_MARKERS = [
  /\b(Date|Dated|Audit|Audited|Measured|Read|Researched|Snapshot|as of)\b:?( on)? +\d{4}-\d{2}-\d{2}/i,
  /^# .*[,(] ?\d{4}-\d{2}-\d{2}\b/,
  /\bat (master|HEAD) `?[0-9a-f]{7,40}\b/,
]
/** Under `docs/**\/spikes/`: a result page names the harness that produced it. A report without that line stays living. */
const SPIKE_PATH = /(^|\/)docs\/(.+\/)?spikes\//
const SPIKE_MARKERS = [/^Harness: /]
const HEAD_LINES = 12
const HEAD_BYTES = 4096

/** A directory with its own `LICENSE` below a `VENDORED.md` is one of the copies that file lists. */
function isVendoredCopy(root: string, path: string): boolean {
  let licensed = false
  for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) {
    if (licensed && existsSync(join(root, dir, 'VENDORED.md'))) return true
    licensed ||= existsSync(join(root, dir, 'LICENSE'))
  }
  return false
}

/**
 * True when the tracked document at `path` (relative to `root`) does not describe the current code: release notes, a
 * dated or archived record, a measurement, a vendored copy. Such a document cannot be stale. A symlink or a file that cannot be read is
 * not known to be a record.
 */
export async function isRecord(root: string, path: string): Promise<boolean> {
  if (RECORD_PATHS.some((pattern) => pattern.test(path))) return true
  if (isVendoredCopy(root, path)) return true
  const file = join(root, path)
  try {
    if (!(await lstat(file)).isFile()) return false
    const lines = (await Bun.file(file).slice(0, HEAD_BYTES).text()).split(/\r?\n/).slice(0, HEAD_LINES)
    const markers = [
      ...RECORD_MARKERS,
      ...(EVIDENCE_PATH.test(path) ? EVIDENCE_MARKERS : []),
      ...(SPIKE_PATH.test(path) ? SPIKE_MARKERS : []),
    ]
    return lines.some((line) => markers.some((marker) => marker.test(line)))
  } catch {
    // One unreadable candidate must not fail the sweep of the others.
    return false
  }
}
