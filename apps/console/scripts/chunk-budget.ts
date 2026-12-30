#!/usr/bin/env bun
/**
 * The Console's precache budget: vite-plugin-pwa precaches every built file under dist/ (workbox's
 * `maximumFileSizeToCacheInBytes`, 2 MiB) and the build fails over the limit. This gate runs after `vite build` and fails
 * earlier, with the file and what to split, once a file comes within 400 KiB of the limit.
 *
 * The code highlighter's grammars and all but two of its themes are built into assets/code/ (vite.config.ts, output.chunkFileNames) and left out of the
 * precache (workbox.globIgnores). This gate also fails when that rule or that ignore stops matching, or when the files
 * the precache does not name pass 10 MiB.
 *
 *   bun scripts/chunk-budget.ts  exit 1 when a file has less than 400 KiB of room, or a code-split rule no longer holds; exit 1 when there is no build output
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const LIMIT = 2 * 1024 * 1024
const ROOM = 400 * 1024
const consoleDir = join(import.meta.dir, '..')
const dist = join(consoleDir, 'dist')

const files = [...new Bun.Glob('**/*.{js,css}').scanSync({ cwd: dist })].filter((f) => !f.startsWith('frame/'))
if (files.length === 0) {
  console.error('apps/console/dist has no built JS or CSS: run vite build first (make check-fast does)')
  process.exit(1)
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`
const findings = files
  .map((f) => ({ file: f, size: statSync(join(dist, f)).size }))
  .filter((entry) => LIMIT - entry.size < ROOM)
  .map(({ file, size }) => {
    const shown = relative(consoleDir, join(dist, file))
    const room = kb(LIMIT - size)
    return (
      `${shown} is ${kb(size)}: ${room} under the 2 MiB precache limit, and the floor is 400 KiB. Split code out of it: ` +
      'a lazy route (the router codeSplittingOptions in apps/console/vite.config.ts) or a codeSplitting group for its library (build.rolldownOptions there).'
    )
  })

const CODE_DIR = 'assets/code/'
const CODE_FLOOR = 200
const STORED_LIMIT = 10 * 1024 * 1024

const codeFiles = files.filter((f) => f.startsWith(CODE_DIR))
const storedBytes = [...new Bun.Glob('**/*').scanSync({ cwd: dist })]
  .filter((f) => !f.startsWith('frame/') && !f.startsWith(CODE_DIR))
  .reduce((sum, f) => sum + statSync(join(dist, f)).size, 0)

const swPath = join(dist, 'sw.js')
const codeFindings: string[] = []
if (codeFiles.length < CODE_FLOOR) {
  codeFindings.push(
    `apps/console/dist/${CODE_DIR} holds ${codeFiles.length} files, under ${CODE_FLOOR}: the chunkFileNames rule in apps/console/vite.config.ts no longer names a file of assets/code/. Fix that rule.`,
  )
}
if (!existsSync(swPath)) {
  codeFindings.push(
    'apps/console/dist/sw.js is missing: vite build did not write the service worker. Check VitePWA in apps/console/vite.config.ts.',
  )
} else if (readFileSync(swPath, 'utf8').includes(CODE_DIR)) {
  codeFindings.push(
    `apps/console/dist/sw.js precaches ${CODE_DIR}: workbox.globIgnores in apps/console/vite.config.ts must keep 'assets/code/**' out of the precache.`,
  )
}
if (storedBytes > STORED_LIMIT) {
  codeFindings.push(
    `the stored files under apps/console/dist (without frame/ and ${CODE_DIR}) are ${kb(storedBytes)}: over the 10 MiB floor. Move a part of them into ${CODE_DIR} (the chunkFileNames rule) or make it lazy.`,
  )
}

const problems = [...findings, ...codeFindings]
if (problems.length > 0) {
  for (const line of problems) console.error(line)
  process.exit(1)
}
console.log(
  `precache budget: every built file keeps 400 KiB under the 2 MiB limit (${files.length} files); ${codeFiles.length} code files stay out of the precache, the stored files are ${kb(storedBytes)}`,
)
