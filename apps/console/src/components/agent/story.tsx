import type { ReadIssueDetail, ThreadView } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import type { HeadAction } from 'basalt-ui/cards'
import { Markdown } from 'basalt-ui/content'
import { navTarget } from 'basalt-ui/router'
import { DividedItem, DividedList, Facts, useSizeClass, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Card } from 'basalt-ui/ui/card'
import { Swatch } from 'basalt-ui/ui/status'
import { type ComponentProps, useState } from 'react'
import { LAMP } from '@/components/project/parts'
import { LeftCard } from '@/components/library/left-card'
import { Answer, EmptyState, headActs, PageHead } from '@/components/page'
import { GitDiffIcon } from '@phosphor-icons/react'
import { ChatBox, LeadBox, leadActs, useLeadControls } from './act'
import { ChangesSheet, ChangesSoFar } from './changes'
import { PhaseBar, TimeBar } from './steps-bar'
import { WorkLines } from './work-lines'
import {
  agentOver,
  changedFiles,
  clockTime,
  lastSentenceOf,
  phases,
  type Present,
  presentStep,
  storySpan,
  timeline,
} from '@/lib/agent'
import { ApiError } from '@/lib/api'
import { dollars } from '@/lib/issue-page'
import { WORK } from '@/lib/path'
import { useScreen } from '@/lib/screen'
import { lengthWords, type StoryEntry, workLines } from '@/lib/work-lines'
import { useIssue } from '@/queries/detail'
import { type Story, useAgentChat, useScreenText, useSpans, useStory } from '@/queries/story'

const NAME = /^(?:lead-([1-9][0-9]*)-[1-9][0-9]*|thread-([1-9][0-9]*))$/

const NoAgent = () => (
  <>
    <PageHead title="Agent" parent={WORK} />
    <EmptyState title="No such agent" cause="It may have ended long ago. Open its Issue or its chat." />
  </>
)

/** The page of one agent: where it stands, its own sentences, and what it left once it ended. */
export function AgentPage({ session }: { session: string }) {
  const match = NAME.exec(session)
  if (!match) return <NoAgent />
  return match[1] ? (
    <LeadAgent session={session} issue={match[1]} />
  ) : (
    <ChatAgent session={session} thread={Number(match[2])} />
  )
}

/** The story's read, shared by both kinds of agent: its gap while there is nothing to show. */
function gapOf(error: Error | null, screen: ReturnType<typeof useScreen>) {
  if (error instanceof ApiError && error.status === 404) return <NoAgent />
  if (screen === 'failed')
    return (
      <>
        <PageHead title="Agent" parent={WORK} />
        <EmptyState title="This agent is not available" cause="The factory could not be reached. It will try again." />
      </>
    )
  return (
    <>
      <PageHead title="Agent" parent={WORK}>
        <Answer loading />
      </PageHead>
      <div aria-busy="true" aria-label="Loading the agent" className="h-64" data-skeleton />
    </>
  )
}

function LeadAgent({ session, issue }: { session: string; issue: string }) {
  const now = useNow(1_000)
  const detail = useIssue(issue)
  const card = detail.data?.sessions.find((one) => one.id === session)
  const over = detail.data !== undefined && card !== undefined && agentOver(detail.data, session)
  const story = useStory(session, !over)
  const spans = useSpans(Number(issue))
  const screen = useScreen(story)
  const controls = useLeadControls(issue, session)
  const [looking, setLooking] = useState(false)
  // beside the story where there is room, in a sheet over it where there is not
  const docked = useSizeClass() === 'expanded'
  if (!detail.data || !story.data) return gapOf(story.error ?? detail.error, detail.data ? screen : 'loading')
  if (!card) return <NoAgent />
  const data = detail.data
  const attempt = spans.data?.attempts.find((one) => session.endsWith(`-${one.attempt}`))
  const present = over
    ? null
    : presentStep({
        now,
        present: story.data.present,
        heardAt: story.data.heardAt,
        station: spans.data?.station ?? null,
        issue: data,
        card,
      })
  // a fact the factory does not hold has no row; how long is the story's own span, as the bar counts it
  const span = storySpan(story.data.entries, over ? null : now)
  const cost = dollars(card.insights.cost)
  const facts = [
    ...(data.plan
      ? [
          {
            label: 'Plan',
            value: (
              <Link to="/projects/$name/plan" params={{ name: data.plan.split('/')[0] ?? '' }} className="underline">
                {data.plan.split('/')[1]}
              </Link>
            ),
          },
        ]
      : []),
    ...(card.account ? [{ label: 'Account', value: card.account }] : []),
    { label: 'Machine', value: 'the mini' },
    ...(span ? [{ label: over ? 'Ran for' : 'Running for', value: lengthWords(span.ms) }] : []),
    ...(cost ? [{ label: over ? 'Cost' : 'Cost so far', value: cost }] : []),
  ]
  return (
    <Layout
      parent={{ label: 'The change', href: navTarget(linkOptions({ to: '/issues/$id', params: { id: issue } })) }}
      title={data.title}
      session={session}
      story={story.data}
      over={over}
      present={present}
      now={now}
      spans={attempt?.spans ?? []}
      actions={
        over
          ? []
          : [
              {
                id: 'changes',
                label: looking && docked ? 'Hide changes' : 'Changes',
                icon: GitDiffIcon,
                run: () => setLooking(!looking),
              },
              ...leadActs(data, controls),
            ]
      }
      box={over ? null : <LeadBox issue={data} session={session} controls={controls} />}
      changes={!over && looking && docked ? <ChangesSoFar session={session} /> : null}
      sheet={over || docked ? null : <ChangesSheet session={session} open={looking} onOpenChange={setLooking} />}
      left={
        <>
          <LeftCard of={{ issue }} />
          <Left issue={data} story={story.data} session={session} />
        </>
      }
      aside={
        <>
          <Facts rows={facts} />
          <Helpers story={story.data} />
        </>
      }
    />
  )
}

