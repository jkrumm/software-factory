import type { ReadIssueDetail } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { EventList } from 'basalt-ui/cards'
import { cn } from 'basalt-ui/core/cn'
import { Facts, Heading } from 'basalt-ui/page'
import { ChainGroup, Decided, Stations } from '@/components/change/parts'
import { Asked } from '@/components/issue/header'
import { SaidLine } from '@/components/issue/said-line'
import { Agents, hasAgents } from '@/components/issue/agents'
import { IssueGap } from '@/components/issue/view'
import { ItsWay } from '@/components/issue/way'
import { CodeWords } from '@/components/kit/code-words'
import { FiledLines } from '@/components/kit/filed-lines'
import { Fold } from '@/components/kit/fold'
import { TONE_TEXT } from '@/components/kit/tone'
import { ShipPictures } from '@/components/ship-picture'
import { newestShip, STATIONS } from '@/lib/change-entry'
import { filedFacts } from '@/lib/change-page'
import { chainAround, milestones } from '@/lib/issue-page'
import { issueNumber } from '@/lib/needs'
import { useChain } from '@/queries/work'
import { useChangeEntry } from './use-change-entry'

/** Lines of the filing or the ship, one a row. */
const Lines = ({ lines }: { lines: string[] }) => (
  <ul className="flex flex-col gap-2 text-sm">
    {lines.map((line, index) => (
      <li key={index} className="wrap-anywhere">
        <CodeWords line={line} />
      </li>
    ))}
  </ul>
)

/** What it was filed with, what its ship states of it and how it went. Folded: a glance does not need them. */
function Folds({ issue, id, now }: { issue: ReadIssueDetail; id: number; now: number }) {
  const { order, doneWhen: acceptance } = filedFacts(issue)
  const checked = newestShip(issue)?.acceptance ?? []
  const history = milestones(issue).flatMap((row) => (row.at === null ? [] : [{ ...row, at: row.at }]))
  const queued = issue.state === 'queued' || issue.state === 'settling'
  const met = checked.filter((one) => one.status === 'met').length
  return (
    <div className="flex flex-col">
      {checked.length > 0 ? (
        <Fold title="Checked" summary={`${met} of ${checked.length} met`} quiet>
          <Lines lines={checked.map((one) => `${one.text}, ${one.status === 'met' ? 'met' : 'not met'}`)} />
        </Fold>
      ) : null}
      {checked.length === 0 && acceptance.length > 0 ? (
        <Fold title="Done when" summary={`${acceptance.length} ${acceptance.length === 1 ? 'check' : 'checks'}`} quiet>
          <FiledLines lines={acceptance} />
        </Fold>
      ) : null}
      {queued ? null : (
        <Fold title="How it was built" quiet>
          <ItsWay id={id} brief />
        </Fold>
      )}
      {order.length > 0 ? (
        <Fold title="The whole order" quiet>
          <Lines lines={order} />
        </Fold>
      ) : null}
      {history.length > 0 ? (
        <Fold title="History" quiet>
          <EventList
            title="Milestones"
            headingLevel={2}
            text="whole"
            bodyRows="fit"
            now={now}
            items={history.map((row) => ({ id: row.key, at: new Date(row.at), title: row.label }))}
          />
        </Fold>
      ) : null}
    </div>
  )
}

/**
 * The top of a change, the same wherever it is opened from: its name, what there is now or why, where it stands, what its
 * agent said last, the facts, and what it was filed with. Its acts are the panel's foot.
 */
export function ChangeEntry({ id }: { id: string }) {
  const { issue, entry, now, unread } = useChangeEntry(id)
  const chain = useChain()
  if (!issue || !entry) return <IssueGap id={id} />
  const around = chain.data ? chainAround({ chain: chain.data, ref: issue.ref }) : null
  const decided = newestShip(issue)?.decided ?? []
  return (
    <div className="flex flex-col gap-4" data-shot="peek-card">
      <header className="flex flex-col gap-1">
        <Heading level={1} size="headline" className="wrap-anywhere">
          {issue.title}
        </Heading>
        {entry.result ? <p className="text-sm text-muted-foreground">{entry.result}</p> : null}
      </header>
      {/* the path says the bare state already */}
      {entry.line && (entry.line.quiet || entry.line.strong !== entry.word) ? (
        <p className="text-sm">
          <span className={cn('font-semibold', entry.line.warn && TONE_TEXT.warn)}>{entry.line.strong}</span>
          {entry.line.quiet ? <span className="text-muted-foreground">{` ${entry.line.quiet}`}</span> : null}
        </p>
      ) : null}
      {entry.station === null || entry.station >= STATIONS.length ? null : <Stations at={entry.station} />}
      {unread ? <p className={cn('text-sm', TONE_TEXT.warn)}>Its station could not be read</p> : null}
      <Asked issue={issue} />
      <SaidLine said={entry.said} />
      <Agents issue={issue} />
      {issue.shown?.picture ? <ShipPictures pictures={[{ issue: issue.ref, title: issue.title }]} /> : null}
      {/* one column of labels, as drawn: the list takes two from the regular width on */}
      <div className="max-w-96">
        <Facts rows={hasAgents(issue) ? entry.facts.filter((fact) => fact.label !== 'Agent') : entry.facts} />
      </div>
      {issue.orderedBy ? (
        <Link to="/chats/$id" params={{ id: String(issue.orderedBy.thread) }} className="text-sm underline">
          Its chat
        </Link>
      ) : null}
      {decided.length > 0 ? <Decided issue={issue} lines={decided} /> : null}
      {chain.isError && !chain.data ? (
        <p className={cn('text-sm', TONE_TEXT.warn)}>What it waits on and blocks could not be read</p>
      ) : null}
      {around ? (
        <>
          <ChainGroup title="Waits on" links={around.blockedBy} />
          <ChainGroup title="Blocks" links={around.blocks} />
        </>
      ) : null}
      <Folds issue={issue} id={Number(issueNumber(issue.ref))} now={now} />
    </div>
  )
}
