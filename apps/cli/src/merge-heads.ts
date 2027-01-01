// What the lands in one merge line tell each other: the rebased head each stands on, so the one behind stacks its change on
// top of it (NL83), and the batch one run proves (NL89). One file per entry in `<project>.merge.heads` and one batch file
// beside them; an entry's own text is read by CLIs and servers of other releases, which take nothing but a pid there.
// All of it is a hint, never a proof: a reader checks the tree.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isFixEntry } from '@software-factory/contract'
import * as z from 'zod'
import { entryAlive, releaseLock, tryTake } from './pid-lock.ts'

const Sha = z.string().regex(/^[0-9a-f]{40,64}$/)
const StandingHead = z.object({ base: z.string().min(1), head: Sha, tree: Sha, under: Sha.optional() })
/** The head a land stands on: the branch it lands on, the commit, its tree and the tree it was stacked on. */
export type StandingHead = z.infer<typeof StandingHead>
/** A waiter that takes no part in a stack (a land that conflicts or may not merge on another's proof, or no land at all): the one behind passes it. */
const OUT = 'out'
const Published = z.union([StandingHead, z.literal(OUT)])
export type Published = z.infer<typeof Published>

/** Lands one run proves together: line order, and the last one's run proves the tree after all of them. */
const Group = z.object({
  members: z.array(z.object({ entry: z.string(), tree: Sha })),
  verdict: z.enum(['green', 'red']).optional(),
  /** where a green verdict's proof came from: the top's own run, or the step hosts beside its queued CI (absent: the run) */
  proof: z.enum(['run', 'step-hosts']).optional(),
})

const Batch = Group.extend({
  base: z.string().min(1),
  /** the entries a red run is still looking for its breaker among */
  suspects: z.array(z.string()),
  /** the one batch run ahead: stacked on the top of this one, its run going beside this one's (a red run here drops it) */
  next: Group.optional(),
})
export type Batch = z.infer<typeof Batch>

/** A hold asks `ps` about a few lands, so on a loaded host it lasts up to a second: these waits are 10 s at least. */
const HOLD_TRIES = 2_000
const HOLD_RETRY_MS = 5

const Red = z.object({ green: z.literal(false), job: z.string(), tail: z.string(), url: z.string().optional() })
const TreeVerdict = z.union([z.object({ green: z.literal(true) }), Red])
/** What CI last said about a tree: green, or the job that failed, its log's last lines and the run's address. */
export type TreeVerdict = z.infer<typeof TreeVerdict>
export type Red = Omit<z.infer<typeof Red>, 'green'>

/** A tree holds its base, so an old verdict is about a base that is long gone. */
const VERDICT_KEPT_MS = 24 * 60 * 60_000

/**
 * CI's verdicts by tree, one file each in `dir`, shared by the lands of a repo: the newest one stands, so a rerun that turns
 * green clears a red. A hint like the heads: a failed read is a tree nobody judged.
 */
export function treeVerdicts(dir: string) {
  return {
    read(tree: string): TreeVerdict | undefined {
      try {
        const file = join(dir, tree)
        if (Date.now() - statSync(file).mtimeMs > VERDICT_KEPT_MS) return undefined
        return TreeVerdict.safeParse(JSON.parse(readFileSync(file, 'utf8'))).data
      } catch {
        return undefined
      }
    },
    write(tree: string, verdict: TreeVerdict): void {
      try {
        mkdirSync(dir, { recursive: true })
        for (const name of readdirSync(dir))
          if (Date.now() - statSync(join(dir, name)).mtimeMs > VERDICT_KEPT_MS) rmSync(join(dir, name), { force: true })
        const part = join(dir, `.${tree}.${process.pid}`)
        writeFileSync(part, JSON.stringify(verdict))
        renameSync(part, join(dir, tree))
      } catch {
        // the land then waits for its own run in the window, as it did before
      }
    },
  }
}

export type SetBatch = (batch: Batch | undefined) => boolean

/** The merge line as one land in it sees it. */
export interface Line {
  readonly entry: string
  /** names this land to another process, for `windowWaitsOn` */
  readonly ref: string
  /** Says this land has the window and waits for its own run made ahead, whose check still says it is in line. */
  awaitOwnRun(): void
  /** the entry that last said so */
  awaited(): string | undefined
  /** the live entries before this one, oldest first */
  ahead: readonly string[]
  /** one of the entries ahead has the window, so the others are the ones waiting */
  held: boolean
  /** the live entries after this one, oldest first */
  behind(): string[]
  live(entry: string): boolean
  headOf(entry: string): Published | undefined
  /** what this land stands on now; undefined: nothing another may stand on */
  publish(head: Published | undefined): void
  batch(): Batch | undefined
  /** The older lands a batch let go past, which the next batch waits for: a land is passed once. */
  passed(): string[]
  /** Records the lands a batch has just let go past. A failed write only lets a later batch pass them again. */
  recordPassed(entries: string[]): void
  /**
   * Runs `change`, a read of the batch and the write that follows from it, while no other land of the line does the same:
   * without it a write from an older read undoes another land's. False, and nothing run, when the hold cannot be had.
   * The batch is written only through `setBatch` handed to `change`, whose false says the write failed, so nothing was
   * declared or answered. `change` is synchronous and never nests another hold.
   */
  holdBatch(change: (setBatch: SetBatch) => boolean): boolean
  /**
   * Whom this land waits for, given the entries older than it: while a batch is merging its members go in their order, past
   * an older land that is not in it, and the others wait for them.
   */
  order(ahead: string[]): string[]
}

