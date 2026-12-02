import {
  OPEN_ISSUE_STATES,
  REASON_COUNT_WORDS,
  type FlowModel,
  type ReasonCount,
  REASONS,
  reasonOf,
  type Standing,
  type WorkInput,
} from '@software-factory/contract'

export const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

/** A count as the table words it, with a capital: Not started, In work, Checking. */
export const countLabel = (count: ReasonCount): string => capital(REASON_COUNT_WORDS[count])

/** What a lozenge shows of an open Issue: Running when a lead works on it now, else the count it is in; null for a closed one (no `stands`). */
export const standingState = (stands: Standing | null | undefined): 'running' | ReasonCount | null =>
  !stands ? null : stands.count === 'inWork' && stands.reason === REASONS.working.word ? 'running' : stands.count

/** The reason an open Issue shows, from the contract's table ("On you", "The host"); null for a closed one. */
export function reasonSentence(input: WorkInput): string | null {
  const row = reasonOf(input)
  return row ? capital(row.word) : null
}

/** A reason and how many open Issues stand under it. */
export interface Reason {
  word: string
  count: number
}

/** The reasons of each count, the largest first. */
export type Reasons = Record<ReasonCount, Reason[]>

/** "your switch: argo set to drain": the owner's drain, naming what it holds back. */
export const drainWords = (scope: string): string => `your switch: ${scope} set to drain`

/**
 * The open Issues of the flow read by the count they are in and the table's reason they stand under, the largest first. A
 * drain names its project (or the whole queue) as the owner's switch. Running is no reason: it is In work's share. `own` limits it to the repos a page owns.
 */
export function reasonsOf(
  data: Pick<FlowModel, 'states' | 'queueStates'>,
  own: (repo: string) => boolean = () => true,
): Reasons {
  const tally: Record<ReasonCount, Map<string, number>> = {
    notStarted: new Map(),
    inWork: new Map(),
    checking: new Map(),
  }
  for (const state of OPEN_ISSUE_STATES) {
    for (const issue of data.states[state].issues) {
      if (!own(issue.repo)) continue
      const row = reasonOf({ state, waitReason: issue.waitReason, queueKind: issue.queue?.kind ?? null })
      // running is In work's own share, shown beside the count: the reasons are what the rest waits on
      if (!row || row.kind === 'working') continue
      const word =
        row.kind === 'drain'
          ? drainWords(data.queueStates.global === 'drain' ? 'the whole queue' : issue.repo)
          : row.word
      const counts = tally[row.count]
      counts.set(word, (counts.get(word) ?? 0) + 1)
    }
  }
  const sorted = (counts: Map<string, number>): Reason[] =>
    [...counts]
      .map(([word, count]) => ({ word, count }))
      .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
  return {
    notStarted: sorted(tally.notStarted),
    inWork: sorted(tally.inWork),
    checking: sorted(tally.checking),
  }
}

/** "your switch: argo set to drain 18, the host 2": the largest reasons of a count. */
export const reasonWords = (reasons: readonly Reason[], limit = 2): string =>
  reasons
    .slice(0, limit)
    .map((reason) => `${reason.word} ${reason.count}`)
    .join(', ')
