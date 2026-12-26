import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { blockBodies, withBlockBodies } from '@software-factory/contract'
import { usage } from './exit.ts'

const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/** This CLI again, never the `factory` on PATH: the compiled release is its own entry, a source checkout names it to bun. */
const self = Bun.main.startsWith('/$bunfs')
  ? [process.execPath]
  : [process.execPath, join(import.meta.dir, '..', 'bin', 'factory.ts')]

/** What `git rebase` is told so a generated block never stops it. */
export const BLOCKS_DRIVER = [
  '-c',
  `merge.generated-blocks.driver=${self.map(quoted).join(' ')} plan merge-blocks %O %A %B %L`,
]

/**
 * `factory plan merge-blocks <base> <ours> <theirs> <marker-size>`: the git merge driver of a file marked
 * `merge=generated-blocks`. The blocks take the current side's inside (in a land's rebase, the base's), so only what a
 * person wrote can conflict; `make merge-regenerate` rebuilds them after. Writes into `<ours>`. Offline.
 */
export function mergeBlocksVerb(argv: readonly string[]): number {
  const [base, ours, theirs, size, ...rest] = argv
  if (base === undefined || ours === undefined || theirs === undefined || size === undefined || rest.length > 0)
    throw usage(
      'usage: plan merge-blocks <base> <ours> <theirs> <marker-size>',
      "factory plan merge-blocks %O %A %B %L (as a git merge driver's command)",
    )
  const current = blockBodies(readFileSync(ours, 'utf8'))
  for (const file of [base, theirs])
    writeFileSync(
      file,
      withBlockBodies(readFileSync(file, 'utf8'), (name, own) => current.get(name) ?? own),
    )
  const merged = spawnSync('git', ['merge-file', `--marker-size=${size}`, ours, base, theirs], { stdio: 'inherit' })
  return merged.status ?? 1
}
