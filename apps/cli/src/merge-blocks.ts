import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { blockBodies, withBlockBodies } from '@software-factory/contract'
import { usage } from './exit.ts'
import { RELEASE_BIN } from './release-bin.ts'

const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/**
 * The path of a release's executable that outlives a deploy: a land waits longer than its release is kept, so
 * `<root>/releases/<sha>/bin/factory` is named as `<root>/current/bin/factory`. Any other path is itself.
 */
const lasting = (executable: string): string => executable.replace(RELEASE_BIN, '/current/bin/factory')

/** What `git rebase` is told so a generated block never stops it; takes the words this CLI is run with. */
export const blocksDriver = ([executable = '', ...rest]: readonly string[]): string[] => [
  '-c',
  `merge.generated-blocks.driver=${[lasting(executable), ...rest].map(quoted).join(' ')} plan merge-blocks %O %A %B %L`,
]

/** This CLI again, never the `factory` on PATH: the compiled release is its own entry, a source checkout names it to bun. */
export const BLOCKS_DRIVER = blocksDriver(
  Bun.main.startsWith('/$bunfs')
    ? [process.execPath]
    : [process.execPath, join(import.meta.dir, '..', 'bin', 'factory.ts')],
)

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
