import type { Matter, YoursModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useControl, useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { Lozenge } from '@/components/kit'
import { pageLink } from '@/components/yours/link'
import { outbox } from '@/lib/outbox'
import { endsSoon, KIND_WORD, matterLine } from '@/lib/yours'
import { SettledSection } from './settled-section.tsx'
import { TRACK } from './track.ts'

/** His list: one row per matter, in the read's order, with what it is and how long it takes. What was settled stands under it. */
export function YoursList({ yours, openId, now }: { yours: YoursModel; openId: string | undefined; now: number }) {
  const [entries] = useControl(outbox)
  const kept = new Set(entries.map((entry) => entry.matterId))
  return (
    <div className="@container flex min-w-0 flex-col gap-8" data-testid="yours-list">
      {yours.matters.length === 0 ? null : (
        <DividedList padding="none">
          {yours.matters.map((matter) => (
            <DividedItem key={matter.id}>
              <Row
                matter={matter}
                open={openId !== undefined && matter.ids.includes(openId)}
                kept={kept.has(matter.id)}
                now={now}
              />
            </DividedItem>
          ))}
        </DividedList>
      )}
      <SettledSection />
    </div>
  )
}

/** A matter: the act and one line, then the product, the kind and the minutes; an end within a day is amber with its time. */
function Row({ matter, open, kept, now }: { matter: Matter; open: boolean; kept: boolean; now: number }) {
  const f = useFormat()
  const where = [matter.product, KIND_WORD[matter.kind]].filter((part) => part !== null).join(', ')
  return (
    <Link
      {...pageLink(matter.id)}
      data-peek="off"
      data-keynav=""
      aria-current={open ? 'page' : undefined}
      className={cn(
        TRACK.row,
        'rounded-md outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50',
        open && 'bg-accent',
      )}
    >
      <span aria-hidden className={TRACK.sign}>
        <span aria-hidden className="size-2 rounded-full bg-primary" />
      </span>
      <span className={TRACK.name}>
        <span className="wrap-anywhere">{matter.act}</span>
        <span className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">{matterLine(matter)}</span>
        <span className="text-xs text-muted-foreground @regular:hidden">{where}</span>
        {kept ? <span className="text-sm">Goes when you are back online</span> : null}
        {matter.endsAt !== null && endsSoon(matter, now) ? (
          <span>
            <Lozenge tone="warn">{`Ends ${f.time(new Date(matter.endsAt))}`}</Lozenge>
          </span>
        ) : null}
      </span>
      <span className={TRACK.product}>{matter.product}</span>
      <span className={TRACK.kind}>{KIND_WORD[matter.kind]}</span>
      <span className={cn(TRACK.end, 'text-muted-foreground')}>
        {matter.minutes === null ? 'no time' : `takes ${matter.minutes} min`}
      </span>
    </Link>
  )
}
