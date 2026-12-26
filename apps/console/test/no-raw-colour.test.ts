// scans: apps/console/src/ apps/console/index.html apps/console/vite.config.ts
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { rawColours } from './raw-colour.ts'

const root = join(import.meta.dir, '..')
/** The generated files and the validated chart palette (`basalt.tokens.ts`, the one place a series colour is written). */
const GENERATED = new Set([
  'src/styles/tokens.css',
  'src/styles/basalt.tokens.css',
  'src/basalt.tokens.ts',
  'src/routeTree.gen.ts',
])
const SOURCE = /\.(ts|tsx|css)$/

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return SOURCE.test(entry.name) ? [path] : []
  })
}

test('no 2.x --vx-* token is left in src', () => {
  const found = sources(join(root, 'src'))
    .map((file) => relative(root, file))
    .filter((file) => /--vx-/.test(readFileSync(join(root, file), 'utf8')))
  expect(found).toEqual([])
})

test('no colour literal outside the generated tokens', () => {
  const files = [...sources(join(root, 'src')), join(root, 'index.html'), join(root, 'vite.config.ts')]
  const found = files
    .map((file) => relative(root, file))
    .filter((file) => !GENERATED.has(file))
    .flatMap((file) => rawColours(readFileSync(join(root, file), 'utf8')).map((colour) => `${file}: ${colour}`))
  expect(found).toEqual([])
})
