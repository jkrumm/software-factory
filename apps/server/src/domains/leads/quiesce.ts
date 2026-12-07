import type { QuiesceProcess } from './ports.ts'
import type { SessionView } from './session.ts'

/** A lead whose Issue has waited this long, quiet, is dormant: past the hour its prompt cache is gone anyway. */
export const QUIESCE_AFTER_MS = 30 * 60_000
/** Failed resumes of a dormant session after which the lead is called gone. */
export const MAX_REVIVE_TRIES = 3

/**
 * The processes of a session: those that carry its `FACTORY_SESSION`, and everything below them. macOS does not show the
 * environment of a system binary, so the shell a tool runs in (`/bin/zsh -c 'factory land …; echo rc=$?'`) carries no
 * session, and without its descent the `factory land` under it reads as no child at all (Issue 5388). What a tagged
 * process reparented to launchd started is not followed: a server a test left behind is no work of the lead's.
 */
const treeOf = (processes: readonly QuiesceProcess[], session: string): QuiesceProcess[] => {
  const below = Map.groupBy(processes, (proc) => proc.ppid)
  const tagged = processes.filter((proc) => proc.session === session)
  const tree = new Set(tagged)
  // A Set yields what is added while it is walked, so this reaches every generation once.
  const walked = new Set(tagged.filter((proc) => proc.ppid !== 1))
  for (const proc of walked) {
    tree.add(proc)
    for (const child of below.get(proc.pid) ?? []) walked.add(child)
  }
  return [...tree]
}

/**
 * A process of the tree whose parent is in it too: a tool, a check or a lock the lead runs, which the hooks never report.
 * One of the program's `helpers` directly below the program's own process is none; whatever runs below a helper is.
 */
const childOf = (tree: readonly QuiesceProcess[], helpers: readonly string[]): QuiesceProcess | undefined => {
  const pids = new Set(tree.map((proc) => proc.pid))
  const roots = new Set(tree.filter((proc) => !pids.has(proc.ppid)).map((proc) => proc.pid))
  return tree.find((proc) => pids.has(proc.ppid) && !(roots.has(proc.ppid) && helpers.includes(proc.comm)))
}

/**
 * Whether the session runs anything below its own process and its program's helpers (`LeadProgram.helpers`): the one rule
 * quiescing and the held-wall route share.
 */
export const runsAChild = (
  processes: readonly QuiesceProcess[],
  session: string,
  helpers: readonly string[] = [],
): boolean => childOf(treeOf(processes, session), helpers) !== undefined

export type QuiesceVerdict = { quiesce: true } | { quiesce: false; why: string }

/**
 * Whether a waiting lead's `claude` may be ended now. Every `no` names the reason; the rule is pure, so it is read the same
 * on every pass.
 *  - the Issue waits with a reason that gave its claim up (a person, a timer, a dependency): a stall keeps its lead alive,
 *    and the steward acts on it;
 *  - the wait and the session have both been quiet for `afterMs`;
 *  - the session is `idle` at its prompt (not mid-turn, no background work in flight, no API error to resume) and its
 *    session id is known, which is what the wake resumes by;
 *  - its tree holds nothing else but its program's own helpers: a process that carries the lead's `FACTORY_SESSION`, or
 *    descends from one that does (`treeOf`), and has its parent in that tree is a child of the lead. A `factory merge-lock`, `deploy-lock` or `slot run`, a test, a build or a background shell is always
 *    one, so this covers the locks. The lead's own root process must be seen, or the table says nothing about its tree;
 *  - no slot is granted to a directory inside its worktree.
 */
export function quiesceVerdict(input: {
  now: Date
  afterMs: number
  session: string
  /** the Issue waits and its wait gave the claim up */
  waitingFree: boolean
  /** when the wait began; null when the history does not say */
  waitSince: Date | null
  view: SessionView
  /** null: the process table could not be read */
  processes: readonly QuiesceProcess[] | null
  /** the processes the lead's program keeps below its own (`LeadProgram.helpers`) */
  helpers?: readonly string[] | undefined
  /** the lead's worktree, null when the attempt has none recorded */
  worktree: string | null
  slotCwds: readonly string[]
}): QuiesceVerdict {
  const { view } = input
  if (!input.waitingFree) return { quiesce: false, why: 'its Issue is not in a wait that gave its claim up' }
  if (!input.waitSince) return { quiesce: false, why: 'the start of the wait is unknown' }
  if (view.state !== 'idle') return { quiesce: false, why: `its session is ${view.state}, not idle` }
  if (view.backgroundTasks) return { quiesce: false, why: 'background work is in flight in its session' }
  if (view.apiIncident) return { quiesce: false, why: 'its last turn ended on an API error' }
  if (!view.claudeSession) return { quiesce: false, why: 'its session id is not known' }
  const quietFrom = Math.max(input.waitSince.getTime(), view.lastEventAt?.getTime() ?? 0)
  if (input.now.getTime() - quietFrom < input.afterMs) return { quiesce: false, why: 'it has not waited long enough' }

  if (input.processes === null) return { quiesce: false, why: 'the process table could not be read' }
  const tree = treeOf(input.processes, input.session)
  if (!tree.some((proc) => !tree.some((other) => other.pid === proc.ppid)))
    return { quiesce: false, why: 'its process is not in the process table' }
  const child = childOf(tree, input.helpers ?? [])
  if (child) return { quiesce: false, why: `process ${child.pid} runs in its tree` }

  const inside = input.worktree
    ? input.slotCwds.find((cwd) => cwd === input.worktree || cwd.startsWith(`${input.worktree}/`))
    : undefined
  if (inside) return { quiesce: false, why: 'a slot is granted to its worktree' }
  return { quiesce: true }
}