function ChatAgent({ session, thread }: { session: string; thread: number }) {
  const now = useNow(1_000)
  const chat = useAgentChat(thread)
  const atWork = chat.data?.agent !== null && chat.data?.agent !== undefined && chat.data.agent.state !== 'resting'
  const story = useStory(session, atWork)
  const screen = useScreen(story)
  if (!story.data || !chat.data) return gapOf(story.error ?? chat.error, chat.data ? screen : 'loading')
  const over = chat.data.agent === null
  const present = over
    ? null
    : presentStep({
        now,
        present: story.data.present,
        heardAt: story.data.heardAt,
        station: null,
        agent: chat.data.agent ?? undefined,
      })
  return (
    <Layout
      parent={{ label: 'Chat', href: navTarget(linkOptions({ to: '/chats/$id', params: { id: String(thread) } })) }}
      title={chat.data.title}
      session={session}
      story={story.data}
      over={over}
      present={present}
      now={now}
      spans={[]}
      actions={[]}
      box={over ? null : <ChatBox thread={thread} title={chat.data.title} />}
      changes={null}
      left={<LeftCard of={{ chat: String(thread) }} />}
      aside={
        <>
          <Facts rows={[{ label: 'Machine', value: 'the mini' }]} />
          <Helpers story={story.data} />
          <Before renewals={chat.data.renewals} />
        </>
      }
    />
  )
}

function Layout({
  parent,
  title,
  session,
  story,
  over,
  present,
  now,
  spans,
  left,
  aside,
  actions,
  box,
  changes,
  sheet,
}: {
  /** what it works for: the step before its name in the header */
  parent: NonNullable<ComponentProps<typeof PageHead>['parent']>
  title: string
  session: string
  story: Story
  over: boolean
  /** null once the agent ended */
  present: Present | null
  now: number
  spans: Parameters<typeof timeline>[1]
  left: React.ReactNode
  aside: React.ReactNode
  /** what he can do with it now */
  actions: HeadAction[]
  /** where he writes to it */
  box: React.ReactNode
  /** its tree, while he looks at it: beside the story, which then gives it half */
  changes: React.ReactNode
  /** the same, over the page, where it is too narrow for two */
  sheet?: React.ReactNode
}) {
  const lines = workLines(story.entries)
  // its closing paragraph; the whole of it is the story's last line
  const closing = over ? (lastSentenceOf(story.entries)?.split(/\n\s*\n/)[0] ?? null) : null
  const ran = over ? storySpan(story.entries, null) : null
  return (
    <div className="@container flex flex-col gap-6">
      <div className="min-w-0">
        <PageHead title={title} parent={parent}>
          <Answer
            sentence={title}
            facts={[over ? (ran ? `It ended at ${clockTime(ran.to)}` : 'It ended') : (present?.words ?? null)]}
            actions={headActs(actions)}
          />
        </PageHead>
        {closing ? (
          <div data-closing className="max-w-3xl text-lg wrap-anywhere">
            <Markdown contentTrust="untrusted">{closing}</Markdown>
          </div>
        ) : null}
      </div>
      <div className={cn('grid items-start gap-8', changes ? '@wide:grid-cols-2' : '@wide:grid-cols-3')}>
        <div className={cn('flex min-w-0 flex-col gap-6', changes ? null : '@wide:col-span-2')}>
          {present ? (
            <>
              <PhaseBar phases={phases(story.entries, story.present, now)} waiting={present.tone === 'wait'} />
              <PresentStep present={present} />
            </>
          ) : (
            <>
              <TimeBar segments={timeline(story.entries, spans)} />
              {left}
            </>
          )}
          {story.earlier ? <p className="text-sm text-muted-foreground">Earlier steps are not shown.</p> : null}
          {lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {over ? 'Nothing of what it said was kept.' : 'It has not said anything yet.'}
            </p>
          ) : (
            // newest first while it works, in order once it ended
            <WorkLines lines={over ? lines : lines.toReversed()} />
          )}
          {box}
          {over ? null : <Terminal session={session} />}
        </div>
        <aside aria-label="About this agent" className="flex min-w-0 flex-col gap-6">
          {changes}
          {aside}
        </aside>
      </div>
      {sheet}
    </div>
  )
}

