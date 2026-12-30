import { ArrowsCounterClockwiseIcon, DatabaseIcon, TextAlignLeftIcon, TimerIcon } from '@phosphor-icons/react'
import { agentOver } from '@/lib/agent'
import type { ReadIssueDetail } from '@software-factory/contract'
import { useFormat } from 'basalt-ui'
import { MiniBars } from 'basalt-ui/charts'
import { EmptyState, Facts, Section } from 'basalt-ui/page'
import { TableCell, TableHead, TableRow } from 'basalt-ui/ui/table'
import { Fold } from '@/components/kit/fold'
import { InfoHint, infoOf } from '@/components/kit/info-hint'
import { Lozenge } from '@/components/kit/lozenge'
import { Meter } from 'basalt-ui/ui/meter'
import { orNone } from '@/components/kit/or-none'
import { StatCard } from '@/components/kit/stat-card'
import { durationWords } from '@/components/kit/step-rail'
import { Table } from '@/components/project/parts'
import { countWords, SESSION_STATE_WORDS } from '@/lib/issue'
import {
  attemptSeries,
  cacheShare,
  COST_NOT_COUNTED,
  dollars,
  SESSION_TONES,
  SUBAGENTS_NOT_COUNTED,
  TOKENS_NOT_COUNTED,
  TOOL_CALLS_NOT_COUNTED,
  tokensCounted,
  toolCallsCounted,
  workedWords,
} from '@/lib/issue-page'
import { spanWords } from '@/lib/needs'
import { accountMeter, resetWords } from '@/lib/strip'
import { Ago } from './ago'

type Issue = ReadIssueDetail

/** A waiting lead whose process the factory ended: it is not gone, it wakes. */
const asleep = (issue: ReadIssueDetail, session: ReadIssueDetail['sessions'][number]): boolean =>
  session.state === 'dead' && !agentOver(issue, session.id)

const NO_ACTIVE_TIME = 'No active time counted yet.'

/** A share as a percent; null (no prompt tokens) is `null` so the card draws its dash, never a word. */
const percent = (share: number | null): string | null => (share === null ? null : `${Math.round(share * 100)}%`)

/** The first, middle and last attempt under the bars; the middle one only with room for three. */
const attemptLabels = (n: number): [string, string, string] => [
  'Attempt 1',
  n >= 3 ? `Attempt ${Math.ceil(n / 2)}` : '',
  `Attempt ${n}`,
]

