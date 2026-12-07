import type { DoneLine } from '@software-factory/contract'
import { CheckCircleIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { shotState } from 'basalt-ui/data'
import { useSizeClass } from 'basalt-ui/page'
import { Card, CardBand, CardPhase, Inset } from 'basalt-ui/ui/card'
import { SinceRow } from '@/components/kit'
import { doneGroups, groupCount, moreWords, totalWords, upkeepLine, windowLabel, windowStart } from '@/lib/done-page'
import { numberOf } from '@/lib/flow'
import { useDone } from '@/queries/done'

const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

function Line({ line, now, side }: { line: DoneLine; now: number; side: 'right' | 'bottom' }) {
  const id = String(numberOf(line.issue))
  return (
    <li className="min-w-0">
      <SinceRow
        icon={CheckCircleIcon}
        tone="good"
        outcome="Shipped"
        happened={`Plan row ${line.row} of ${line.project} shipped.`}
        title={line.title}
        number={id}
        project={line.project === line.product ? null : line.project}
        at={line.at}
        now={now}
        side={side}
      >
        <Link to="/issues/$id" params={{ id }} className={`${LINK} text-sm underline`}>
          Open the Issue
        </Link>
      </SinceRow>
    </li>
  )
}

/** What was done in the server's fixed window: the planned completions by product, the upkeep as one line. */
export function DoneCard({ now }: { now: number }) {
  const query = shotState(useDone())
  const compact = useSizeClass() === 'compact'
  const side = compact ? 'bottom' : 'right'
  const data = query.data
  const planned = data ? doneGroups(data.planned) : null
  return (
    <Card flush data-testid="pulse-done" data-shot="pulse-done" className="min-w-0">
      <div title={data ? windowStart(data.from) : undefined}>
        <CardBand
          title={windowLabel(data?.from, now)}
          headingLevel={2}
          wrap
          {...(data ? { subtitle: totalWords(data.totals) } : {})}
          info={`${data ? `${windowStart(data.from)}. ` : ''}What closed from 07:00 yesterday until now, read every 5 minutes: a fixed window, not your last visit. Planned work lists eight rows, the products taking turns with their newest; every other shipped Issue is upkeep, counted by where it came from. Failed counts the Issues whose watch found a regression.`}
        />
      </div>
      <CardPhase phase={query} className="flex flex-col" skeleton={{ height: compact ? 436 : 272 }}>
        <Inset className="grow">
          {data && planned ? (
            <div className="@container flex flex-col gap-2 py-3 pr-3">
              {data.totals.shipped === 0 ? (
                <p className="px-1.5 text-sm text-muted-foreground">
                  Nothing has shipped in this window.{' '}
                  <Link to="/work" className={`${LINK} inline-flex min-h-6 items-center underline`}>
                    Open Work
                  </Link>
                </p>
              ) : (
                <>
                  {/* two columns flow the products without row gaps; a third would cut the titles at 1800 and 1180 */}
                  {planned.groups.length === 0 ? (
                    <p className="px-1.5 text-sm text-muted-foreground">No plan row shipped in this window.</p>
                  ) : (
                    <div className="gap-x-6 @wide:columns-2">
                      {planned.groups.map((group) => (
                        <section
                          key={group.product}
                          aria-label={group.product}
                          className="flex min-w-0 break-inside-avoid flex-col gap-1 pb-2"
                        >
                          <p className="px-1.5 text-xs text-muted-foreground">
                            {group.product} <span className="tabular-nums">{groupCount(group)}</span>
                          </p>
                          <ul className="grid">
                            {group.lines.map((line) => (
                              <Line key={line.issue} line={line} now={now} side={side} />
                            ))}
                          </ul>
                        </section>
                      ))}
                    </div>
                  )}
                  {planned.more > 0 ? (
                    <Link
                      to="/work"
                      search={{ state: 'closed' } as never}
                      className={`${LINK} inline-flex min-h-6 items-center self-start px-1.5 text-sm underline`}
                    >
                      {moreWords(planned.more)}
                    </Link>
                  ) : null}
                  <p className="px-1.5 text-sm text-muted-foreground tabular-nums">{upkeepLine(data.upkeep)}</p>
                </>
              )}
            </div>
          ) : null}
        </Inset>
      </CardPhase>
    </Card>
  )
}