function PresentStep({ present }: { present: Present }) {
  return (
    <Card render={<section aria-label="Now" aria-live="polite" />}>
      <div className="flex items-center gap-3 px-4 py-3">
        <Swatch color={LAMP[present.tone === 'live' ? 'good' : 'neutral']} />
        <p className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{present.words}</p>
        {present.since ? (
          <p className="shrink-0 text-sm text-muted-foreground tabular-nums">since {clockTime(present.since)}</p>
        ) : null}
      </div>
    </Card>
  )
}

function Terminal({ session }: { session: string }) {
  const [open, setOpen] = useState(false)
  const screen = useScreenText(session, open)
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex gap-2">
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide the terminal' : 'Show the terminal'}
        </Button>
        {open ? (
          <Button variant="secondary" size="sm" disabled={screen.isFetching} onClick={() => void screen.refetch()}>
            Again
          </Button>
        ) : null}
      </div>
      {open && screen.data ? (
        <>
          <p className="text-xs text-muted-foreground">As it stood at {clockTime(screen.data.at)}</p>
          <Card>
            <pre className="p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap">{screen.data.text}</pre>
          </Card>
        </>
      ) : null}
      {open && screen.error ? <p className="text-sm text-muted-foreground">No terminal answers. Press Again.</p> : null}
    </div>
  )
}

function Helpers({ story }: { story: Story }) {
  const ended = story.entries.filter((entry: StoryEntry) => entry.kind === 'helper')
  const rows = [
    ...story.helpers.map((h) => ({ key: h.id, title: h.title, words: `at work since ${clockTime(h.since)}` })),
    ...ended.map((h) => ({
      key: `${h.n}`,
      title: h.text ?? 'A helper',
      words: `${clockTime(h.from)}, ${lengthWords(Date.parse(h.to) - Date.parse(h.from))}`,
    })),
  ]
  if (rows.length === 0) return null
  return (
    <Section divided title="Helpers">
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-col">
            <span className="text-sm wrap-anywhere">{row.title}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{row.words}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Before({ renewals }: { renewals: ThreadView['renewals'] }) {
  if (renewals.length === 0) return null
  return (
    <Section divided title="Agents before it">
      <ul className="flex flex-col gap-2">
        {renewals.map((one) => (
          <li key={one.at} className="flex flex-col">
            <span className="text-sm wrap-anywhere">{one.reason}</span>
            <span className="text-xs text-muted-foreground tabular-nums">ended {clockTime(one.at)}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** What an ended lead left: the change, the files, the figures and what it decided. */
function Left({ issue, story, session }: { issue: ReadIssueDetail; story: Story; session: string }) {
  const attempt = Number(session.split('-').at(-1))
  const ship = issue.shipping.findLast((line) => line.result === 'accepted' && line.attempt === attempt)
  const files = changedFiles(story.entries)
  const steps = story.entries.reduce((sum, entry) => sum + entry.count, 0)
  return (
    <Section divided title="What it did">
      <div className="flex flex-col gap-4 pt-3">
        <Facts
          rows={[
            { label: 'Files changed', value: String(files.length) },
            { label: 'Steps', value: String(steps) },
          ]}
        />
        {ship?.decided.length ? (
          <div className="flex flex-col gap-1">
            <p className="text-sm text-muted-foreground">Decided for you</p>
            <DividedList label="Decided for you">
              {ship.decided.map((line) => (
                <DividedItem key={line}>
                  <p className="py-1 text-sm wrap-anywhere">{line}</p>
                </DividedItem>
              ))}
            </DividedList>
          </div>
        ) : null}
        {files.length > 0 ? <p className="text-sm text-muted-foreground">Files it changed</p> : null}
        {files.length > 0 ? (
          <ul aria-label="Files it changed" className="gap-6 font-mono text-xs wrap-anywhere @regular:columns-2">
            {files.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </Section>
  )
}
