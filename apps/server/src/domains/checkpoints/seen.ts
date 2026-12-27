/** What changed on an artifact or a collection since the owner last looked, as the store read it. */
export type ChangeFact =
  | { kind: 'new'; at: Date | null }
  | { kind: 'revised'; n: number; note: string | null; at: Date; title?: string }
  | { kind: 'reply'; quote: string; disposition: string; note: string | null; at: Date; title?: string }
  | { kind: 'page'; title: string; at: Date }

/** The owner's mark on one subject: the revision he had seen (null for a collection) and when. */
export interface SeenMark {
  revision: number | null
  at: Date
}

/** After this long with the new revision open, the revision before it is dropped: the page is then plain. */
export const OPENED_BEFORE_HOURS = 12

/** The newest revision the owner had open on the page, since when, and the one he had open before it. */
export interface OpenedMark {
  revision: number
  since: Date
  before: number | null
}

/**
 * The revision the changes up to `to` are counted from: the one he had open before this visit, whether or not this visit's
 * opening is stored yet. Null when he never opened the page; `to` itself when nothing is new to him.
 */
export function changesFrom(mark: OpenedMark | null, to: number, now: Date): number | null {
  if (!mark) return null
  if (mark.revision < to) return mark.revision
  // a newer one open elsewhere: this page still shows what was new up to its revision
  if (mark.revision > to) return mark.before !== null && mark.before < to ? mark.before : to
  const recent = now.getTime() - mark.since.getTime() <= OPENED_BEFORE_HOURS * 3_600_000
  return mark.before !== null && recent ? mark.before : to
}

/** One change in words, for the list the owner reads. */
export interface SeenChange {
  kind: ChangeFact['kind']
  text: string
  at: Date | null
}

/** What the list says about one subject: when the owner last looked (null: never) and what changed since. */
export interface ChangedSinceSeen {
  seenAt: Date | null
  changes: SeenChange[]
}

const QUOTE_MAX = 60

const short = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > QUOTE_MAX ? `${flat.slice(0, QUOTE_MAX - 1)}…` : flat
}

/** A change in words: "Revision 3: <its note>", "Reply to your comment on “…”: applied — <note>", "New page: <title>". */
function describeChange(fact: ChangeFact): SeenChange {
  switch (fact.kind) {
    case 'new':
      return { kind: 'new', text: 'Not opened yet', at: fact.at }
    case 'revised': {
      const text = `Revision ${fact.n}${fact.note ? `: ${fact.note}` : ''}`
      return { kind: 'revised', text: fact.title ? `${fact.title}: ${text}` : text, at: fact.at }
    }
    case 'reply': {
      const text = `Reply to your comment on “${short(fact.quote)}”: ${fact.disposition}${fact.note ? ` — ${fact.note}` : ''}`
      return { kind: 'reply', text: fact.title ? `${fact.title}: ${text}` : text, at: fact.at }
    }
    case 'page':
      return { kind: 'page', text: `New page: ${fact.title}`, at: fact.at }
  }
}

/** The subject's list entry: a subject with no mark is new, one with a mark lists what is newer than it. */
export function changedSince(mark: SeenMark | null, facts: readonly ChangeFact[]): ChangedSinceSeen {
  if (!mark) return { seenAt: null, changes: [describeChange({ kind: 'new', at: null })] }
  return { seenAt: mark.at, changes: facts.map(describeChange) }
}
