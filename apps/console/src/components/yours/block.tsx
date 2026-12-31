import { RowList, type RowListProps } from 'basalt-ui/cards'
import { EmptyState, Section, usePhone } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Link, linkOptions } from '@tanstack/react-router'
import type { SettledModel } from '@software-factory/contract'
import { useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Dot } from '@/components/dot'
import { Part } from '@/components/overview/part'
import { drawerLink, pageLink } from '@/components/yours/link'
import type { Yours } from '@/lib/now'
import { open, type Reading } from '@/lib/sealed'

type Row = NonNullable<RowListProps['items']>[number]

const HEAD_LINK =
  'inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 focus-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11'

/**
 * What is his, in the Overview's left column: at most four matters, one row each. A click opens the matter's
 * panel over the Overview; on a phone it leads to the page.
 */
export function YoursBlock({ reading, settled }: { reading: Reading<Yours>; settled: Reading<SettledModel> }) {
  const phone = usePhone()
  const f = useFormat()
  const to = (id: string) => (phone ? pageLink(id) : drawerLink(id))
  const known = open(reading)
  const first = known?.lines[0]
  return (
    <Section
      title="Yours"
      {...(known ? { count: known.count } : {})}
      end={
        <span className="flex flex-wrap items-center justify-end gap-x-4 text-sm">
          <SettledCount reading={settled} />
          {known?.more == null ? null : (
            <Link to="/yours" className={cn(HEAD_LINK, 'text-muted-foreground tabular-nums')}>
              {known.more}
            </Link>
          )}
          {first === undefined ? null : (
            // the sitting is dk-yours-sitting's: until then "now" begins with the first matter
            <Link {...to(first.id)} className={HEAD_LINK}>
              Do them now
            </Link>
          )}
        </span>
      }
    >
      <Part name="yours" reading={reading} height={128} className="text-sm">
        {({ sentence, lines }, { old }) =>
          lines.length === 0 ? (
            <EmptyState tier="line" cause={sentence} />
          ) : (
            // what he has to do is never cut: a row of 72, two lines where it does not fit one
            <RowList
              size={72}
              label="Yours"
              items={lines.map((line): Row => {
                // an end within a day is what asks for him now
                const ends = old ? null : line.ends
                return {
                  key: line.id,
                  label: line.act,
                  labelLines: 2,
                  sign: { icon: Dot, label: ends ? 'Ends soon' : 'Yours', tone: ends ? 'warn' : 'accent' },
                  ...(ends ? { detail: `Ends ${f.time(new Date(ends))}` } : {}),
                  ...(line.product === null ? {} : { place: line.product }),
                  ...(line.time === null ? {} : { value: line.time }),
                  href: navTarget(linkOptions(to(line.id))),
                }
              })}
            />
          )
        }
      </Part>
    </Section>
  )
}

/** "38 settled without you": they stand with their Undo on Yours. */
function SettledCount({ reading }: { reading: Reading<SettledModel> }) {
  return (
    <Part name="settled" reading={reading} height={16} stamp={false}>
      {({ entries, omitted }) =>
        entries.length + omitted === 0 ? null : (
          <Link
            {...linkOptions({ to: '/yours', hash: 'settled' })}
            className={cn(HEAD_LINK, 'text-muted-foreground tabular-nums')}
          >
            {entries.length + omitted} settled without you
          </Link>
        )
      }
    </Part>
  )
}
