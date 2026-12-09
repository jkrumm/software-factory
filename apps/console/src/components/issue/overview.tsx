import { ArrowsCounterClockwiseIcon, DatabaseIcon, TextAlignLeftIcon, TimerIcon } from '@phosphor-icons/react'
import type { ReadIssueDetail } from '@software-factory/contract'
import { externalHref } from 'basalt-ui'
import { EventList, RowList, type RowListProps } from 'basalt-ui/cards'
import { Facts } from 'basalt-ui/page'
import type { ComponentProps } from 'react'
import { InfoHint } from '@/components/kit/info-hint'
import { Lozenge } from '@/components/kit/lozenge'
import { MiniBars } from '@/components/kit/mini-bars'
import { Section } from '@/components/kit/section'
import { StatCard } from '@/components/kit/stat-card'
import { durationWords } from '@/components/kit/step-rail'
import { agoWords, countWords, originWords, SESSION_STATE_WORDS, triageKindWords, trustWords } from '@/lib/issue'
import {
  attemptSeries,
  cacheShare,
  descriptions,
  type Milestone,
  milestones,
  SESSION_TONES,
  SUBAGENTS_NOT_COUNTED,
  TOKENS_NOT_COUNTED,
  TOOL_CALLS_NOT_COUNTED,
  tokensCounted,
  toolCallsCounted,
  triageAt,
} from '@/lib/issue-page'
import { spanWords } from '@/lib/needs'
import { signalParts, sourceLabel } from '@/lib/plain'
import { Ago } from './ago'
import { isOutsideLink } from './source-link'

type Issue = ReadIssueDetail
type SignalEntry = ComponentProps<typeof EventList>['items'][number]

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
  const subtitle = (many ? 'Per attempt' : 'This attempt') + (insights.partial && tokensOk ? ' · so far' : '')
  /** Bars per attempt with the attempts under them; one attempt has nothing to compare, so no chart. */
  const chartOf = (name: string, values: number[], format: (value: number) => string, counted = true) =>
    many && counted
      ? {
          chart: <MiniBars values={values} labels={series.labels} name={name} format={format} />,
          xLabels: attemptLabels(sessions.length),
        }
      : { chart: null }
  return (
    <div className="grid grid-cols-1 gap-3 @regular:grid-cols-2">
      <StatCard
        icon={TimerIcon}
        title="Active time"
        hint="active time"
        subtitle={subtitle}
        value={durationWords(insights.workingMs)}
        footer={[
          { label: 'Elapsed', value: spanWords(insights.elapsedMs) },
          { label: 'Attempts', value: String(insights.attempts) },
        ]}
        {...chartOf('Active time', series.workingMs, durationWords)}
      />
      <StatCard
        icon={ArrowsCounterClockwiseIcon}
        title="Turns"
        hint="turns"
        subtitle={subtitle}
        value={countWords(insights.turns)}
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
  if (issue.sessions.length === 0) return <p className="text-sm text-muted-foreground">No attempt has started yet.</p>
  return (
    <ol className="flex flex-col text-sm">
      {issue.sessions.map((session, index) => (
        // oxlint-disable-next-line basalt/primitive-bypass -- an attempt with its chips, summary and three figures, parted by the Console's hairline (DESIGN.md); RowList's rows are labels and one figure in a titled card; upstream:5967
        <li key={session.id} className="flex items-start gap-6 py-3 not-first:border-t">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium">Attempt {index + 1}</span>
              <span className="inline-flex items-center gap-0.5">
                <Lozenge tone={SESSION_TONES[session.state]}>{SESSION_STATE_WORDS[session.state]}</Lozenge>
                {session.state === 'dead' ? (
                  // the 24 px hint overhangs a 16 px box, so it does not heighten the line
                  <span className="flex h-4 items-center">
                    <InfoHint word="gone" />
                  </span>
                ) : null}
              </span>
              {session.wait ? (
                <span className="text-muted-foreground">paused on {session.wait.replaceAll('_', ' ')}</span>
              ) : null}
              <span className="text-xs text-muted-foreground tabular-nums">Turn {session.turn}</span>
              {session.model ? <span className="font-mono text-xs text-muted-foreground">{session.model}</span> : null}
              <span className="text-xs text-muted-foreground">
                Last activity <Ago iso={session.lastActivityAt} now={now} className="font-mono" />
              </span>
            </div>
            {session.summary ? <p className="line-clamp-2">{session.summary}</p> : null}
          </div>
          <div className="hidden shrink-0 @regular:block">
            <Facts
              layout="figures"
              rows={[
                { label: 'Active time', value: durationWords(session.insights.workingMs) },
                { label: 'Tokens in', value: tokensOf(session.insights, session.insights.tokens.input) },
                { label: 'Tokens out', value: tokensOf(session.insights, session.insights.tokens.output) },
              ].map(({ label, value }) => ({
                label,
                value: value ?? <span title={TOKENS_NOT_COUNTED}>–</span>,
              }))}
            />
          </div>
        </li>
      ))}
    </ol>
  )
}