function Figures({ issue }: { issue: Issue }) {
  const { insights, sessions } = issue
  const series = attemptSeries(sessions)
  const many = sessions.length >= 2
  const { tokens } = insights
  const tokensOk = tokensCounted(insights)
  const callsOk = toolCallsCounted(insights)
  /** A token figure, or the dash when the factory has not counted tokens. */
  const token = (value: number): string | null => (tokensOk ? countWords(value) : null)
  const calls = (value: number | null): string | null => (callsOk && value !== null ? countWords(value) : null)
  const share = percent(cacheShare(tokens))
  const cacheShares = sessions.map((s) => Math.round((cacheShare(s.insights.tokens) ?? 0) * 100))
  const subtitle = (many ? 'All attempts' : 'This attempt') + (insights.partial && tokensOk ? ' · so far' : '')
  /** Bars per attempt with the attempts under them; one attempt has nothing to compare, so no chart. */
  const chartOf = (name: string, values: number[], format: (value: number) => string, counted = true) =>
    // bars of nothing but zeros fill a card and say nothing
    many && counted && values.some((value) => value > 0)
      ? {
          chart: (
            <MiniBars
              points={values.map((value, i) => ({ value, label: series.labels[i], text: format(value) }))}
              sentence={name}
              height={56}
            />
          ),
          xLabels: attemptLabels(sessions.length),
        }
      : { chart: null }
  return (
    <div className="grid grid-cols-1 gap-3 @regular:grid-cols-2 @wide:grid-cols-4">
      <StatCard
        icon={TimerIcon}
        title="Active time"
        hint="active time"
        subtitle={subtitle}
        value={insights.workingMs > 0 ? durationWords(insights.workingMs) : null}
        valueNote={NO_ACTIVE_TIME}
        footer={[{ label: 'Elapsed', value: spanWords(insights.elapsedMs) }]}
        {...chartOf('Active time', series.workingMs, durationWords)}
      />
      <StatCard
        icon={ArrowsCounterClockwiseIcon}
        title="Turns"
        hint="turns"
        subtitle={subtitle}
        // a closed change with no turn counted kept none: a dash, never a 0
        value={issue.state === 'closed' && insights.turns === 0 ? null : countWords(insights.turns)}
        valueNote="No turns were kept."
        footer={[
          { label: 'Tool calls', value: calls(insights.toolCalls), note: TOOL_CALLS_NOT_COUNTED },
          { label: 'Subagents', value: tokensOk ? countWords(insights.subagents) : null, note: SUBAGENTS_NOT_COUNTED },
        ]}
        {...chartOf('Turns', series.turns, countWords)}
      />
      <StatCard
        icon={TextAlignLeftIcon}
        title="Tokens out"
        hint="tokens out"
        subtitle={subtitle}
        value={token(tokens.output)}
        valueNote={TOKENS_NOT_COUNTED}
        footer={[
          { label: 'Tokens in', value: token(tokens.input), note: TOKENS_NOT_COUNTED },
          { label: 'Cache write', value: token(tokens.cacheWrite), note: TOKENS_NOT_COUNTED },
        ]}
        {...chartOf('Tokens out', series.tokensOut, countWords, tokensOk)}
      />
      <StatCard
        icon={DatabaseIcon}
        title="Cache read share"
        hint="cache read share"
        subtitle={subtitle}
        value={tokensOk ? share : null}
        valueNote={tokensOk ? 'No prompt tokens were counted.' : TOKENS_NOT_COUNTED}
        footer={[
          { label: 'Cache read', value: token(tokens.cacheRead), note: TOKENS_NOT_COUNTED },
          {
            label: 'Prompt total',
            value: token(tokens.cacheRead + tokens.input + tokens.cacheWrite),
            note: TOKENS_NOT_COUNTED,
          },
        ]}
        {...chartOf('Cache read share', cacheShares, (value) => `${value}%`, tokensOk && share !== null)}
      />
    </div>
  )
}

/** A session's token figure, or null when that session's tokens are uncounted. */
const tokensOf = (insights: Issue['sessions'][number]['insights'], value: number): string | null =>
  tokensCounted(insights) ? countWords(value) : null

function Attempts({ issue, now }: { issue: Issue; now: number }) {
  const over = issue.state === 'closed'
  if (issue.sessions.length === 0) return <EmptyState tier="line" cause="No attempt has started yet." />
  const dash = (value: string | null) => value ?? <span title={TOKENS_NOT_COUNTED}>–</span>
  const models = issue.sessions.some((session) => session.model)
  return (
    <div className="@container text-sm">
      <Table
        label="Attempts"
        head={
          <>
            <TableHead>Attempt</TableHead>
            <TableHead>State</TableHead>
            <TableHead numeric className="hidden @regular:table-cell">
              Turn
            </TableHead>
            <TableHead numeric>Active time</TableHead>
            <TableHead numeric className="hidden @regular:table-cell">
              Tokens in
            </TableHead>
            <TableHead numeric className="hidden @regular:table-cell">
              Tokens out
            </TableHead>
            {models ? <TableHead className="hidden @regular:table-cell">Model</TableHead> : null}
            <TableHead>Last activity</TableHead>
          </>
        }
      >
        {issue.sessions.map((session, index) => (
          <TableRow key={session.id}>
            <TableCell>{index + 1}</TableCell>
            <TableCell>
              <span className="inline-flex items-center gap-1">
                <Lozenge tone={SESSION_TONES[session.state]}>
                  {asleep(issue, session) ? 'Asleep' : SESSION_STATE_WORDS[session.state]}
                </Lozenge>
                {session.state === 'dead' && !asleep(issue, session) ? (
                  // the 24 px hint overhangs a 16 px box, so it does not heighten the line
                  <span className="flex h-4 items-center">
                    <InfoHint word="gone" />
                  </span>
                ) : null}
                {session.wait ? (
                  <span className="text-muted-foreground">paused on {session.wait.replaceAll('_', ' ')}</span>
                ) : null}
              </span>
            </TableCell>
            <TableCell numeric className="hidden @regular:table-cell">
              {over && session.turn === 0 ? '–' : session.turn}
            </TableCell>
            <TableCell numeric>
              {session.insights.workingMs > 0 ? (
                durationWords(session.insights.workingMs)
              ) : (
                <span title={NO_ACTIVE_TIME}>–</span>
              )}
            </TableCell>
            <TableCell numeric className="hidden @regular:table-cell">
              {dash(tokensOf(session.insights, session.insights.tokens.input))}
            </TableCell>
            <TableCell numeric className="hidden @regular:table-cell">
              {dash(tokensOf(session.insights, session.insights.tokens.output))}
            </TableCell>
            {models ? (
              <TableCell className="hidden @regular:table-cell">
                {orNone(session.model ? <span className="font-mono text-xs">{session.model}</span> : null)}
              </TableCell>
            ) : null}
            <TableCell>
              <Ago iso={session.lastActivityAt} now={now} className="font-mono text-xs text-muted-foreground" />
            </TableCell>
          </TableRow>
        ))}
      </Table>
    </div>
  )
}

