import type { ReadIssueDetail } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react'
import { EventList } from 'basalt-ui/cards'
import { Stepper } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList, Facts, Heading } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { useActs } from '@/components/acts/context'
import { useThingActs } from '@/components/acts/use-thing-acts'
import { Asked } from '@/components/issue/header'
import { IssueGap } from '@/components/issue/view'
import { ItsWay } from '@/components/issue/way'
import { Fold } from '@/components/kit/fold'
import { TONE_TEXT } from '@/components/kit/tone'
import { ShipPictures } from '@/components/ship-picture'
import { factLines, newestShip, STATIONS } from '@/lib/change-entry'
import { issueNumber as chainNumber } from '@/lib/chain'
import { type ChainLink, chainAround, milestones } from '@/lib/issue-page'
import { issueNumber } from '@/lib/needs'
import { useChain } from '@/queries/work'
import { useChangeEntry } from './use-change-entry'

function ChainGroup({ title, links }: { title: string; links: ChainLink[] }) {
  if (links.length === 0) return null
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <Heading level={2}>{title}</Heading>
      <DividedList>
        {links.map((link) => {
          const number = chainNumber(link.node)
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
    </section>
  )
}

/** The six stations as a strip: what is behind it, where it is, what is to come. */
function Stations({ at }: { at: number }) {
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

/** What the factory took for him on the ship, each with its way to say otherwise. */
function Decided({ issue, lines }: { issue: ReadIssueDetail; lines: string[] }) {
  const { run } = useActs()
  const thing = { kind: 'change', number: issue.id } as const
  const { acts } = useThingActs(thing)
  const differently = acts?.find((act) => act.id === 'differently')
  return (
    <section aria-label="Decided for you" className="flex flex-col gap-2">
      <Heading level={2}>Decided for you</Heading>
      <DividedList>
        {lines.map((line) => (
          <DividedItem key={line}>
            <span className="flex items-start justify-between gap-3 text-sm">
              <span className="min-w-0">{line}</span>
              {differently ? (
                <Button variant="ghost" size="sm" onClick={() => run(differently, thing)}>
                  <ArrowCounterClockwiseIcon aria-hidden="true" />
                  Do it differently
                </Button>
              ) : null}
            </span>
          </DividedItem>
        ))}
      </DividedList>
    </section>
  )
}

/** Lines of the filing or the ship, one a row. */
const Lines = ({ lines }: { lines: string[] }) => (
  <ul className="flex flex-col gap-2 text-sm">
    {lines.map((line) => (
      <li key={line}>{line}</li>
    ))}
  </ul>
)

/** What it was filed with, what its ship states of it and how it went. Folded: a glance does not need them. */
function Folds({ issue, id, now }: { issue: ReadIssueDetail; id: number; now: number }) {
  const acceptance = factLines(issue, 'acceptance')
  const checked = newestShip(issue)?.acceptance ?? []
  const order = ['change', 'what', 'not'].flatMap((name) => factLines(issue, name))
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
          <Lines lines={acceptance} />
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
  if (!issue || !entry) return <IssueGap id={id} narrow />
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
      {entry.said ? (
        <div className="flex flex-col gap-1">
          <p>{entry.said.words}</p>
          <p className="text-xs text-muted-foreground">{`Its agent, ${entry.said.at}`}</p>
        </div>
      ) : null}
      {issue.shown?.picture ? <ShipPictures pictures={[{ issue: issue.ref, title: issue.title }]} /> : null}
      {/* one column of labels, as drawn: the list takes two from the regular width on */}
      <div className="max-w-96">
        <Facts rows={entry.facts} />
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
