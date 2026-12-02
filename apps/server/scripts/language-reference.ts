#!/usr/bin/env bun
/**
 * Writes the generated blocks of `docs/language.md` (the Issue machine, the waits, the events, the queue reasons and the
 * outcomes) from the contract. `--check` exits 1 when a block there is stale, so the words and the code cannot drift
 * (`make check`).
 */
import { join } from 'node:path'
import { withReference } from '../src/domains/work/reference.ts'

export const LANGUAGE = join(import.meta.dir, '..', '..', '..', 'docs', 'language.md')

const current = await Bun.file(LANGUAGE).text()
const next = withReference(current)
if (next === null) {
  console.error(`${LANGUAGE} lacks a generated block's markers (apps/server/src/domains/work/reference.ts BLOCKS)`)
  process.exit(1)
}
if (process.argv.includes('--check')) {
  if (next !== current) {
    console.error('docs/language.md: a generated block is stale; run bun apps/server/scripts/language-reference.ts')
    process.exit(1)
  }
} else if (next !== current) {
  await Bun.write(LANGUAGE, next)
  console.log('docs/language.md: the generated blocks are written')
}
