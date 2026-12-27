import type { ReadIssueDetail } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { EventList, RowList, type RowListProps } from 'basalt-ui/cards'
import { Heading } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { WaitingStrip } from '@/components/issue/header'
import { BuildNext } from '@/components/overview/build-next'
import { Part } from '@/components/overview/part'
import { IssueGap } from '@/components/issue/view'
import { ItsWay } from '@/components/issue/way'
import { Lozenge } from '@/components/kit/lozenge'
import { issueNumber as chainNumber } from '@/lib/chain'
import { issueNumber } from '@/lib/needs'
import { type ChainLink, chainAround, lozengeStateOf, type Milestone, milestones, waitingOnYou } from '@/lib/issue-page'
import { useNow } from 'basalt-ui'
import { useIssue } from '@/queries/detail'
import { nextWords, queueViewOf } from '@/lib/queue'
import { useQueueReading } from '@/queries/now'
import { useChain } from '@/queries/work'

type Happened = Milestone & { at: string }

/** The last three milestones that have happened, in the order they came. */
const latestOf = (issue: ReadIssueDetail): Happened[] =>
  milestones(issue)
    .filter((row): row is Happened => row.at !== null)
    .slice(-3)

function ChainGroup({ title, links }: { title: string; links: ChainLink[] }) {
  if (links.length === 0) return null
  return (
    <RowList
      title={title}
      headingLevel={2}
      separator="hairline"
      bodyRows={links.length}
      items={links.map((link): RowListProps['items'][number] => {
        const key = link.node.id
        const label = link.node.title
        const value = link.closed ? 'Done' : 'Open'
        const number = chainNumber(link.node)
        if (!number) return { key, label, labelLines: 2, value }
        return {
          key,
          label,
          labelLines: 2,
          value,
          href: navTarget(linkOptions({ to: '/issues/$id', params: { id: number } })),
        }
      })}
    />
  )
}

/** "Build it next" for a change that stands in line; drawn for a queued one alone. */
function InLine({ issue }: { issue: string }) {
  const { reading } = useQueueReading()
  return (
    <Part name="in-line" reading={reading} height={32}>
      {(model, { old }) => {
        const entry = model.entries?.find((one) => one.issue === issue)
        if (!entry) return null
        const line = queueViewOf(model, { product: '', reason: '' }).canStart
        return (
          <BuildNext
            issue={entry.issue}
            title={entry.title}
            next={entry.next !== null}
            words={entry.next ? nextWords(entry, line) : ''}
            old={old}
          />
        )
      }}
    </Part>
  )
}

/**
 * An Issue in the peek: its title and state, what waits on the owner, its three latest milestones, and what it waits on
 * and blocks. No tabs and no figures; "Open full page" in the panel's header keeps the rest.
 */
export function IssueCard({ id }: { id: string }) {
  const now = useNow(30_000)
  const { data: issue } = useIssue(id)
  const chain = useChain()
  if (!issue) return <IssueGap id={id} narrow />
  const waiting = waitingOnYou(issue)
  const latest = latestOf(issue)
  const around = chain.data ? chainAround({ chain: chain.data, ref: issue.ref }) : null
  const nothingAround = around?.blockedBy.length === 0 && around.blocks.length === 0
  return (
    <div className="flex flex-col gap-6" data-shot="peek-card">
      <header className="flex flex-col items-start gap-3">
        <Lozenge state={lozengeStateOf(issue)} />
        {/* the card's own title size: with its way drawn below, a fourth size would not read as one card */}
        <Heading level={1}>{issue.title}</Heading>
      </header>
      {waiting ? <WaitingStrip waiting={waiting} /> : null}
      {issue.state === 'queued' ? <InLine issue={issue.ref} /> : null}
      <ItsWay id={Number(issueNumber(issue.ref))} brief />
      {latest.length > 0 ? (
        <EventList
          title="Latest milestones"
          headingLevel={2}
          text="whole"
          bodyRows="fit"
          now={now}
          items={latest.map((row) => ({ id: row.key, at: new Date(row.at), title: row.label }))}
        />
      ) : null}
      {nothingAround ? (
        <p className="text-sm text-muted-foreground">Waits on nothing, and nothing waits on it.</p>
      ) : null}
      {around ? (
        <>
          <ChainGroup title="Waits on" links={around.blockedBy} />
          <ChainGroup title="Blocks" links={around.blocks} />
        </>
      ) : null}
    </div>
  )
}
