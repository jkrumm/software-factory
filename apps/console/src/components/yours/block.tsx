import { RowList } from 'basalt-ui/cards'
import { EmptyState, Section, usePhone } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { ClockIcon } from '@phosphor-icons/react'
import { Link, linkOptions } from '@tanstack/react-router'
import type { SettledModel } from '@software-factory/contract'
import { useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Part } from '@/components/overview/part'
import { drawerLink, pageLink } from '@/components/yours/link'
import type { Yours } from '@/lib/now'
import { open, type Reading } from '@/lib/sealed'

const HEAD_LINK =
  'inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 focus-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11'

/**
 * What is his, in the Overview's right column: the read's sentence and at most four matters. A click opens the matter's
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
      <Part name="yours" reading={reading} height={288} className="flex flex-col gap-2 text-sm">
        {({ sentence, lines }, { old }) => (
          <>
            {lines.length === 0 ? (
              <EmptyState tier="line" cause={sentence} />
            ) : (
              <RowList
                size={72}
                label="Yours"
                items={lines.map((line) => ({
                  key: line.id,
                  label: line.act,
                  // what he has to do is never cut: two lines, the second may be
                  labelLines: 2,
                  detail: line.ends === null ? line.line : `Ends ${f.time(new Date(line.ends))} · ${line.line}`,
                  // an end within a day is what asks for him now
                  ...(line.ends === null || old ? {} : { sign: { icon: ClockIcon, label: 'Ends soon', tone: 'warn' } }),
                  value: line.time === 'no time' ? line.time : `takes ${line.time}`,
                  href: navTarget(to(line.id)),
                }))}
              />
            )}
          </>
        )}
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
