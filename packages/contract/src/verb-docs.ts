import { VERB_DOCS_EDGES } from './verb-docs-edges.ts'
import { VERB_DOCS_LEAD } from './verb-docs-lead.ts'
import { VERB_DOCS_OWNER } from './verb-docs-owner.ts'

/**
 * The one table every verb index is to be printed from: for each `factory` verb its task, a line and a real example. Who may
 * call a generated verb is not written here: `generated/verb-callers.ts` carries it from the server's policy table, and
 * `verbIndex` never lists it to a caller that policy refuses. A hand-written verb states its callers, unchecked by policy.
 *
 * Grammar of a verb: `factory <noun> <verb> [id] [flags]`; an id is positional and takes `N` or `issue_N`.
 */

/** The caller classes of the server's policy table (`apps/server/src/api/policy.ts`, `CALLERS`; a test holds them equal). */
export const CALLER_CLASSES = ['owner', 'orchestrator', 'agent', 'machine', 'signal', 'read', 'member'] as const
export type CallerClass = (typeof CALLER_CLASSES)[number]

/** What a caller reaches for a verb to do: the heads of an index printed by task. */
export const VERB_TASKS = ['read', 'decide', 'wait', 'stop', 'land', 'file', 'plan', 'steer'] as const
export type VerbTask = (typeof VERB_TASKS)[number]

export const VERB_LINE_MAX = 60

/** One verb's entry, keyed by its command in the data files. */
export interface VerbEntry {
  task: VerbTask
  /** what it does, at most `VERB_LINE_MAX` characters */
  line: string
  /** one real command line, starting `factory <command>` */
  example: string
  /** the caller classes whose index lists it; a class not named never sees it, however policy reads */
  index?: readonly CallerClass[]
  /**
   * Who may call a hand-written verb (the CLI's own: `land`, `slot run`, `plan check`), which has no policy row of its own:
   * either the generated verb whose callers decide it (`retro` is `read retro`), or the classes, stated here. A generated
   * verb has neither: `VERB_CALLERS` holds its callers. A verb that has no source is listed to nobody.
   */
  callersLike?: string
  callers?: readonly CallerClass[]
}

export interface VerbDoc extends VerbEntry {
  /** `issue show`: the words after `factory` that name the verb */
  command: string
}

const assemble = (...tables: readonly Readonly<Record<string, VerbEntry>>[]): readonly VerbDoc[] => {
  const seen = new Set<string>()
  return tables.flatMap((table) =>
    Object.entries(table).map(([command, entry]) => {
      if (seen.has(command)) throw new Error(`verb-docs: "${command}" has two entries`)
      seen.add(command)
      return { command, ...entry }
    }),
  )
}

export const VERB_DOCS: readonly VerbDoc[] = assemble(VERB_DOCS_LEAD, VERB_DOCS_OWNER, VERB_DOCS_EDGES)

/**
 * The lines of one caller's index. A verb is listed when its entry names the caller and the server's policy lets the caller
 * in: its own `callers`, or those of `VERB_CALLERS` under its command or the one its `callersLike` names; a verb with no
 * such source is listed to nobody.
 * An agent's index is grouped by task, the others' by noun; both sorted, one line per verb.
 */
export function verbIndex(input: {
  caller: CallerClass
  docs: readonly VerbDoc[]
  callers: Readonly<Record<string, readonly string[]>>
}): string[] {
  const { caller, docs, callers } = input
  const listed = docs.filter((doc) => {
    if (!doc.index?.includes(caller)) return false
    const allowed = doc.callers ?? callers[doc.callersLike ?? doc.command]
    return allowed?.includes(caller) === true
  })
  const byAgent = caller === 'agent'
  const heads = byAgent ? [...VERB_TASKS] : [...new Set(listed.map((doc) => doc.command.split(' ')[0] ?? ''))].sort()
  return heads.flatMap((head) => {
    const own = listed
      .filter((doc) => (byAgent ? doc.task === head : doc.command.split(' ')[0] === head))
      .sort((a, b) => a.command.localeCompare(b.command))
    return own.length ? [`${head}:`, ...own.map((doc) => `  ${doc.command}: ${doc.line}`)] : []
  })
}
