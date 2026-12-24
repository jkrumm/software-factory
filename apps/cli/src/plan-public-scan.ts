import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

/** A public repo's own scan of its tracked files (in this repo: host names, home paths, accounts). */
const SCAN = join('scripts', 'public-scan.ts')
const TIMEOUT_MS = 30_000

function checkoutOf(path: string): string | null {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return null
  }
}

function filesAt(path: string): string[] {
  if (!existsSync(path)) return []
  if (!statSync(path).isDirectory()) return [path]
  return readdirSync(path).flatMap((name) => filesAt(join(path, name)))
}

/**
 * The lines the checkout's `scripts/public-scan.ts` prints for its plan files, empty when there is no such script or
 * nothing to say. A plan commit can go straight to the default branch, where no CI runs before the push. Every plan file
 * is scanned, whichever `path` is checked, and by name, so a file git does not track yet is read too.
 */
export async function publicScanOf(path: string): Promise<string[]> {
  const root = checkoutOf(path)
  if (root === null || !existsSync(join(root, SCAN))) return []
  const found = [path, resolve(root, 'docs', 'plan.yaml'), resolve(root, 'docs', 'plan')].flatMap(filesAt)
  const files = [...new Set(found.map((file) => relative(root, file)))].filter((file) => !file.startsWith('..'))
  if (files.length === 0) return []
  try {
    // `bun` from PATH: in the compiled CLI `process.execPath` is `factory` itself
    const proc = Bun.spawn(['bun', SCAN, '--files', ...files], {
      cwd: root,
      stdout: 'ignore',
      stderr: 'pipe',
      timeout: TIMEOUT_MS,
    })
    const [text, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
    if (code === 0) return []
    const lines = text.split('\n').filter(Boolean)
    return lines.length > 0 ? lines : [`${SCAN} ended ${code} and printed nothing`]
  } catch (error) {
    return [`${SCAN} did not run: ${error instanceof Error ? error.message : String(error)}`]
  }
}
