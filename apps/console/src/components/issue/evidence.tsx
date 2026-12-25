import { format } from '@/lib/format'
import { CheckCircleIcon, XCircleIcon } from '@phosphor-icons/react'
import type { ReadIssueDetail } from '@software-factory/contract'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { EmptyState } from '@/components/kit/empty-state'
import { Fold } from '@/components/kit/fold'
import { Lozenge } from '@/components/kit/lozenge'
import { Section } from '@/components/kit/section'
import { type Step, StepRail } from '@/components/kit/step-rail'
import { TONE_TEXT } from '@/components/kit/tone'
import { agoWords, reviewWords, watchWords } from '@/lib/issue'
import { checkPassed, shipStatus, shownLine } from '@/lib/issue-page'
import { ShipPicture } from '@/components/ship-picture'
import { Ago } from './ago'
import { SourceLink } from './source-link'

type Ship = ReadIssueDetail['shipping'][number]

const clock = (iso: string): string => format.time(new Date(iso), { second: '2-digit', hour12: false })

const checkSteps = (ship: Ship): Step[] =>
  ship.checks.map((check, index) => ({
    id: `${index}-${check.at}`,
    label: check.summary,
    at: clock(check.at),
    failed: checkPassed(check.result) ? undefined : true,
    // a run whose CI was not read is not shown as green: the plain circle, and its words say so
    icon: checkPassed(check.result) && !check.ciUnread ? CheckCircleIcon : undefined,
  }))

function Facts({ ship, now }: { ship: Ship; now: number }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      {ship.detail ? <p className="max-w-xl whitespace-pre-wrap">{ship.detail}</p> : null}
      <p>{reviewWords(ship.review)}</p>
      {ship.watch ? <p>{watchWords(ship.watch, now)}</p> : null}
    </div>
  )
}

/** What only the agents read of a ship: which attempt, its commits and each CI check. */
function Internals({ ship }: { ship: Ship }) {
  const failed = ship.checks.filter((check) => !checkPassed(check.result)).length
  return (
    <Fold
      title="Commits and checks"
      quiet
      {...(failed > 0
        ? { summary: <span className={TONE_TEXT.bad}>{`${failed} failed ${failed === 1 ? 'check' : 'checks'}`}</span> }
        : {})}
    >
      <div className="flex flex-col gap-2 text-sm">
        <p>
          <span className="inline-block text-muted-foreground">
            Attempt {ship.attempt} · {ship.commits.length} {ship.commits.length === 1 ? 'commit' : 'commits'}
          </span>
          {ship.commits.length > 0 ? (
            <span className="pl-2 font-mono text-xs tabular-nums">
              {ship.commits.map((sha) => sha.slice(0, 7)).join(' ')}
            </span>
          ) : null}
        </p>
        {ship.checks.length > 0 ? <StepRail wrap steps={checkSteps(ship)} /> : null}
      </div>
    </Fold>
  )
}

function Acceptance({ ship }: { ship: Ship }) {
  if (ship.result !== 'accepted' || !ship.acceptance) return null
  if (ship.acceptance.length === 0)
    return <p className="text-sm text-muted-foreground">No statement against the acceptance.</p>
  return (
    <div className="flex flex-col gap-1">
      <p aria-hidden="true" className="text-xs font-medium text-muted-foreground">
        Acceptance
      </p>
      <DividedList label="Acceptance" padding="compact">
        {ship.acceptance.map((line, index) => {
          const met = line.status === 'met'
          const StatusIcon = met ? CheckCircleIcon : XCircleIcon
          return (
            <DividedItem key={`${line.status}|${index}`} className="flex items-start gap-2">
              <StatusIcon
                weight="fill"
                aria-hidden="true"
                className={cn('size-4 shrink-0 translate-y-0.5', met ? 'text-muted-foreground' : TONE_TEXT.bad)}
              />
              <span className="w-14 shrink-0 font-medium">{met ? 'Met' : 'Not met'}</span>
              <span className="min-w-0 max-w-xl">{line.text}</span>
            </DividedItem>
          )
        })}
      </DividedList>
    </div>
  )
}

/** What the last accepted ship shows: its picture, whether it was tried, and the address to look at it. */
function Shown({
  issue,
  title,
  shown,
}: {
  issue: string
  title: string
  shown: NonNullable<ReadIssueDetail['shown']>
}) {
  const line = shownLine(shown)
  if (!shown.picture && !line && !shown.look) return null
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      {shown.picture ? <ShipPicture key={issue} issue={issue} title={title} /> : null}
      {line ? <p>{line}</p> : null}
      {shown.look ? (
        <SourceLink href={shown.look}>
          <span className="min-w-0 wrap-anywhere">{shown.look}</span>
        </SourceLink>
      ) : null}
    </div>
  )
}

function ShipSection({ ship, now }: { ship: Ship; now: number }) {
  const status = shipStatus(ship)
  return (
    <Section title={`Shipped ${agoWords(ship.at, now)}`} aside={<Lozenge tone={status.tone}>{status.label}</Lozenge>}>
      <div className="flex flex-col gap-4">
        <Facts ship={ship} now={now} />
        <Acceptance ship={ship} />
        <Internals ship={ship} />
      </div>
    </Section>
  )
}

export function Evidence({ issue, now }: { issue: ReadIssueDetail; now: number }) {
  if (issue.shipping.length === 0 && issue.evidence.length === 0)
    return (
      <EmptyState
        title="Nothing has been shipped yet."
        cause="The ship and its Verify result show here once the lead ships."
      />
    )
  const ships = [...issue.shipping].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  return (
    <div className="flex flex-col gap-8">
      {issue.shown ? <Shown issue={issue.ref} title={issue.title} shown={issue.shown} /> : null}
      {ships.map((ship) => (
        <ShipSection key={`${ship.at}|${ship.attempt}`} ship={ship} now={now} />
      ))}
      {issue.evidence.length > 0 ? (
        <Fold title="Recorded evidence" count={issue.evidence.length}>
          <DividedList padding="compact">
            {issue.evidence.map((line) => (
              <DividedItem key={`${line.kind}|${line.at}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-medium capitalize">{line.kind.replaceAll('_', ' ')}</span>
                {line.note ? <span className="min-w-0 max-w-xl text-muted-foreground">{line.note}</span> : null}
                <Ago iso={line.at} now={now} className="font-mono text-xs text-muted-foreground" />
                <SourceLink href={line.link}>Open</SourceLink>
              </DividedItem>
            ))}
          </DividedList>
        </Fold>
      ) : null}
    </div>
  )
}
