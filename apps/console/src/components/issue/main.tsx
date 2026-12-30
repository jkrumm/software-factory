import type { ReadIssueDetail } from '@software-factory/contract'
import { useFormat } from 'basalt-ui'
import { Section } from 'basalt-ui/page'
import { Meter } from 'basalt-ui/ui/meter'
import { Stations } from '@/components/change/parts'
import { Fold } from '@/components/kit/fold'
import { ShipPictures } from '@/components/ship-picture'
import { type ChangeEntry, STATIONS } from '@/lib/change-entry'
import { filedFacts, moreSaid, shippedOf, type Wait, waitDrawn } from '@/lib/change-page'
import type { TabKey } from '@/lib/issue-page'
import { issueNumber } from '@/lib/needs'
import { Activity } from './activity'
import { AgentWork } from './agent'
import { Checkpoints } from './checkpoints'
import { Evidence } from './evidence'
import { Asked } from './header'
import { Triage } from './triage'
import { ItsWay } from './way'

type Issue = ReadIssueDetail

/** From what it builds on to its start: where now stands on that line. */
function Clock({ wait }: { wait: Wait }) {
  const f = useFormat()
  const when = (at: number) => `${f.date(new Date(at), 'day')}, ${f.time(new Date(at))}`
  return (
    <Section divided title="Waits for its start">
      <div className="flex flex-col gap-2 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <p>
            <span className="block">{wait.from.name}</span>
            <span className="block text-xs text-muted-foreground">{`${wait.from.words}, ${when(wait.from.at)}`}</span>
          </p>
          <p className="text-right">
            <span className="block font-semibold">This one starts</span>
            <span className="block text-xs text-muted-foreground">{when(wait.to)}</span>
          </p>
        </div>
        <Meter
          bare
          value={wait.done}
          max={1}
          sentence={`${wait.left} of the wait from ${wait.from.name} to the start`}
        />
        <p className="text-xs text-muted-foreground">{wait.left}</p>
      </div>
    </Section>
  )
}

const FiledLines = ({ lines }: { lines: string[] }) => (
  <ul className="flex list-disc flex-col gap-2 pl-4 text-sm">
    {lines.map((line, index) => (
      <li key={index} className="wrap-anywhere">
        {line}
      </li>
    ))}
  </ul>
)

/** A change's result first: what there is now, then how it was made, folded. */
export function ChangeMain({
  issue,
  entry,
  now,
  tab,
}: {
  issue: Issue
  entry: ChangeEntry
  now: number
  tab: TabKey | undefined
}) {
  const queued = issue.state === 'queued' || issue.state === 'settling'
  const closed = issue.state === 'closed'
  const ship = shippedOf(issue)
  const checked = ship?.acceptance ?? []
  const { order, doneWhen: acceptance } = filedFacts(issue)
  const said = moreSaid(issue)
  const wait = queued ? waitDrawn(issue, now) : null
  const station = entry.station !== null && entry.station < STATIONS.length ? entry.station : null
  // a change back in the queue after an attempt keeps what that attempt did
  const built = issue.sessions.length > 0 || closed
  const shipped = issue.shipping.length > 0 || issue.evidence.length > 0
  const met = checked.filter((one) => one.status === 'met').length
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {entry.result ? <p className="max-w-prose text-base">{entry.result}</p> : null}
      {said ? <p className="max-w-prose text-sm wrap-anywhere">{said}</p> : null}
      {station === null ? null : <Stations at={station} />}
      {entry.said ? (
        <div className="flex flex-col gap-1">
          <p>{entry.said.words}</p>
          <p className="text-xs text-muted-foreground">{`Its agent, ${entry.said.at}`}</p>
        </div>
      ) : null}
      <Asked issue={issue} />
      {issue.shown?.picture ? <ShipPictures large pictures={[{ issue: issue.ref, title: issue.title }]} /> : null}
      {wait ? <Clock wait={wait} /> : null}
      {queued && order.length > 0 ? (
        <Section divided title="The whole order">
          <FiledLines lines={order} />
        </Section>
      ) : null}
      {queued && acceptance.length > 0 ? (
        <Section divided title="Done when">
          <FiledLines lines={acceptance} />
        </Section>
      ) : null}
      <div className="flex min-w-0 flex-col">
        {built ? (
          <Fold title="How it was built" defaultOpen={tab === 'way' || (closed && tab === undefined)}>
            <div className="flex flex-col gap-6">
              <ItsWay id={Number(issueNumber(issue.ref))} />
              {issue.sessions.length > 0 ? <AgentWork issue={issue} now={now} /> : null}
            </div>
          </Fold>
        ) : null}
        {shipped ? (
          <Fold
            title="Checked"
            summary={checked.length > 0 ? `${met} of ${checked.length} met` : undefined}
            defaultOpen={tab === 'evidence'}
          >
            <Evidence issue={issue} now={now} />
          </Fold>
        ) : null}
        {!queued && !closed && acceptance.length > 0 ? (
          <Fold title="Done when" summary={`${acceptance.length} ${acceptance.length === 1 ? 'check' : 'checks'}`}>
            <FiledLines lines={acceptance} />
          </Fold>
        ) : null}
        <Fold title="History" defaultOpen={tab === 'activity' || tab === 'checkpoints'}>
          <div className="flex flex-col gap-8">
            <section aria-label="What happened">
              <Activity issue={issue} now={now} />
            </section>
            {issue.triage.length > 0 ? <Triage issue={issue} now={now} /> : null}
            <Checkpoints issue={issue} now={now} />
          </div>
        </Fold>
        {!queued && order.length > 0 ? (
          <Fold title="The whole order" summary="as it was filed">
            <FiledLines lines={order} />
          </Fold>
        ) : null}
      </div>
    </div>
  )
}
