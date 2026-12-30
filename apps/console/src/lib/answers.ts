import type { LibraryModel, ProjectPageModel, YoursModel } from '@software-factory/contract'
import type { DocumentKind } from './library.ts'
import { productionHeadline } from './project.ts'

// The first sentence of the pages whose read has none of its own: one sentence out of the read's figures, never written by an agent.

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** What a head says: the sentence, and the short facts under it (an empty one is left out). */
export interface Said {
  sentence: string
  facts?: (string | null)[]
}

/** What is new to him, and how much there is to read; on "By agents", that he needs none of it. */
export function libraryAnswer(
  { current, asks, past, agents }: Pick<LibraryModel, 'current' | 'asks' | 'past' | 'agents'>,
  { kind, product, newest }: { kind: DocumentKind; product: string; newest: (at: string) => string },
): Said {
  if (kind === 'agents')
    return {
      sentence:
        agents.count === 0
          ? 'Agents wrote no document for their own work'
          : `Agents wrote ${count(agents.count, 'document')} for their own work`,
      facts: ['Nothing here needs you. Yours are under the All tab.'],
    }
  const held = [
    ...new Map([...current.flatMap((plan) => plan.documents), ...asks].map((one) => [one.id, one])).values(),
  ]
  const fresh = held.filter((one) => one.mark === 'new')
  const minutes = fresh.reduce((sum, one) => sum + one.minutes, 0)
  const latest = held.reduce((at, one) => (one.at > at ? one.at : at), '')
  const kept = held.length + past.count
  const of = product ? ` of ${product}` : ''
  const sentence =
    kept === 0
      ? `No document${product ? ` of ${product}` : ''} is kept`
      : fresh.length === 0
        ? `You know every document${of}`
        : fresh.length === 1
          ? `One document${of} is new to you`
          : `${fresh.length} documents${of} are new to you`
  // one line: two sentences as two facts would read "read. · 58"
  const reading = minutes === 0 ? null : `Together ${count(minutes, 'minute')} to read.`
  const holds = latest ? `${kept} ${kept === 1 ? 'is' : 'are'} kept, the newest is from ${newest(latest)}.` : null
  return { sentence, facts: [[reading, holds].filter(Boolean).join(' ') || null] }
}

export function projectAnswer({ production, shipped }: Pick<ProjectPageModel, 'production' | 'shipped'>): Said {
  const week = shipped.days.reduce((sum, n) => sum + n, 0)
  return { sentence: productionHeadline(production).text, facts: [`${week} shipped in 7 days`] }
}

/** His list: what is his, and why its figures are grey (the last read failed, or the factory cannot check). */
export function yoursAnswer(
  { head, blindSince }: Pick<YoursModel, 'head' | 'blindSince'>,
  { readAt, time }: { readAt: number | null; time: (at: Date) => string },
): Said & { old: boolean } {
  const { count, sentence } = head
  return {
    sentence: (count === 0 ? `${sentence}.` : sentence).replace(/(\d+) /g, '$1\u00a0'),
    facts: [
      count === 0 ? null : 'Every question, errand and report that waits for you is here.',
      blindSince === null ? null : `I cannot check these since ${time(new Date(blindSince))}`,
      readAt === null ? null : `Read at ${time(new Date(readAt))}`,
    ],
    old: readAt !== null || blindSince !== null,
  }
}
