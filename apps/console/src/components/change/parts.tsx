import type { ReadIssueDetail } from '@software-factory/contract'
import { ArrowCounterClockwiseIcon, HammerIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { Stepper } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useActs } from '@/components/acts/context'
import { useThingActs } from '@/components/acts/use-thing-acts'
import { STATIONS } from '@/lib/change-entry'
import { issueNumber } from '@/lib/chain'
import type { ChainLink } from '@/lib/issue-page'

/** The parts a change's panel and its page both draw. */

/** The six stations as a strip: what is behind it, where it is, what is to come. */
export function Stations({ at }: { at: number }) {
  return (
    <div className="flex flex-col gap-1">
      <Stepper variant="bar" aria-label="Stations" steps={STATIONS.map((label) => ({ label }))} step={at} />
      {/* the strip names its steps for assistive technology already */}
      <ul aria-hidden="true" className="grid grid-cols-6 gap-1 text-xs text-muted-foreground">
        {STATIONS.map((label, index) => (
          <li key={label} className={cn(index === at && 'font-semibold text-foreground')}>
            {label}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Lines with one quiet act at the end of each. */
function ActLines({
  lines,
  label,
  icon: Icon,
  onAct,
}: {
  lines: readonly string[]
  label: string | null
  icon: typeof HammerIcon
  onAct: (line: string) => void
}) {
  return (
    <DividedList padding="compact">
      {lines.map((line) => (
        <DividedItem key={line}>
          <span className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-sm">
            <span className="min-w-0 flex-1 basis-48 wrap-anywhere">{line}</span>
            {label === null ? null : (
              <Button variant="ghost" size="sm" onClick={() => onAct(line)}>
                <Icon aria-hidden="true" />
                {label}
              </Button>
            )}
          </span>
        </DividedItem>
      ))}
    </DividedList>
  )
}

/** What the factory took for him on the ship, each with its way to say otherwise. */
export function Decided({ issue, lines }: { issue: ReadIssueDetail; lines: string[] }) {
  const { run } = useActs()
  const thing = { kind: 'change', number: issue.id } as const
  const { acts } = useThingActs(thing)
  const differently = acts?.find((act) => act.id === 'differently')
  return (
    <Section divided title="Decided for you">
      <ActLines
        lines={lines}
        label={differently ? differently.label : null}
        icon={ArrowCounterClockwiseIcon}
        onAct={() => differently && run(differently, thing)}
      />
    </Section>
  )
}

/** What the ship left undone, each with its way to order it: a sentence in the box of the change's chat. */
export function LeftOver({ issue, lines }: { issue: ReadIssueDetail; lines: string[] }) {
  const { run } = useActs()
  const thing = { kind: 'change', number: issue.id } as const
  return (
    <Section divided title="Left over">
      <ActLines
        lines={lines}
        label="Build it"
        icon={HammerIcon}
        onAct={(line) =>
          run(
            {
              id: 'order-again',
              label: 'Build it',
              does: { kind: 'box', thread: issue.orderedBy?.thread ?? null, product: null, text: `Build: ${line}` },
            },
            thing,
          )
        }
      />
    </Section>
  )
}

export function ChainGroup({ title, links }: { title: string; links: ChainLink[] }) {
  if (links.length === 0) return null
  return (
    <Section divided title={title} headingLevel={3}>
      <DividedList padding="compact">
        {links.map((link) => {
          const number = issueNumber(link.node)
          return (
            <DividedItem key={link.node.id}>
              <span className="flex items-start justify-between gap-3 text-sm">
                {number ? (
                  <Link to="/issues/$id" params={{ id: number }} className="min-w-0">
                    {link.node.title}
                  </Link>
                ) : (
                  <span className="min-w-0">{link.node.title}</span>
                )}
                <span className="text-muted-foreground">{link.closed ? 'Done' : 'Open'}</span>
              </span>
            </DividedItem>
          )
        })}
      </DividedList>
    </Section>
  )
}
