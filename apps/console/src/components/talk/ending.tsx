import type { ThreadView } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { Facts } from 'basalt-ui/page'
import { LeftCard } from '@/components/library/left-card'
import { endingLines } from '@/lib/talk'

const NAMES = { out: 'What came out', waits: 'What waits for a date', yours: 'Left for you' } as const

/** The three lines an ending writes, each under its name. */
export function EndingLines({ text }: { text: string }) {
  const lines = endingLines(text)
  if (!lines) return <p className="min-w-0 wrap-anywhere whitespace-pre-line">{text}</p>
  // narrower than the two-column tier of Facts: the three lines stand under one another
  return (
    <div className="max-w-md min-w-0 wrap-anywhere" data-testid="talk-ending" data-shot="talk-ending">
      <Facts rows={(['out', 'waits', 'yours'] as const).map((key) => ({ label: NAMES[key], value: lines[key] }))} />
    </div>
  )
}

/** The last entry of an ended chat: where it went on, or its three lines and what it left. */
export function Ending({ thread, ended }: { thread: number; ended: NonNullable<ThreadView['ended']> }) {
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
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {ended.lines === null ? null : <EndingLines text={ended.lines} />}
      <LeftCard of={{ chat: String(thread) }} />
    </div>
  )
}