/** A signal's words as one string, its times as "5 min ago". */
const signalWords = (value: string, now: number): string =>
  signalParts(value)
    .map((part) => (part.kind === 'time' ? agoWords(part.iso, now) : part.text))
    .join('')

/** How the Issue came to be: each signal whole, newest amendment last. */
function Triage({ issue, now }: { issue: Issue; now: number }) {
  const items = issue.triage.map((line, index): SignalEntry => {
    const kind = [`${triageKindWords(line.kind)}, ${trustWords(line.trust)}`, sourceLabel(line.source)]
      .filter(Boolean)
      .join(' · ')
    const title = signalWords(line.title, now)
    const text = signalWords(line.text, now)
    const body = [title ? kind : '', text].filter(Boolean).join('\n')
    const item = {
      id: `${line.at}|${line.title}|${line.text}`,
      at: new Date(triageAt(issue, index)),
      actor: `${index === 0 ? 'Filed by' : 'Amended by'} ${originWords(line.origin).toLowerCase()} ·`,
      title: title || kind,
      ...(body ? { body } : {}),
    }
    return isOutsideLink(line.link) ? { ...item, href: externalHref(line.link) } : item
  })
  return (
    <EventList
      title="How it came to be"
      headingLevel={2}
      text="whole"
      bodyRows="fit"
      now={now}
      items={items}
      empty={items.length === 0 ? { cause: 'Filed directly, not from a signal.' } : null}
    />
  )
}

const MARKS: Record<NonNullable<Milestone['mark']>, Partial<RowListProps['items'][number]>> = {
  you: { status: { tone: 'warn', label: 'waits for you' } },
  next: { value: 'next' },
  later: { value: 'later' },
}

/** The milestones, the next one marked. */
function Standing({ issue, now }: { issue: Issue; now: number }) {
  const rows = milestones(issue)
  return (
    <RowList
      title="Where it stands"
      headingLevel={2}
      separator="hairline"
      bodyRows={rows.length}
      items={rows.map((row): RowListProps['items'][number] => ({
        key: row.key,
        label: row.label,
        labelLines: 2,
        ...(row.at ? { value: agoWords(row.at, now) } : {}),
        ...(row.mark ? MARKS[row.mark] : {}),
      }))}
    />
  )
}

export function Overview({ issue, now }: { issue: Issue; now: number }) {
  // what the header did not say; an `about` that repeats the title or is a cut fragment says nothing
  const about = descriptions(issue).overview
  return (
    <div className="flex flex-col gap-8 pt-2">
      <Standing issue={issue} now={now} />
      {about ? (
        <Section title="What it is">
          <p className="max-w-xl text-sm">{about}</p>
        </Section>
      ) : null}
      <Figures issue={issue} />
      <Section title="Attempts" hint="attempt" aside={<span className="tabular-nums">{issue.sessions.length}</span>}>
        <Attempts issue={issue} now={now} />
      </Section>
      <Triage issue={issue} now={now} />
    </div>
  )
}
