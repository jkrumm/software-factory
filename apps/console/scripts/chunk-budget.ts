#!/usr/bin/env bun
/**
 * The Console's precache budget: vite-plugin-pwa precaches every built file under dist/ (workbox's
 * `maximumFileSizeToCacheInBytes`, 2 MiB) and the build fails over the limit. This gate runs after `vite build` and fails
 * earlier, with the file and what to split, once a file comes within 400 KiB of the limit.
 *
 *   bun scripts/chunk-budget.ts  exit 1 when a file has less than 400 KiB of room; exit 1 when there is no build output
 */
import { statSync } from 'node:fs'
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

if (findings.length > 0) {
  for (const line of findings) console.error(line)
  process.exit(1)
}
console.log(`precache budget: every built file keeps 400 KiB under the 2 MiB limit (${files.length} files)`)
