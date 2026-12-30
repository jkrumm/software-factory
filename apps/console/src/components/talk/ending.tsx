import type { ThreadView } from '@software-factory/contract'
import { planPage } from '@/lib/plan-page'
import { Link } from '@tanstack/react-router'
import { Facts } from 'basalt-ui/page'
import { LeftCard } from '@/components/library/left-card'
import { LINK } from '@/components/project/parts'
import { endingParts, type EndingPart, type EndingRowOf } from '@/lib/talk'

const NAMES = { out: 'What came out', waits: 'What waits', yours: 'Left for you' } as const

// inline, so a comma stays behind its link; the taller line on a phone holds the larger target without covering its neighbour
const RESULT = `${LINK} text-foreground underline underline-offset-2 pointer-coarse:py-1.5 pointer-coarse:leading-8`

export function Part({ part }: { part: EndingPart }) {
  if (part.link === null) return part.text
  if (part.link.to === 'issue')
    return (
      <Link to="/issues/$id" params={{ id: part.link.id }} className={RESULT}>
        {part.text}
      </Link>
    )
  if (part.link.to === 'artifact')
    return (
      <Link to="/artifacts/$id" params={{ id: part.link.id }} className={RESULT}>
        {part.text}
      </Link>
    )
  return (
    <Link
      {...(part.link.id.includes('/')
        ? planPage(part.link.id)
        : { to: '/projects/$name/plan', params: { name: part.link.id } })}
      className={RESULT}
    >
      {part.text}
    </Link>
  )
}

function Value({ value }: { value: string }) {
  // the parts of one stored line never move: its place is its key
  return endingParts(value).map((part, index) => <Part key={`${index}${part.text}`} part={part} />)
}

/** The lines an ending writes, each under its name; a line with nothing to say is not there. */
export function EndingLines({ rows }: { rows: readonly EndingRowOf[] }) {
  return (
    // narrower than the two-column tier of Facts: the lines stand under one another
    <div className="max-w-md min-w-0 wrap-anywhere" data-testid="talk-ending" data-shot="talk-ending">
      <Facts rows={rows.map((row) => ({ label: NAMES[row.key], value: <Value value={row.value} /> }))} />
    </div>
  )
}

/** The last entry of an ended chat: where it went on, or what is new in its closing lines and what it left. */
export function Ending({
  thread,
  ended,
  rows,
}: {
  thread: number
  ended: NonNullable<ThreadView['ended']>
  rows: readonly EndingRowOf[]
}) {
  if (ended.joinedInto !== null)
    return (
      <p className="text-sm" data-testid="talk-went-on">
        <Link
          to="/chats/$id"
          params={{ id: String(ended.joinedInto) }}
          className="text-foreground underline underline-offset-2 pointer-coarse:inline-block pointer-coarse:py-3"
        >
          {ended.why}
        </Link>
      </p>
    )
  const told = new Set(
    rows.flatMap((row) => endingParts(row.value).flatMap((part) => (part.link?.to === 'artifact' ? part.link.id : []))),
  )
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {rows.length > 0 ? (
        <EndingLines rows={rows} />
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="talk-ending">
          This chat ended. Write, and it goes on.
        </p>
      )}
      <LeftCard of={{ chat: String(thread) }} told={told} />
    </div>
  )
}
