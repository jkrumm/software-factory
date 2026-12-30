import { FLOW_LISTS, type FlowListKey } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { useControl } from 'basalt-ui'
import { Markdown } from 'basalt-ui/content'
import { EmptyState, Heading, Prose, Section } from 'basalt-ui/page'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { Part } from '@/components/overview/part'
import { flowFilters } from '@/lib/filters'
import type { FlowPicture } from '@/lib/flow-picture'
import { listTitle, shiftWords } from '@/lib/flow-room'
import type { Reading } from '@/lib/sealed'
import { useBudgetReading, useFlowListReading, useStandingReading } from '@/queries/now'

function Listed({ of }: { of: FlowListKey }) {
  return (
    <Part name="flow-list" reading={useFlowListReading(of)} height={320}>
      {({ total, rows, rest }) =>
        total === null ? (
          <p className="text-muted-foreground">The record of the deploys could not be read.</p>
        ) : (
          <div data-testid="flow-list" className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground tabular-nums">
              {total === '0' ? 'None within the last 24 hours.' : `${total} within the last 24 hours, newest first`}
            </p>
            <ul className="flex flex-col gap-3">
              {rows.map((row) => (
                <li key={row.key} className="flex min-w-0 flex-col">
                  {row.number === null ? (
                    <span className="text-sm">{row.title}</span>
                  ) : (
                    <Link
                      to="/issues/$id"
                      params={{ id: String(row.number) }}
                      className="rounded-sm text-sm font-medium focus-ring hover:underline"
                    >
                      {row.title}
                    </Link>
                  )}
                  <span className="text-xs text-muted-foreground tabular-nums">{row.words}</span>
                </li>
              ))}
            </ul>
            {rest ? <p className="text-sm text-muted-foreground tabular-nums">{rest}</p> : null}
          </div>
        )
      }
    </Part>
  )
}

/** The list one count of the picture counted. The address names it, so a link opens it. */
export function FlowListSheet() {
  const [asked] = useControl(flowFilters.field.list)
  const of = FLOW_LISTS.find((key) => key === asked)
  return (
    <Sheet state={flowFilters.field.list}>
      <SheetContent title={of ? listTitle(of) : 'List'}>
        {of ? <Listed of={of} /> : <p>The picture has no such list.</p>}
      </SheetContent>
    </Sheet>
  )
}

/** The parts of a charter stand under the sheet's own heading. */
const CHARTER_PARTS = {
  h2: ({ children }: { children?: ReactNode }) => (
    <div className="pt-4">
      <Heading level={3}>{children}</Heading>
    </div>
  ),
}

/** What its week has cost; a loop keeps no cost, so nothing is said for it. */
function Budget({ id }: { id: string }) {
  return (
    <Part name="flow-budget" reading={useBudgetReading(id)} height={20}>
      {(words) => (words === '' ? null : <p className="text-sm text-muted-foreground tabular-nums">{words}</p>)}
    </Part>
  )
}

function FromNear({ id, reading }: { id: string; reading: Reading<FlowPicture> }) {
  const near = useStandingReading(id)
  return (
    <div data-testid="flow-agent" className="flex flex-col gap-4">
      <Part name="standing-agent" reading={reading} height={96}>
        {({ standing }) => {
          const card = standing.find((one) => one.id === id)
          if (!card) return <EmptyState tier="line" cause="No standing agent has this name." />
          return (
            <div className="flex flex-col gap-1">
              <p className="text-lg font-semibold">{card.name}</p>
              <p className="text-sm text-muted-foreground tabular-nums">{card.stateWords}</p>
              {card.reason ? <p className="text-sm font-medium">{card.reason}</p> : null}
              {card.chartered ? <Budget id={card.id} /> : <p className="text-sm">{card.does}</p>}
              <p className="text-sm text-muted-foreground tabular-nums">
                {card.acts} {card.acts === 1 ? 'act' : 'acts'} in 24 hours
              </p>
            </div>
          )
        }}
      </Part>
      <Part name="standing-shifts" reading={near} height={320}>
        {({ shifts, charter }) => (
          <div className="flex flex-col gap-4">
            <Section divided title={charter === null ? 'Its last pass' : 'Its last shifts'}>
              {shifts.length === 0 ? (
                <EmptyState tier="line" cause="None on record yet." />
              ) : (
                <ul className="flex flex-col gap-3">
                  {shifts.map((shift) => (
                    <li key={shift.at} className="flex flex-col">
                      <span className="text-xs text-muted-foreground tabular-nums">{shift.words}</span>
                      <span className="text-sm">{shiftWords(shift.text)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            {charter === null ? (
              <p className="text-sm text-muted-foreground">
                It has no charter: it looks at set times and files what it finds as new work.
              </p>
            ) : (
              <Section divided title="Its charter">
                <Prose density="chat">
                  <Markdown contentTrust="untrusted" components={CHARTER_PARTS}>
                    {charter}
                  </Markdown>
                </Prose>
              </Section>
            )}
          </div>
        )}
      </Part>
    </div>
  )
}

/** A standing agent from near: its state, its last shifts and its charter. */
export function StandingSheet({ reading }: { reading: Reading<FlowPicture> }) {
  const [id] = useControl(flowFilters.field.agent)
  return (
    <Sheet state={flowFilters.field.agent}>
      <SheetContent title="Standing agent">{id === '' ? null : <FromNear id={id} reading={reading} />}</SheetContent>
    </Sheet>
  )
}
