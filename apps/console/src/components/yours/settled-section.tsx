import { ArrowClockwiseIcon, CaretDownIcon, WarningCircleIcon } from '@phosphor-icons/react'
import type { SettledEntry } from '@software-factory/contract'
import { useRouterState } from '@tanstack/react-router'
import { useFormat, useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useState } from 'react'
import { Skeleton } from '@/components/kit/skeleton'
import { TONE_TEXT } from '@/components/kit/tone'
import { PAGE_LINES, sinceYesterday } from '@/lib/settled'
import { useSettled } from '@/queries/settled'
import { type Done, SettledRows } from './settled.tsx'

/**
 * "Settled without you" below the groups of the page Yours: since yesterday, at most six lines, "n more" unfolds the seven
 * days. Nothing here is new, unread or counted. A failed read keeps the last list and says when it was read.
 */
export function SettledSection() {
  const { data, error, dataUpdatedAt, refetch } = useSettled()
  const f = useFormat()
  const now = useNow(60_000)
  // a link to `/yours#settled` opens the seven days
  const linked = useRouterState({ select: (state) => state.location.hash === 'settled' })
  const [all, setAll] = useState(linked)
  const [done, setDone] = useState<ReadonlyMap<string, Done>>(new Map())
  const keep = (one: Done) => setDone((prior) => new Map(prior).set(one.entry.id, one))

  // the part keeps its place while it is read and when the read failed with nothing kept
  if (!data)
    return (
      <Section title="Settled without you">
        {error ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <WarningCircleIcon aria-hidden className={cn('size-4', TONE_TEXT.bad)} />
            Could not be read.
            <Button variant="ghost" size="sm" onClick={() => void refetch()}>
              <ArrowClockwiseIcon />
              Retry
            </Button>
          </p>
        ) : (
          <Skeleton height={96} />
        )}
      </Section>
    )

  // a line he pressed stays, also when the next read no longer holds it
  const gone = [...done.values()]
    .map((one) => one.entry)
    .filter((entry) => !data.entries.some((e) => e.id === entry.id))
  const entries: SettledEntry[] = [...data.entries, ...gone].toSorted((a, b) => b.at.localeCompare(a.at))

  if (entries.length === 0)
    return (
      <p className="text-sm text-muted-foreground" data-testid="settled" id="settled">
        Nothing was settled for you.
      </p>
    )

  const recent = sinceYesterday(entries, new Date(now)).slice(0, PAGE_LINES)
  const shown = all ? entries : recent
  const more = entries.length - recent.length + data.omitted
  return (
    <div data-testid="settled" id="settled">
      <Section title="Settled without you" summary={all ? 'in the last seven days' : 'since yesterday'}>
        {error ? <p className="text-sm text-muted-foreground">Read at {f.time(new Date(dataUpdatedAt))}</p> : null}
        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing since yesterday.</p>
        ) : (
          <SettledRows entries={shown} done={done} onDone={keep} />
        )}
        {more > 0 ? (
          <Button variant="ghost" size="sm" className="self-start justify-self-start" onClick={() => setAll(!all)}>
            <CaretDownIcon className={all ? 'rotate-180' : undefined} />
            {all ? 'Show fewer' : `${more} more`}
          </Button>
        ) : null}
        {all && data.omitted > 0 ? (
          <p className="text-xs text-muted-foreground">{data.omitted} older ones are not listed.</p>
        ) : null}
      </Section>
    </div>
  )
}
