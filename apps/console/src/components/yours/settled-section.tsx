import { Loading } from '@/components/loading'
import { ArrowClockwiseIcon, CaretDownIcon, WarningCircleIcon } from '@phosphor-icons/react'
import type { SettledEntry } from '@software-factory/contract'
import { useRouterState } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { EmptyState, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useCallback, useState } from 'react'
import { TONE_TEXT } from '@/components/kit/tone'
import { Fold } from '@/components/kit'
import { PAGE_LINES } from '@/lib/settled'
import { useSettled } from '@/queries/settled'
import { type Done, SettledRows } from './settled.tsx'

/**
 * "Settled without you" below the matters: the seven days, what he may see differently first and what only agents notice
 * behind a fold, six lines of each before "n more". Nothing here is new, unread or counted as his. A failed read keeps the
 * last list and says when it was read.
 */
export function SettledSection() {
  const { data, error, dataUpdatedAt, refetch } = useSettled()
  const f = useFormat()
  // a link to `/yours#settled` brings the reader to it
  const linked = useRouterState({ select: (state) => state.location.hash === 'settled' })
  const scroll = useCallback(
    (node: HTMLDivElement | null) => {
      if (linked && node) node.scrollIntoView()
    },
    [linked],
  )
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
          <Loading height={96} />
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
      <div data-testid="settled" id="settled">
        <EmptyState tier="line" cause="Nothing was settled for you." />
      </div>
    )

  const seen = entries.filter((entry) => !entry.technical)
  const technical = entries.filter((entry) => entry.technical)
  return (
    <div data-testid="settled" id="settled" ref={scroll}>
      <Section title="Settled without you" summary="in the last seven days">
        {error ? <p className="text-sm text-muted-foreground">Read at {f.time(new Date(dataUpdatedAt))}</p> : null}
        {seen.length === 0 ? null : (
          <Section title="You may see it differently" headingLevel={3} count={seen.length}>
            <Group entries={seen} label="May differ" done={done} onDone={keep} />
          </Section>
        )}
        {technical.length === 0 ? null : (
          <Fold title="Technical" count={technical.length} quiet>
            <Group entries={technical} label="Technical" done={done} onDone={keep} />
          </Fold>
        )}
        {data.omitted > 0 ? (
          <p className="text-xs text-muted-foreground">{data.omitted} older ones are not listed.</p>
        ) : null}
      </Section>
    </div>
  )
}

/** The first six of a group and the way to the rest. */
function Group({
  entries,
  label,
  done,
  onDone,
}: {
  entries: readonly SettledEntry[]
  label: string
  done: ReadonlyMap<string, Done>
  onDone: (done: Done) => void
}) {
  const [all, setAll] = useState(false)
  const more = entries.length - PAGE_LINES
  return (
    <div className="grid min-w-0 gap-1">
      <SettledRows entries={all ? entries : entries.slice(0, PAGE_LINES)} label={label} done={done} onDone={onDone} />
      {more > 0 ? (
        <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => setAll(!all)}>
          <CaretDownIcon className={all ? 'rotate-180' : undefined} />
          {all ? 'Show fewer' : `${more} more`}
        </Button>
      ) : null}
    </div>
  )
}
