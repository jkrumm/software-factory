import type { ReadIssueDetail } from '@software-factory/contract'
import { useFormat } from 'basalt-ui'
import { Section } from 'basalt-ui/page'
import { Meter } from 'basalt-ui/ui/meter'
import { Stations } from '@/components/change/parts'
import { Fold } from '@/components/kit/fold'
import { Said } from '@/components/kit/said'
import { ShipPictures } from '@/components/ship-picture'
import { type ChangeEntry, STATIONS } from '@/lib/change-entry'
import { filedFacts, moreSaid, shippedOf, type Wait, waitDrawn } from '@/lib/change-page'
import type { TabKey } from '@/lib/issue-page'
import { issueNumber } from '@/lib/needs'
import { Activity } from './activity'
import { AgentPart } from '@/components/agent/part'
import { LeftCard } from '@/components/library/left-card'
import { AgentWork } from './agent'
import { Checkpoints } from './checkpoints'
import { Evidence } from './evidence'
import { Asked } from './header'
import { SaidLine } from './said-line'
import { Triage } from './triage'
import { HowBuilt } from './how'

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

/** The order as filed, cut at three lines like his own words. */
const Order = ({ lines }: { lines: string[] }) => (
  <div className="flex min-w-0 flex-col text-sm">
    <Said words={lines.join('\n')} />
  </div>
)

/**
 * The folds of a change beside how it was built: what it was to meet, what happened and the order as filed. A running
 * change keeps them few: what it is to meet stands in the order, and how its agent worked in History.
 */
export function ChangeFolds({
  issue,
  now,
  tab,
  running,
}: {
  issue: Issue
  now: number
  tab: TabKey | undefined
  running?: boolean
}) {
  const queued = issue.state === 'queued' || issue.state === 'settling'
  const closed = issue.state === 'closed'
  const checked = shippedOf(issue)?.acceptance ?? []
  const { order, doneWhen: acceptance } = filedFacts(issue)
  const shipped = issue.shipping.length > 0 || issue.evidence.length > 0
  const met = checked.filter((one) => one.status === 'met').length
  return (
    <>
      {shipped ? (
        <Fold
          title="Checked"
          summary={checked.length > 0 ? `${met} of ${checked.length} met` : undefined}
          defaultOpen={tab === 'evidence'}
        >
          <Evidence issue={issue} now={now} />
        </Fold>
      ) : null}
      {!running && !queued && !closed && acceptance.length > 0 ? (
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
          {running ? <AgentWork issue={issue} now={now} /> : null}
        </div>
      </Fold>
      {!queued && (order.length > 0 || (running && acceptance.length > 0)) ? (
        <Fold title="The whole order" summary="as it was filed">
          <div className="flex flex-col gap-6">
            {order.length > 0 ? <Order lines={order} /> : null}
            {running && acceptance.length > 0 ? (
              <Section divided title="Done when" headingLevel={3}>
                <FiledLines lines={acceptance} />
              </Section>
            ) : null}
          </div>
        </Fold>
      ) : null}
    </>
  )
}

/** What an ended agent left: its words and files, what it wrote down and its figures. */
export function EndedAgent({
  issue,
  session,
  now,
  withoutFigures,
  jump,
}: {
  issue: Issue
  session: string
  now: number
  /** the page shows them already */
  withoutFigures?: boolean
  /** the address names this attempt */
  jump?: boolean
}) {
  return (
    <>
      {/* a shipped change shows it under Checked */}
      {issue.shipping.length > 0 || issue.evidence.length > 0 ? null : <LeftCard of={{ issue: String(issue.id) }} />}
      <AgentPart issue={issue} session={session} jump={jump} />
      {withoutFigures ? null : <AgentWork issue={issue} now={now} />}
    </>
  )
}

/** A change's result first: what there is now, then how it was made, folded. */
export function ChangeMain({
  issue,
  entry,
  now,
  tab,
  agent,
}: {
  issue: Issue
  entry: ChangeEntry
  now: number
  tab: TabKey | undefined
  /** the attempt an address names */
  agent: string | undefined
}) {
  const queued = issue.state === 'queued' || issue.state === 'settling'
  const closed = issue.state === 'closed'
  const { order, doneWhen: acceptance } = filedFacts(issue)
  const said = moreSaid(issue)
  const wait = queued ? waitDrawn(issue, now) : null
  const station = entry.station !== null && entry.station < STATIONS.length ? entry.station : null
  // a change back in the queue after an attempt keeps what that attempt did
  const built = issue.sessions.length > 0 || closed
  const session = issue.sessions.find((one) => one.id === agent)?.id ?? issue.sessions.at(-1)?.id
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {entry.result ? <p className="max-w-prose text-base">{entry.result}</p> : null}
      {said ? <p className="max-w-prose text-sm wrap-anywhere">{said}</p> : null}
      {station === null ? null : <Stations at={station} />}
      <SaidLine said={entry.said} />
      <Asked issue={issue} />
      {issue.shown?.picture ? <ShipPictures large pictures={[{ issue: issue.ref, title: issue.title }]} /> : null}
      {wait ? <Clock wait={wait} /> : null}
      {queued && order.length > 0 ? (
        <Section divided title="The whole order">
          <Order lines={order} />
        </Section>
      ) : null}
      {queued && acceptance.length > 0 ? (
        <Section divided title="Done when">
          <FiledLines lines={acceptance} />
        </Section>
      ) : null}
      <div className="flex min-w-0 flex-col">
        {built ? (
          <HowBuilt id={Number(issueNumber(issue.ref))} open={tab === 'way' || agent !== undefined}>
            {session ? <EndedAgent issue={issue} session={session} now={now} jump={agent === session} /> : null}
          </HowBuilt>
        ) : null}
        <ChangeFolds issue={issue} now={now} tab={tab} />
      </div>
    </div>
  )
}
