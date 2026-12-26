// The merge driver of a file marked `merge=generated-blocks` (`%O %A %B %L`): the blocks take the current side's inside
// (in a land's rebase, the base's), so only what a person wrote can conflict. `make merge-regenerate` rebuilds them after.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { blockBodies, withBlockBodies } from '@software-factory/contract'

const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/** What `git rebase` is told so a generated block never stops it. */
export const BLOCKS_DRIVER = [
  '-c',
  `merge.generated-blocks.driver=${quoted(process.execPath)} ${quoted(import.meta.path)} %O %A %B %L`,
]

if (import.meta.main) {
  const [base, ours, theirs, size] = process.argv.slice(2) as [string, string, string, string]
  const current = blockBodies(readFileSync(ours, 'utf8'))
  for (const file of [base, theirs])
    writeFileSync(
      file,
      withBlockBodies(readFileSync(file, 'utf8'), (name, own) => current.get(name) ?? own),
    )
  const merged = spawnSync('git', ['merge-file', `--marker-size=${size}`, ours, base, theirs], { stdio: 'inherit' })
  process.exit(merged.status ?? 1)
}
