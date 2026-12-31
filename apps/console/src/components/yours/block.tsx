import { Status, Swatch } from 'basalt-ui/ui/status'
import { DividedItem, DividedList, EmptyState, Section, usePhone } from 'basalt-ui/page'
import { Link, linkOptions } from '@tanstack/react-router'
import type { SettledModel } from '@software-factory/contract'
import { useFormat } from 'basalt-ui'
import { BASALT, groupTokens } from 'basalt-ui/tokens'
import tokens from '@/basalt.tokens'
import { cn } from 'basalt-ui/core/cn'
import { Part } from '@/components/overview/part'
import { drawerLink, pageLink } from '@/components/yours/link'
import type { Yours } from '@/lib/now'
import { open, type Reading } from '@/lib/sealed'

const DOT = groupTokens('console', tokens.series.console).s1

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
            <DividedList label="Yours" padding="none">
              {lines.map((line) => {
                // an end within a day is what asks for him now
                const ends = old ? null : line.ends
                return (
                  <DividedItem key={line.id}>
                    {/* what he has to do is never cut: a second line where it does not fit one */}
                    <Link
                      {...to(line.id)}
                      // j and k step through the rows
                      data-keynav=""
                      className="flex min-h-8 flex-wrap items-center gap-x-3 rounded-sm py-1 focus-ring hover:bg-accent pointer-coarse:min-h-11"
                    >
                      <Swatch color={ends ? BASALT.warn : DOT} className="shrink-0" />
                      <span data-testid="yours-act" className="min-w-56 flex-1 wrap-anywhere">
                        {line.act}
                      </span>
                      {/* on a narrow screen these drop to a line of their own, so the words keep their width */}
                      <span className="ml-auto flex shrink-0 items-center gap-3">
                        {ends ? <Status tone="warn">{`Ends ${f.time(new Date(ends))}`}</Status> : null}
                        {line.product === null ? null : <span className="text-muted-foreground">{line.product}</span>}
                        {line.time === null ? null : (
                          <span className="text-muted-foreground tabular-nums">{line.time}</span>
                        )}
                      </span>
                    </Link>
                  </DividedItem>
                )
              })}
            </DividedList>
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
