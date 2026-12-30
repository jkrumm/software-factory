import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/** Everything the bundle is made of, from the repository's root. */
export const INPUTS = [
  'apps/console/src',
  'apps/console/public',
  'apps/console/index.html',
  'apps/console/vite.config.ts',
  'apps/console/package.json',
  'apps/console/tsconfig.json',
  'packages/contract/src',
  'packages/contract/package.json',
  '.basalt/manifest.json',
  'config/team.json',
  'bun.lock',
]

/** The files under a listed path; a missing path throws. It reads no git: a release is an exported tree. */
function filesOf(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path]
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '.DS_Store')
    .map((entry) => join(entry.parentPath, entry.name))
}

/** A bundle's id: equal sources give an equal id, so a deploy that leaves the pages alone leaves the entry file as it was. */
export function buildId(repoRoot: string): string {
  const files = INPUTS.flatMap((input) => filesOf(join(repoRoot, input)))
    .map((path) => ({ path, name: relative(repoRoot, path).split(sep).join('/') }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
  const hash = createHash('sha256')
  for (const { path, name } of files) {
    const bytes = readFileSync(path)
    // the length keeps one file's bytes from reading as the next file's name
    hash.update(`${name}\0${bytes.length}\0`).update(bytes)
  }
  return hash.digest('hex').slice(0, 10)
}