const Ref = z.object({ queue: z.string(), heads: z.string(), entry: z.string() })

/**
 * Whether a held merge window waits on the run of the land `ref` names: it is the top of the batch a holder stands under,
 * or it has the window itself and waits for its own run made ahead. Asked anew at each slot request, for a run starts
 * before either is so (the batch run ahead of its turn). No hint read: false.
 */
export function windowWaitsOn(ref: string): boolean {
  let named: z.infer<typeof Ref>
  try {
    named = Ref.parse(JSON.parse(ref))
  } catch {
    return false
  }
  const line = lineOf(named)
  if (line.awaited() === named.entry) return true
  const batch = line.batch()
  if (!batch || batch.verdict || batch.members.at(-1)?.entry !== named.entry) return false
  return batch.members.slice(0, -1).some((member) => line.live(member.entry))
}

/** The heads of the line in `queue`, for the land whose entry is `entry`. A failed read or write only costs the time saved. */
export function lineOf(input: { queue: string; heads: string; entry: string }): Line {
  const { queue, heads, entry } = input
  const batchFile = `${heads}.batch`
  const passedFile = `${heads}.passed`
  const awaitedFile = `${heads}.awaited`
  /** A killed land's entry stays until someone behind it looks, so its process is asked. */
  const live = (of: string) => entryAlive(queue, of)
  /** A land that was killed left its head behind. */
  const sweep = () => {
    for (const name of readdirSync(heads))
      if (!live(name.replace(/^\./, ''))) rmSync(join(heads, name), { force: true })
  }
  /** Renamed in, so a reader never sees half of one. */
  const put = (file: string, part: string, value: unknown) => {
    writeFileSync(part, JSON.stringify(value))
    renameSync(part, file)
  }
  const read = <T>(file: string, schema: z.ZodType<T>): T | undefined => {
    try {
      return schema.safeParse(JSON.parse(readFileSync(file, 'utf8'))).data
    } catch {
      return undefined
    }
  }
  const setBatch: SetBatch = (batch) => {
    try {
      if (batch) put(batchFile, `${batchFile}.${entry}`, batch)
      else rmSync(batchFile, { force: true })
      return true
    } catch {
      // each land then proves its own head
      return false
    }
  }
  const line: Line = {
    entry,
    ref: JSON.stringify({ queue, heads, entry }),
    awaitOwnRun() {
      try {
        put(awaitedFile, `${awaitedFile}.${entry}`, entry)
      } catch {
        // its steps then wait in line as any other
      }
    },
    awaited: () => read(awaitedFile, z.string()),
    ahead: [],
    held: false,
    behind() {
      try {
        // the names sort by when each asked, as `waitersAhead` reads them
        return readdirSync(queue)
          .filter((name) => !name.startsWith('.') && name > entry && live(name))
          .toSorted()
      } catch {
        return []
      }
    },
    live,
    // a land that was killed leaves its head file until the next publish: its entry says whether it still stands in line
    headOf: (of) => (live(of) ? read(join(heads, of), Published) : undefined),
    publish(head) {
      try {
        if (!head) {
          rmSync(join(heads, entry), { force: true })
          return
        }
        mkdirSync(heads, { recursive: true })
        sweep()
        put(join(heads, entry), join(heads, `.${entry}`), head)
      } catch {
        // the land behind waits for its own run in the window, as it did before
      }
    },
    batch: () => read(batchFile, Batch),
    passed: () => read(passedFile, z.array(z.string())) ?? [],
    recordPassed(entries) {
      if (entries.length === 0) return
      try {
        const known = read(passedFile, z.array(z.string())) ?? []
        put(passedFile, `${passedFile}.${entry}`, [...new Set([...known, ...entries])])
      } catch {
        // a later batch may pass them again
      }
    },
    holdBatch(change) {
      // not a `.lock` name: the self-watch reads those in this directory as deploy locks
      const hold = `${batchFile}.hold`
      for (let attempt = 0; attempt < HOLD_TRIES; attempt++) {
        const outcome = tryTake(hold)
        if (outcome === 'taken') {
          try {
            return change(setBatch)
          } finally {
            releaseLock(hold)
          }
        }
        if (typeof outcome === 'object' && 'failed' in outcome && !outcome.transient) return false
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, HOLD_RETRY_MS)
      }
      return false
    },
    order(ahead) {
      const batch = line.batch()
      // while the fix of a red default branch stands, no batch goes past it, green ones too (the guard would refuse them), nor holds it up
      if (!batch || batch.verdict === 'red' || [...ahead, entry].some(isFixEntry)) return ahead
      const members = batch.members.map((member) => member.entry).filter(live)
      const own = members.indexOf(entry)
      return own === -1
        ? [...new Set([...ahead, ...members.filter((other) => other !== entry)])]
        : members.slice(0, own)
    },
  }
  return line
}
