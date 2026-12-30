import { CaretDownIcon, CaretUpIcon } from '@phosphor-icons/react'
import { cn } from 'basalt-ui/core/cn'
import { Button } from 'basalt-ui/ui/button'
import { useState } from 'react'
import type { ReadIssueDetail } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { Facts, Section } from 'basalt-ui/page'
import { ChainGroup, Decided, LeftOver } from '@/components/change/parts'
import { durationWords } from '@/components/kit/step-rail'
import type { ChangeEntry } from '@/lib/change-entry'
import { filedFacts, leftOver, saidOf, shippedOf } from '@/lib/change-page'
import { originWords } from '@/lib/issue'
import { chainAround, sizeLetter } from '@/lib/issue-page'
import { planPage } from '@/lib/plan-page'
import { useChain } from '@/queries/work'
import { Ago } from './ago'
import { ProjectChip } from './project-chip'
import { LINK_CLASS, SourceLink } from './source-link'

/** A link of the side that a thumb can hit. */
const TAP_LINK = `${LINK_CLASS} inline-flex min-h-6 items-center pointer-coarse:min-h-11`

type Issue = ReadIssueDetail

const count = (helpers: number) => (helpers === 1 ? '1 helper' : `${helpers} helpers`)

/** His own words, cut at three lines; the rest is one press away. */
function Said({ words }: { words: string }) {
  const [open, setOpen] = useState(false)
  const [cut, setCut] = useState(false)
  const measure = (node: HTMLParagraphElement | null) => {
    if (!node) return
    const observer = new ResizeObserver(() => setCut(node.scrollHeight > node.clientHeight))
    observer.observe(node)
    return () => observer.disconnect()
  }
  return (
    <>
      <p ref={measure} className={cn('whitespace-pre-wrap wrap-anywhere', !open && 'line-clamp-3')}>
        {words}
      </p>
      {cut || open ? (
        <Button variant="ghost" size="sm" className="self-start" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <CaretUpIcon aria-hidden="true" /> : <CaretDownIcon aria-hidden="true" />}
          {open ? 'Less' : 'Show all'}
        </Button>
      ) : null}
    </>
  )
}

/** The plan it was filed into and what it waits on and blocks. */
function Around({ issue }: { issue: Issue }) {
  const chain = useChain()
  const around = chain.data ? chainAround({ chain: chain.data, ref: issue.ref }) : null
  const linked = around !== null && around.blockedBy.length + around.blocks.length > 0
  // the holder of the repo's claim is no chain edge
  const holder = issue.heldBy
  const held = holder === null ? null : chain.data?.nodes.find((node) => node.id === `issue_${holder}`)
  if (!linked && holder === null && !issue.plan && !chain.isError) return null
  return (
    <Section divided title={issue.plan ? 'Its plan' : 'Around it'}>
      <div className="flex flex-col gap-4 text-sm">
        {issue.plan ? (
          <Link {...planPage(issue.plan)} className={TAP_LINK}>
            {issue.plan.split('/').at(-1)}
          </Link>
        ) : null}
        {chain.isError && !chain.data ? <p className="text-muted-foreground">The Chain did not load.</p> : null}
        {holder === null ? null : (
          <div className="flex flex-col gap-1">
            <p className="text-muted-foreground">Waits behind</p>
            <Link to="/issues/$id" params={{ id: String(holder) }} className={TAP_LINK}>
              {held?.title ?? 'Another change'}
            </Link>
          </div>
        )}
        {around ? (
          <>
            <ChainGroup title="Waits on" links={around.blockedBy} />
            <ChainGroup title="Blocks" links={around.blocks} />
          </>
        ) : null}
        {linked ? (
          <Link to="/work/chain" className={TAP_LINK}>
            Open Chain
          </Link>
        ) : null}
      </div>
    </Section>
  )
}

/** What it is and who worked on it. */
function About({ issue, entry, now }: { issue: Issue; entry: ChangeEntry; now: number }) {
  const filed = issue.triage[0]
  const value = (label: string) => entry.facts.find((fact) => fact.label === label)?.value ?? null
  const agent = value('Agent')
  const here = value('Here')
  const cost = value('Cost')
  const took = issue.state === 'closed' && issue.insights.workingMs > 0 ? issue.insights.elapsedMs : null
  const helpers = issue.insights.subagents
  const rows: { label: string; value: React.ReactNode }[] = [
    { label: 'Project', value: <ProjectChip name={issue.repoName} /> },
    ...(issue.kind ? [{ label: 'Kind', value: <span className="capitalize">{issue.kind}</span> }] : []),
    ...(issue.size ? [{ label: 'Size', value: sizeLetter(issue.size) }] : []),
    ...(filed
      ? [
          {
            label: 'Origin',
            value: (
              <span className="flex flex-wrap items-center gap-x-3">
                {originWords(filed.origin)}
                <SourceLink href={filed.link}>Source</SourceLink>
              </span>
            ),
          },
        ]
      : []),
    { label: 'Filed', value: <Ago iso={issue.createdAt} now={now} /> },
    ...(took === null ? [] : [{ label: 'Took', value: durationWords(took) }]),
    ...(here === null ? [] : [{ label: 'Here', value: here }]),
    ...(agent ? [{ label: 'Agent', value: helpers > 0 ? `${agent}, with ${count(helpers)}` : agent }] : []),
    ...(cost === null ? [] : [{ label: 'Cost', value: cost }]),
    ...(issue.orderedBy
      ? [
          {
            label: 'Chat',
            value: (
              <Link to="/chats/$id" params={{ id: String(issue.orderedBy.thread) }} className={TAP_LINK}>
                {issue.orderedBy.title}
              </Link>
            ),
          },
        ]
      : []),
  ]
  return (
    <Section divided title="About it">
      {/* one column of labels: the list takes two from the regular width on */}
      <div className="max-w-96">
        <Facts rows={rows} />
      </div>
    </Section>
  )
}

/**
 * Beside the change: what he said, why, what was decided for him, what is left over and what it is. `children` are the
 * folds a running change keeps here, its main column being its agent's.
 */
export function ChangeSide({
  issue,
  entry,
  now,
  running,
  children,
}: {
  issue: Issue
  entry: ChangeEntry
  now: number
  running?: boolean
  children?: React.ReactNode
}) {
  const said = saidOf(issue, now)
  const ship = shippedOf(issue)
  const left = leftOver(ship)
  const decided = ship?.decided ?? []
  const why = issue.why ?? (filedFacts(issue).why.join(' ') || null)
  return (
    <aside aria-label="About this change" className="flex min-w-0 flex-col gap-8">
      {said.length > 0 ? (
        <Section divided title="What you said">
          <ul className="flex flex-col gap-3 text-sm">
            {said.map((one) => (
              <li key={one.key} className="flex flex-col gap-1">
                <Said words={one.words} />
                <p className="text-xs text-muted-foreground">{one.at}</p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {why && (running || why !== entry.result) ? (
        <Section divided title="Why">
          <p className="text-sm">{why}</p>
        </Section>
      ) : null}
      {decided.length > 0 ? <Decided issue={issue} lines={decided} /> : null}
      {left.length > 0 ? <LeftOver issue={issue} lines={left} /> : null}
      <Around issue={issue} />
      <About issue={issue} entry={entry} now={now} />
      {children}
    </aside>
  )
}
