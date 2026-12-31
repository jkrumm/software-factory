import type { ReadIssueDetail } from '@software-factory/contract'
import { ArrowCounterClockwiseIcon, CaretDownIcon, HammerIcon } from '@phosphor-icons/react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Stepper } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList, Section, useSizeClass } from 'basalt-ui/page'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { changeMarkVariants, type ChangeState } from 'basalt-ui/ui/change-mark'
import { type ReactNode, useState } from 'react'
import { useActs } from '@/components/acts/context'
import { useThingActs } from '@/components/acts/use-thing-acts'
import { linkedWord, STATIONS } from '@/lib/change-entry'
import { splitDecided, splitLeft } from '@/lib/change-page'
import { productOfRepo } from '@/lib/for-picker'
import { issueNumber } from '@/lib/chain'
import { type ChainLink, foldedLinks } from '@/lib/issue-page'
import { atWorkQuery } from '@/queries/now'
import { useThreads } from '@/queries/threads'

/** The parts a change's panel and its page both draw. */

/** The product of a change, so a sentence for a new chat is put for it. */
const useProductOf = (issue: ReadIssueDetail) => productOfRepo(issue.repoName, useThreads().data?.on ?? [])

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

/** The six stations as words with their mark, for the line under a running change's title. */
export function StationLine({ at, here }: { at: number; here: string | null }) {
  // a phone says where it stands alone
  const narrow = useSizeClass() === 'compact'
  return (
    <ul aria-label="Stations" className="flex flex-wrap items-center gap-x-4 gap-y-1">
      {STATIONS.map((label, index) => {
        if (narrow && index !== at) return null
        const state: ChangeState = index < at ? 'shipped' : index === at ? 'working' : 'blocked'
        return (
          <li key={label} aria-current={index === at ? 'step' : undefined} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={changeMarkVariants({ state })} />
            <span className={cn(index === at && 'font-semibold text-foreground')}>{label}</span>
            {index === at && here !== null ? <span>{`for ${here}`}</span> : null}
          </li>
        )
      })}
    </ul>
  )
}

/** One line with its quiet act at the end. */
function ActLine({
  children,
  label,
  icon: Icon,
  onAct,
}: {
  children: ReactNode
  label: string | null
  icon: typeof HammerIcon
  onAct: () => void
}) {
  return (
    <span className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-sm">
      <span className="min-w-0 flex-1 basis-48 wrap-anywhere">{children}</span>
      {label === null ? null : (
        <Button variant="ghost" size="sm" onClick={onAct}>
          <Icon aria-hidden="true" />
          {label}
        </Button>
      )}
    </span>
  )
}

/** What the factory took for him on the ship, each with its way to say otherwise: the way back is said there only. */
export function Decided({ issue, lines }: { issue: ReadIssueDetail; lines: string[] }) {
  const { run } = useActs()
  const thing = { kind: 'change', number: issue.id } as const
  const { acts } = useThingActs(thing)
  // the change's own act exists once it is closed; before that (proving, partly shipped) the lines are said the same way
  const act = acts?.find((one) => one.id === 'differently')
  const product = useProductOf(issue)
  const say = (choice: string, revert: string | null) => {
    const back = revert === null ? '' : `; to revert: ${revert}`
    const text = `Do it differently (${issue.ref}: ${choice}${back}): `
    const does = { kind: 'box', thread: issue.orderedBy?.thread ?? null, product, text } as const
    run({ ...(act ?? { id: 'differently', label: 'Do it differently' }), does }, thing)
  }
  return (
    <Section divided title="Decided for you">
      <DividedList padding="compact">
        {lines.map((line) => {
          const { choice, revert } = splitDecided(line)
          return (
            <DividedItem key={line}>
              <ActLine
                label={act?.label ?? 'Do it differently'}
                icon={ArrowCounterClockwiseIcon}
                onAct={() => say(choice, revert)}
              >
                {choice}
              </ActLine>
            </DividedItem>
          )
        })}
      </DividedList>
    </Section>
  )
}

/** What is open and, under it, why: two lines, the rest behind the row. */
function LeftLine({ line }: { line: string }) {
  const [open, setOpen] = useState(false)
  const { what, why } = splitLeft(line)
  return (
    <Pressable size="row" className="w-full text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="flex min-w-0 flex-col">
        <span className={cn('wrap-anywhere', !open && (why === null ? 'line-clamp-2' : 'line-clamp-1'))}>{what}</span>
        {why === null ? null : (
          <span className={cn('wrap-anywhere text-muted-foreground', !open && 'line-clamp-1')}>{why}</span>
        )}
      </span>
    </Pressable>
  )
}

/** What the ship left undone, each with its way to order it: a sentence in the box of the change's chat. */
export function LeftOver({ issue, lines }: { issue: ReadIssueDetail; lines: string[] }) {
  const { run } = useActs()
  const thing = { kind: 'change', number: issue.id } as const
  const product = useProductOf(issue)
  const build = (line: string) =>
    run(
      {
        id: 'order-again',
        label: 'Build it',
        does: {
          kind: 'box',
          thread: issue.orderedBy?.thread ?? null,
          product,
          text: `Build: ${splitLeft(line).what}`,
        },
      },
      thing,
    )
  return (
    <Section divided title="Left over">
      <DividedList padding="compact">
        {lines.map((line) => (
          <DividedItem key={line}>
            <ActLine label="Build it" icon={HammerIcon} onAct={() => build(line)}>
              <LeftLine line={line} />
            </ActLine>
          </DividedItem>
        ))}
      </DividedList>
    </Section>
  )
}

export function ChainGroup({ title, links, fold }: { title: string; links: ChainLink[]; fold?: boolean }) {
  const [all, setAll] = useState(false)
  const { shown, rest } = fold && !all ? foldedLinks(links) : { shown: links, rest: [] }
  const work = useQuery({ ...atWorkQuery, enabled: links.some((link) => link.node.state === 'working') })
  if (links.length === 0) return null
  return (
    <Section divided title={title} headingLevel={3}>
      <DividedList padding="compact">
        {shown.map((link) => {
          const number = issueNumber(link.node)
          return (
            <DividedItem key={link.node.id}>
              <span
                className="flex items-start justify-between gap-3 text-sm"
                // a press anywhere on the row is the change's press, as on its link (lib/thing.ts thingOfElement)
                data-thing-row={number ? '' : undefined}
              >
                {number ? (
                  <Link to="/issues/$id" params={{ id: number }} className="min-w-0">
                    {link.node.title}
                  </Link>
                ) : (
                  <span className="min-w-0">{link.node.title}</span>
                )}
                <span className="text-muted-foreground">
                  {linkedWord(
                    link.node,
                    work.data?.agents.find((one) => one.issue === link.node.id),
                  )}
                </span>
              </span>
            </DividedItem>
          )
        })}
      </DividedList>
      {rest.length > 0 ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll(true)}>
          <CaretDownIcon />
          {rest.every((link) => linkedWord(link.node) === 'Shipped') ? `${rest.length} shipped` : `${rest.length} more`}
        </Button>
      ) : null}
    </Section>
  )
}
