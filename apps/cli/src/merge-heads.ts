// What the lands in one merge line tell each other: the rebased head each is testing, so the one behind proves its change on
// top of it (NL83). One file per entry in `<project>.merge.heads`, beside the line: an entry's own text is read by CLIs and
// servers of other releases, which take nothing but a pid there. It is a hint, never a proof: a reader checks the tree.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as z from 'zod'

const Sha = z.string().regex(/^[0-9a-f]{40,64}$/)
const StandingHead = z.object({ base: z.string().min(1), head: Sha, tree: Sha })
/** The head a land is testing: the branch it lands on, the commit and its tree. */
export type StandingHead = z.infer<typeof StandingHead>

/** The merge line as one land in it sees it. */
export interface Line {
  /** the live entries before this one, oldest first; the last is the land directly ahead */
  ahead: readonly string[]
  /** the oldest entry has the window, so the others are the ones waiting */
  held: boolean
  headOf(entry: string): StandingHead | undefined
  /** what this land is testing now; undefined: nothing another may stand on */
  publish(head: StandingHead | undefined): void
}

/** The heads of the line in `queue`, for the land whose entry is `entry`. A failed read or write only costs the time saved. */
export function lineOf(input: { queue: string; heads: string; entry: string }): Line {
  const { queue, heads, entry } = input
  /** A land that was killed left its head behind. */
  const sweep = () => {
    for (const name of readdirSync(heads))
      if (!existsSync(join(queue, name.replace(/^\./, '')))) rmSync(join(heads, name), { force: true })
  }
  return {
    ahead: [],
    held: false,
    headOf(of) {
      // a land that was killed leaves its head file until the next publish: its entry says whether it still stands in line
      if (!existsSync(join(queue, of))) return undefined
      try {
        return StandingHead.safeParse(JSON.parse(readFileSync(join(heads, of), 'utf8'))).data
      } catch {
        return undefined
      }
    },
    publish(head) {
      try {
        if (!head) {
          rmSync(join(heads, entry), { force: true })
          return
        }
        mkdirSync(heads, { recursive: true })
        sweep()
        // renamed in, so a reader never sees half of one
        writeFileSync(join(heads, `.${entry}`), JSON.stringify(head))
        renameSync(join(heads, `.${entry}`), join(heads, entry))
      } catch {
        // the land behind waits for its own run in the window, as it did before
      }
    },
  }
}
