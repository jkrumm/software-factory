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

/** His list: one row per matter, in the read's order, with what it is and how long it takes. What was settled stands under it. */
export function YoursList({ yours, openId, now }: { yours: YoursModel; openId: string | undefined; now: number }) {
  const [entries] = useControl(outbox)
  const kept = new Set(entries.map((entry) => entry.matterId))
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="yours-list">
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
        'flex min-h-12 items-center gap-3 rounded-md px-2 py-2 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50',
        open && 'bg-accent',
      )}
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-primary" />
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="wrap-anywhere">{matter.act}</span>
        <span className="line-clamp-2 text-sm wrap-anywhere text-muted-foreground">{matterLine(matter)}</span>
        <span className="text-xs text-muted-foreground @wide:hidden">{where}</span>
        {kept ? <span className="text-sm">Goes when you are back online</span> : null}
        {matter.endsAt !== null && endsSoon(matter, now) ? (
          <span>
            <Lozenge tone="warn">{`Ends ${f.time(new Date(matter.endsAt))}`}</Lozenge>
          </span>
        ) : null}
      </span>
      <span className="hidden w-28 shrink-0 text-sm wrap-anywhere text-muted-foreground @wide:block">
        {matter.product}
      </span>
      <span className="hidden w-24 shrink-0 text-sm text-muted-foreground @wide:block">{KIND_WORD[matter.kind]}</span>
      <span className="shrink-0 text-right text-sm text-muted-foreground tabular-nums @wide:w-20">
        {matter.minutes === null ? 'no time' : `takes ${matter.minutes} min`}
      </span>
    </Link>
  )
}
