import { useNow } from 'basalt-ui'
import { Markdown } from 'basalt-ui/content'
import { navTarget } from 'basalt-ui/router'
import { Facts } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { linkOptions } from '@tanstack/react-router'
import { type ComponentProps, useState } from 'react'
import { LeftCard } from '@/components/library/left-card'
import { Loading } from '@/components/loading'
import { Answer, EmptyState, PageHead, Missing } from '@/components/page'
import { ChatBox } from './act'
import { Before, Helpers, PresentStep, Screen } from './part'
import { PhaseBar, TimeBar } from './steps-bar'
import { WorkLines } from './work-lines'
import { clockTime, lastSentenceOf, phases, type Present, presentStep, storySpan, timeline } from '@/lib/agent'
import { ApiError } from '@/lib/api'
import { WORK } from '@/lib/path'
import { useScreen } from '@/lib/screen'
import { workLines } from '@/lib/work-lines'
import { type Story, useAgentChat, useStory } from '@/queries/story'

const NAME = /^thread-([1-9][0-9]*)$/

const NoAgent = () => (
  <>
    <PageHead title="Agent" parent={WORK} />
    <Missing says="No such agent" why="It may have ended long ago. Open its Issue or its chat." />
  </>
)

/** The page of a chat's agent, which has no change: a lead's is its change's page (`routes/agents.$id.tsx`). */
export function AgentPage({ session }: { session: string }) {
  const match = NAME.exec(session)
  if (!match) return <NoAgent />
  return <ChatAgent session={session} thread={Number(match[1])} />
}

/** The story's read, shared by both kinds of agent: its gap while there is nothing to show. */
function gapOf(error: Error | null, screen: ReturnType<typeof useScreen>) {
  if (error instanceof ApiError && error.status === 404) return <NoAgent />
  if (screen === 'failed')
    return (
      <>
        <PageHead title="Agent" parent={WORK} />
        <Missing says="This agent is not available" why="The factory could not be reached. It will try again." />
      </>
    )
  return (
    <>
      <PageHead title="Agent" parent={WORK}>
        <Answer loading />
      </PageHead>
      <Loading what="the agent" rows={8} />
    </>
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
      box={over ? null : <ChatBox thread={thread} title={chat.data.title} />}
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
  left,
  aside,
  box,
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
  left: React.ReactNode
  aside: React.ReactNode
  /** where he writes to it */
  box: React.ReactNode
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
          />
        </PageHead>
        {closing ? (
          <div data-closing className="max-w-3xl text-lg wrap-anywhere">
            <Markdown contentTrust="untrusted">{closing}</Markdown>
          </div>
        ) : null}
      </div>
      <div className="grid items-start gap-8 @wide:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 @wide:col-span-2">
          {present ? (
            <>
              <PhaseBar phases={phases(story.entries, story.present, now)} waiting={present.tone === 'wait'} />
              <PresentStep present={present} />
            </>
          ) : (
            <>
              <TimeBar segments={timeline(story.entries)} />
              {left}
            </>
          )}
          {story.earlier ? <p className="text-sm text-muted-foreground">Earlier steps are not shown.</p> : null}
          {lines.length === 0 ? (
            <EmptyState
              tier="line"
              cause={over ? 'Nothing of what it said was kept.' : 'It has not said anything yet.'}
            />
          ) : (
            // newest first while it works, in order once it ended
            <WorkLines lines={over ? lines : lines.toReversed()} />
          )}
          {box}
          {over ? null : <Terminal session={session} />}
        </div>
        <aside aria-label="About this agent" className="flex min-w-0 flex-col gap-6">
          {aside}
        </aside>
      </div>
    </div>
  )
}

function Terminal({ session }: { session: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide the terminal' : 'Show the terminal'}
      </Button>
      {open ? <Screen session={session} /> : null}
    </div>
  )
}
