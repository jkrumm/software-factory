import type {
  LibraryModel,
  NeedsModel,
  ProjectPageModel,
  PulseModel,
  ThreadsView,
  YoursModel,
} from '@software-factory/contract'
import { productionHeadline } from './project.ts'
import type { WorkState } from './work.ts'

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
  agents === 0 ? 'No agent is at work' : `${count(agents, 'agent')} at work`

export const changesAnswer = (changes: number): string =>
  changes === 0
    ? 'Nothing was changed on the machine yet'
    : `${count(changes, 'change')} to the machine in the last year`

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

/** The list also holds ended chats he has not looked at: those are not open. */
export function chatsAnswer({
  threads,
}: {
  threads: readonly Pick<ThreadsView['threads'][number], 'state'>[]
}): string {
  const open = threads.filter((chat) => chat.state !== 'ended').length
  return open === 0 ? 'No chat is open' : `${count(open, 'chat')} open`
}

export function projectAnswer({ production, shipped }: Pick<ProjectPageModel, 'production' | 'shipped'>): Said {
  const week = shipped.days.reduce((sum, n) => sum + n, 0)
  return { sentence: productionHeadline(production).text, facts: [`${week} shipped in 7 days`] }
}

/** The server's own headline: its first part is the sentence, the others are the facts. */
export function pulseAnswer({ headline }: Pick<PulseModel, 'headline'>): Said {
  const [first, ...rest] = headline.parts.map((part) => part.text)
  return { sentence: first ?? headline.line, facts: rest }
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