const seatWords = ({ tier, effort, role }: NonNullable<Issue['ranOn']>) =>
  [tier, effort, role].filter(Boolean).join(' · ')

function WeeklyQuota({ quota, now }: { quota: NonNullable<Issue['quota']>; now: number }) {
  const meter = accountMeter(quota, new Date(now))
  return (
    <div className="flex max-w-xs flex-col gap-1.5">
      <p className="tabular-nums">
        {meter.weeklyPct === null ? 'No reading' : `${meter.weeklyPct}%`}
        <span className="text-muted-foreground">
          {' '}
          · resets {resetWords(quota.weeklyResetsAt, new Date(now))}
          {meter.note ? ` (${meter.note})` : ''}
        </span>
      </p>
      {meter.weeklyPct === null ? null : (
        <Meter
          bare
          aria-hidden="true"
          sentence="Share of the weekly quota used"
          value={Math.min(1, meter.weeklyPct / 100)}
          max={1}
          tone={meter.tone}
        />
      )}
    </div>
  )
}

/** The lead's seat and what it drew on. */
function Seat({ issue, now }: { issue: Issue; now: number }) {
  const f = useFormat()
  const { windowPoints, models } = issue.insights
  return (
    <Facts
      rows={[
        { label: 'Seat', value: orNone(issue.ranOn ? seatWords(issue.ranOn) : null) },
        // a figure nobody recorded is left out: a column of "None" says nothing
        ...(models.length ? [{ label: 'Models', value: models.join(', ') }] : []),
        ...(issue.account ? [{ label: 'Account', value: issue.account }] : []),
        ...(issue.quota ? [{ label: 'Weekly quota', value: <WeeklyQuota quota={issue.quota} now={now} /> }] : []),
        ...(windowPoints === null
          ? []
          : [{ label: 'Window points', value: `${f.number(windowPoints, { digits: 1 })} points` }]),
      ]}
    />
  )
}

/** The agents' figures, closed on load: the line says how much work it was, the fold holds the rest. */
export function AgentWork({ issue, now }: { issue: Issue; now: number }) {
  const { insights, sessions } = issue
  const cost = dollars(insights.cost)
  // on a closed change a figure nobody kept is left out, never "no turns yet" or 0
  const over = issue.state === 'closed'
  const counted = insights.turns > 0 || insights.workingMs > 0
  const words = workedWords({
    over,
    attempts: sessions.length,
    active: insights.workingMs > 0 ? durationWords(insights.workingMs) : null,
    turns: insights.turns,
    cost,
  })
  return (
    <Fold
      title="How the agent worked"
      summary={
        <span title={cost === null && sessions.length > 0 ? COST_NOT_COUNTED : undefined}>{words.join(' · ')}</span>
      }
    >
      <div className="flex flex-col gap-8">
        {/* the cards count their columns from this column, not the page: four only where each title fits */}
        {over && !counted ? null : (
          <div className="@container">
            <Figures issue={issue} />
          </div>
        )}
        <Section divided title="Attempts" info={infoOf('attempt')}>
          <Attempts issue={issue} now={now} />
        </Section>
        <Section divided title="Seat and account">
          <Seat issue={issue} now={now} />
        </Section>
      </div>
    </Fold>
  )
}
