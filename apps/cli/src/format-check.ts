import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The package scripts a repo names its read-only format check, in the order they are looked for. */
const SCRIPTS = ['format:check', 'fmt:check']

const textOf = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null)

/**
 * The repo's own format check, for a land that runs neither CI nor the repo's check: its package script (which carries
 * the repo's scope), else, where the Makefile checks with `bun fmt --check`, that formatter on the range's files (its
 * config's ignores apply). Null where the repo states none.
 */
export function formatCheckOf(root: string, files: readonly string[]): string[] | null {
  const pkg = textOf(join(root, 'package.json'))
  const scripts = pkg === null ? undefined : (JSON.parse(pkg) as { scripts?: Record<string, string> }).scripts
  const script = SCRIPTS.find((name) => scripts?.[name])
  if (script) return ['bun', 'run', `--cwd=${root}`, script]
  const makefile = textOf(join(root, 'Makefile'))
  if (makefile === null || !/^[^#\n]*\bbun fmt\b[^\n]*--check\b/m.test(makefile)) return null
  return ['bun', `--cwd=${root}`, 'fmt', '--no-script', '--check', '--no-error-on-unmatched-pattern', ...files]
}
