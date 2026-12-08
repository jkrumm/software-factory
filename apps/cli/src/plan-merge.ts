import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { EXIT, usage } from './exit.ts'
import type { Io } from './operation.ts'

/**
 * The three-way merge of an append-only aggregator (`docs/plan.yaml`): `ours` is the file as the rebase's target has it
 * (master), `theirs` the branch's commit, `base` their common ancestor. When one side only appended to the base, the
 * result is the other side's file plus that tail, so two leads adding rows never clash on the last lines. A side that
 * also changed existing lines is no append: null, and the caller falls back to a line merge that shows the conflict.
 * Git's own `union` driver is not used: it drops the lines two appended rows share (a `why: |-` and its text) and
 * leaves a row corrupt.
 */
function mergeAppends(input: { base: string; ours: string; theirs: string }): string | null {
  const { base, ours, theirs } = input
  if (ours === theirs) return ours
  if (theirs === base) return ours
  if (ours === base) return theirs
  const tailOf = (side: string): string | null =>
    base.endsWith('\n') && side.startsWith(base) && side.length > base.length ? side.slice(base.length) : null
  const theirsTail = tailOf(theirs)
  if (theirsTail === null) return null
  return `${ours}${ours.endsWith('\n') ? '' : '\n'}${theirsTail}`
}

/**
 * The plan file master holds once its rows moved to the plan folder: `rows: []`, nothing to append to. A branch's
 * appended row has no list to join here, so the merge stops and names the folder instead of writing invalid YAML.
 */
function isEmptied(text: string): boolean {
  return text.split('\n').includes('rows: []')
}

/**
 * `factory plan merge <base> <ours> <theirs>`: a git merge driver (`git -c merge.plan.driver='factory plan merge %O %A %B'`
 * with `docs/plan.yaml merge=plan` in `.gitattributes`). Writes the merge into `<ours>` and exits 0, or, when a side
 * changed more than the end of the file, leaves git's own line merge with its conflict markers in `<ours>` and exits 1.
 * An emptied target with an appended row exits 1 with a message naming the folder, and `<ours>` stays as it is.
 * Offline; no server, no token.
 */
export function planMergeVerb(argv: readonly string[], io: Io): number {
  const [base, ours, theirs, ...rest] = argv
  if (base === undefined || ours === undefined || theirs === undefined || rest.length > 0) {
    throw usage(
      'usage: plan merge <base> <ours> <theirs>',
      "factory plan merge %O %A %B (as a git merge driver's command)",
    )
  }
  const sides = {
    base: readFileSync(base, 'utf8'),
    ours: readFileSync(ours, 'utf8'),
    theirs: readFileSync(theirs, 'utf8'),
  }
  const merged = mergeAppends(sides)
  if (merged !== null) {
    if (merged !== sides.ours && isEmptied(sides.ours)) {
      io.err(
        'plan merge: the target emptied docs/plan.yaml (its rows live in docs/plan/<plan>/); move the appended row to docs/plan/<plan>/<key>.yaml and remove docs/plan.yaml\n',
      )
      return 1
    }
    writeFileSync(ours, merged)
    return EXIT.ok
  }
  const lineMerge = spawnSync('git', ['merge-file', ours, base, theirs], { stdio: 'inherit' })
  if (lineMerge.status === 0) return EXIT.ok
  io.err('plan merge: a side changed more than the end of the file; resolve the conflict markers by hand\n')
  return 1
}
