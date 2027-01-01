import type { YoursModel } from '@software-factory/contract'
import { useControl, useFormat } from 'basalt-ui'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { useSizeClass } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Dot } from '@/components/dot'
import { pageLink } from '@/components/yours/link'
import { outbox } from '@/lib/outbox'
import { endsSoon, KIND_WORD, matterLine } from '@/lib/yours'
import { SettledSection } from './settled-section.tsx'

type Row = NonNullable<RowListProps['items']>[number]

/** His list: one row per matter, in the read's order, with what it is and how long it takes. What was settled stands under it. */
export function YoursList({ yours, openId, now }: { yours: YoursModel; openId: string | undefined; now: number }) {
  const f = useFormat()
  const phone = useSizeClass() === 'compact'
  const [entries] = useControl(outbox)
  const kept = new Set(entries.map((entry) => entry.matterId))
  const open = openId === undefined ? undefined : yours.matters.find((matter) => matter.ids.includes(openId))
  return (
    <div className="flex min-w-0 flex-col gap-8" data-testid="yours-list">
      {yours.matters.length === 0 ? null : (
        <RowList
          size={72}
          label="Your list"
          active={open?.id ?? null}
          items={yours.matters.map((matter): Row => {
            const ends = matter.endsAt !== null && endsSoon(matter, now) ? matter.endsAt : null
            // on a phone the part gives product and kind most of the second line, so they stand on one of their own
            const where = [matter.product, KIND_WORD[matter.kind]].filter((part) => part !== null).join(', ')
            const line = [
              ends === null ? null : `Ends ${f.time(new Date(ends))}`,
              kept.has(matter.id) ? 'Goes when you are back online' : null,
              matterLine(matter),
            ]
              .filter((part) => part !== null)
              .join(' · ')
            return {
              key: matter.id,
              label: matter.act,
              labelLines: 2,
              sign: { icon: Dot, label: ends ? 'Ends soon' : 'Yours', tone: ends ? 'warn' : 'accent' },
              detail: line,
              ...(phone ? { below: <p className="pb-2 text-xs text-muted-foreground">{where}</p> } : {}),
              ...(phone ? {} : { seat: KIND_WORD[matter.kind] }),
              ...(phone || matter.product === null ? {} : { place: matter.product }),
              value: matter.minutes === null ? 'no time' : `takes ${matter.minutes} min`,
              href: navTarget(pageLink(matter.id)),
              data: { 'data-peek': 'off' },
            }
          })}
        />
      )}
      <SettledSection />
    </div>
  )
}
