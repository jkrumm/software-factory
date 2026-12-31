import type { ReadIssueDetail } from '@software-factory/contract'
import { leadActs, LeadBox, type LeadControls } from '@/components/agent/act'
import { AgentPart } from '@/components/agent/part'
import { actIcon } from '@/components/acts/as-actions'
import { ThingMore } from '@/components/acts/thing-more'
import { StationLine } from '@/components/change/parts'
import { TONE_TEXT } from '@/components/kit/tone'
import { Answer, headActs } from '@/components/page'
import { ShipPictures } from '@/components/ship-picture'
import type { ChangeEntry } from '@/lib/change-entry'
import { STATIONS } from '@/lib/change-entry'
import { type TabKey, waitedWords, waitingOnYou } from '@/lib/issue-page'
import { issueNumber } from '@/lib/needs'
import { moreSaid } from '@/lib/change-page'
import { AgentWork } from './agent'
import { Agents } from './agents'
import { badges } from './badges'
import { Asked } from './header'
import { SaidLine } from './said-line'
import { HowBuilt } from './how'
import { ChangeFolds, EndedAgent } from './main'
import { ChangeSide } from './side'

const BOX = 'lead-box'

/** Puts him in the box at the foot, which opens as it is focused. */
const writeToIt = () => {
  const box = document.querySelector<HTMLTextAreaElement>(`#${BOX} textarea`)
  box?.focus()
  box?.scrollIntoView({ block: 'nearest' })
}

/** A running change's name, its station and, to hand, writing to its agent with Stop and Go on beside it. */
export function RunningHead({
  issue,
  entry,
  now,
  controls,
}: {
  issue: ReadIssueDetail
  entry: ChangeEntry
  now: number
  controls: LeadControls
}) {
  const thing = { kind: 'change', number: issue.id } as const
  const his = waitingOnYou(issue)
  const station = entry.station !== null && entry.station < STATIONS.length ? entry.station : null
  const here = entry.facts.find((fact) => fact.label === 'Here')?.value ?? null
  const line = entry.line
  return (
    <Answer
      sentence={issue.title}
      more={<ThingMore thing={thing} label="Change actions" />}
      actions={headActs([
        { id: 'write', label: 'Write to its agent', icon: actIcon('write'), primary: true, run: writeToIt },
        // apart from the blue button: Stop, then Go on while his word holds it
        ...leadActs(issue, controls).map((act) => ({ ...act, primary: false })),
      ])}
      facts={[
        line ? (
          <span key="state" className={line.warn ? `font-semibold ${TONE_TEXT.warn}` : 'font-semibold'}>
            {line.strong}
          </span>
        ) : null,
        station === null ? line ? null : entry.word : <StationLine key="stations" at={station} here={here} />,
        line?.quiet ?? null,
        his?.since ? `on you for ${waitedWords(now - Date.parse(his.since))}` : null,
        ...badges(issue),
      ]}
    />
  )
}

/**
 * The page of a change with an agent on it: how it is going as one drawing, then what its agent says, its files or its
 * screen, and at the foot the box to write to it.
 */
export function RunningMain({
  issue,
  entry,
  now,
  tab,
  agent,
  session,
  controls,
}: {
  issue: ReadIssueDetail
  entry: ChangeEntry
  now: number
  tab: TabKey | undefined
  /** the attempt an address names */
  agent: string | undefined
  /** the attempt at work */
  session: string
  controls: LeadControls
}) {
  const past = issue.sessions.find((one) => one.id === agent && one.id !== session)?.id
  // what it waits for and until when, in the server's words
  const said = moreSaid(issue)
  return (
    <>
      <div className="flex flex-col gap-8 @wide:flex-row @wide:items-start">
        <div className="flex min-w-0 flex-col gap-6 @wide:flex-1">
          {/* on a phone its agents stand first; where there is room they head the side */}
          <div className="@wide:hidden">
            <Agents issue={issue} />
          </div>
          {said ? <p className="max-w-prose text-sm wrap-anywhere">{said}</p> : null}
          <SaidLine said={entry.said} />
          <Asked issue={issue} />
          {issue.shown?.picture ? <ShipPictures large pictures={[{ issue: issue.ref, title: issue.title }]} /> : null}
          <AgentPart issue={issue} session={session} jump={agent === session} />
          <HowBuilt id={Number(issueNumber(issue.ref))} open>
            {past ? <EndedAgent issue={issue} session={past} now={now} withoutFigures jump /> : null}
          </HowBuilt>
        </div>
        <ChangeSide issue={issue} entry={entry} now={now} running>
          <div className="flex min-w-0 flex-col">
            <ChangeFolds issue={issue} now={now} tab={tab} />
            <AgentWork issue={issue} now={now} />
          </div>
        </ChangeSide>
      </div>
      <div id={BOX} className="sticky bottom-0 z-bar w-full bg-surface pt-4 pb-2">
        <LeadBox issue={issue} session={session} controls={controls} />
      </div>
    </>
  )
}
