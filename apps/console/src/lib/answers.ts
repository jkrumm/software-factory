import type { LibraryModel, NeedsModel, ProjectPageModel, YoursModel } from '@software-factory/contract'
import { productionHeadline } from './project.ts'
import type { WorkState } from './work.ts'
import { NOW_WORDS } from '@software-factory/contract'

// The first sentence of the pages whose read has none of its own: one sentence out of the read's figures, never written by an agent.

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** What a head says: the sentence, and the short facts under it (an empty one is left out). */
export interface Said {
  sentence: string
  facts?: (string | null)[]
}

export function needsAnswer({ yours, intake }: Pick<NeedsModel['counts'], 'yours' | 'intake'>): Said {
  return {
    sentence: yours === 0 ? 'Nothing waits on you' : `${count(yours, 'thing')} ${yours === 1 ? 'needs' : 'need'} you`,
    facts: [intake === 0 ? null : `${intake} in intake`],
  }
}

export const deskAnswer = (errands: number): string =>
  errands === 0
    ? 'Nothing needs your hands'
    : `${count(errands, 'errand')} ${errands === 1 ? 'needs' : 'need'} your hands`

export const atWorkAnswer = (agents: number): string =>
  agents === 0 ? 'No agent is at work' : `${count(agents, 'agent')} ${NOW_WORDS.atWork.word}`

export function lookAnswer({ entries, minutes }: { entries: readonly unknown[]; minutes: number }): Said {
  if (entries.length === 0) return { sentence: 'Nothing new to look at' }
  return {
    sentence: `${count(entries.length, 'thing')} to look at`,
    facts: [minutes > 0 ? `About ${count(minutes, 'minute')} of reading` : null],
  }
}

/** The documents that hold now, over every plan. */
export function libraryAnswer({ current, asks }: Pick<LibraryModel, 'current' | 'asks'>): Said {
  const documents = current.reduce((sum, plan) => sum + plan.documents.length, 0)
  return {
    sentence: documents === 0 ? 'No current document' : count(documents, 'current document'),
    facts: [asks.length === 0 ? null : `${asks.length} ${asks.length === 1 ? 'asks' : 'ask'} for your answer`],
  }
}

export const readingAnswer = (forYou: number): string =>
  forYou === 0 ? 'Nothing is addressed to you' : `${count(forYou, 'document')} for you`

export function workAnswer({ held, closed, ...moving }: Record<WorkState, number>): Said {
  const open = Object.values(moving).reduce((sum, n) => sum + n, held)
  return {
    sentence: open === 0 ? 'No change is open' : `${count(open, 'change')} ${open === 1 ? 'is' : 'are'} open`,
    facts: [closed === 0 ? null : `${closed} closed in the last day`],
  }
}

export function projectAnswer({ production, shipped }: Pick<ProjectPageModel, 'production' | 'shipped'>): Said {
  const week = shipped.days.reduce((sum, n) => sum + n, 0)
  return { sentence: productionHeadline(production).text, facts: [`${week} shipped in 7 days`] }
}

/** His list: what is his, and why its figures are grey (the last read failed, or the factory cannot check). */
export function yoursAnswer(
  { head, blindSince }: Pick<YoursModel, 'head' | 'blindSince'>,
  { phone, readAt, time }: { phone: boolean; readAt: number | null; time: (at: Date) => string },
): Said & { old: boolean } {
  const { count: own, sentence } = phone ? head.here : head
  return {
    sentence: (own === 0 || phone ? `${sentence}.` : sentence).replace(/(\d+) /g, '$1\u00a0'),
    facts: [
      blindSince === null ? null : `I cannot check these since ${time(new Date(blindSince))}`,
      readAt === null ? null : `Read at ${time(new Date(readAt))}`,
    ],
    old: readAt !== null || blindSince !== null,
  }
}
