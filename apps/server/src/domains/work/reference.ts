import { ISSUE_OUTCOMES, QUEUE_REASON_MEANS, REASONS, REASON_COUNT_WORDS } from '@software-factory/contract'
import { ACTORS } from '../../kernel/events.ts'
import { EVENT_MEANS } from './event-means.ts'
import { EVENT_KINDS, PLAN_SENDS, SENDERS, THREAD_SENDS } from './events.ts'
import { type Edge, edges } from './explore.ts'
import { WAITS, WAIT_REASONS } from './issue.ts'

/**
 * The generated blocks of `docs/language.md`: the Issue machine as a table of state, event and next state, the waits, the
 * events, the queue reasons and the outcomes, each between its own markers and written from the contract. A hand edit inside
 * a block is undone by the generator, and `--check` (`apps/server/scripts/language-reference.ts`, in `make check`) fails on it.
 */
export const BLOCKS = ['machine', 'waits', 'events', 'reasons', 'outcomes'] as const
export type Block = (typeof BLOCKS)[number]

export const blockStart = (block: Block) =>
  `<!-- generated:${block}:start (apps/server/scripts/language-reference.ts: do not edit) -->`
export const blockEnd = (block: Block) => `<!-- generated:${block}:end -->`

const code = (word: string) => `\`${word}\``
const table = (header: readonly string[], rows: readonly (readonly string[])[]) => [
  `| ${header.join(' | ')} |`,
  `|${header.map(() => '-').join('|')}|`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
]

/** `woken (timer, wall)`: an event with the waits it enters or leaves; none named when it takes every wait. */
function labels(group: readonly Edge[]): string {
  const byKind = new Map<string, string[]>()
  for (const edge of group) {
    const reasons = byKind.get(edge.kind) ?? []
    if (edge.reason) reasons.push(edge.reason)
    byKind.set(edge.kind, reasons)
  }
  return [...byKind]
    .map(([kind, reasons]) =>
      reasons.length === 0 || reasons.length === WAIT_REASONS.length
        ? code(kind)
        : `${code(kind)} (${reasons.join(', ')})`,
    )
    .join(', ')
}

function machine(): string[] {
  const byPair = new Map<string, { from: string; to: string; group: Edge[] }>()
  for (const edge of edges()) {
    const key = `${edge.from}>${edge.to}`
    const found = byPair.get(key) ?? { from: edge.from, to: edge.to, group: [] }
    found.group.push(edge)
    byPair.set(key, found)
  }
  return table(
    ['State', 'Event', 'Next state'],
    [
      ['(new)', code('filed'), code('settling')],
      ...[...byPair.values()].map(({ from, to, group }) => [code(from), labels(group), code(to)]),
    ],
  )
}

const waits = (): string[] =>
  table(
    ['Wait', 'Exit', 'Stall', 'Ends'],
    WAIT_REASONS.map((reason) => {
      const wait = WAITS[reason]
      return [code(reason), wait.exit === 'person' ? 'a person' : 'no person', wait.stall ? 'yes' : 'no', wait.ends]
    }),
  )

const events = (): string[] =>
  table(
    ['Event', 'Means', 'Sent by'],
    EVENT_KINDS.map((kind) => [
      code(kind),
      EVENT_MEANS[kind],
      [
        ...ACTORS.filter((actor) => SENDERS[kind].includes(actor)),
        ...(PLAN_SENDS.includes(kind) ? ['`plan:<commit>`'] : []),
        ...(THREAD_SENDS.includes(kind) ? ['`thread:<n>`'] : []),
      ].join(', '),
    ]),
  )

const capital = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`

const reasons = (): string[] =>
  table(
    ['Queue reason', 'Means', 'Shown as', 'Count', 'Ended by'],
    (Object.keys(QUEUE_REASON_MEANS) as (keyof typeof QUEUE_REASON_MEANS)[]).map((kind) => {
      const row = REASONS[kind]
      return [code(kind), QUEUE_REASON_MEANS[kind], row.word, capital(REASON_COUNT_WORDS[row.count]), row.ends]
    }),
  )

const outcomes = (): string[] => [`Outcomes of \`closed\`: ${ISSUE_OUTCOMES.map(code).join(', ')}.`]

const WRITERS: Record<Block, () => string[]> = { machine, waits, events, reasons, outcomes }

/** One block as the document holds it, markers included. */
export const generated = (block: Block): string =>
  `${blockStart(block)}\n\n${WRITERS[block]().join('\n')}\n\n${blockEnd(block)}`

/** The document with every block rewritten; null when a block's markers are missing or out of order. */
export function withReference(document: string): string | null {
  let next = document
  for (const block of BLOCKS) {
    const start = next.indexOf(blockStart(block))
    const end = next.indexOf(blockEnd(block))
    if (start < 0 || end < start) return null
    next = next.slice(0, start) + generated(block) + next.slice(end + blockEnd(block).length)
  }
  return next
}
